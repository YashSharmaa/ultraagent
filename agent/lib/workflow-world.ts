/**
 * The Postgres world, with its queue route shut to everyone but itself, and with nothing kept
 * past the end of any run.
 *
 * That route runs whatever it is handed: a run, a step, any authenticator a caller cares to
 * name. The world asks for no credential and offers none to check, because it expects the route
 * to be firewalled, and Eve's self-hosting page says to forward it. Nothing can be left to an
 * ingress someone has to remember. It needs nobody from outside. The framework registers its
 * handler with the world, so every delivery on this world runs in this process and never
 * crosses HTTP. So a delivery is a request this process made itself, and an object from a socket
 * cannot be one of those.
 *
 * Eve asks for retention 0 on a session and forgets it on the runs a session starts: a workflow
 * tool, a subagent, a timeout. Those keep a browser assignment, which can hold a code someone
 * relayed, for as long as the row stays. The world's purge reads one attribute, so this writes
 * that attribute on every run that gets made, whoever made it, and no Eve fork is needed. A
 * session's title is run metadata that outlives the purge too, so anything but our own fixed
 * title goes before it is stored (Addendum A1). A run the
 * purge cleared reads back as one with nothing left in its log, which the world cannot do itself.
 *
 * A restart hands this process's runs back rather than leaving them locked (C4, decisions OPH36 to
 * OPH42). The queue starts taking jobs only once the framework has registered the handler they run
 * in, so a job left from the last process is run here and not sent over HTTP to the route that
 * refuses it (the 404s at every deploy). Each delivery holds its message where the database can see
 * this process alive (`db/services/workflow-holds.ts`), and every few seconds the jobs of a process
 * that is gone are released, rather than after the 30 s window. On SIGTERM nothing new is run here:
 * a delivery is handed back to the queue for the next process, and every live run feed ends, which
 * is what lets a session's delivery that is only waiting for its next message stop at once instead
 * of holding its run for the rest of its 30 s linger.
 */
import { channel as diagnosticsChannel } from "node:diagnostics_channel";
import { createWorld as createPostgresWorld } from "@workflow/world-postgres";
import { z } from "zod";
import { db } from "@db";
import {
  deliveryHolds,
  hasWorldQueue,
  releaseJobsOfGoneHolders,
} from "@db/services/workflow-holds";
import type { DeliveryHolds } from "@db/services/workflow-holds";
import { env } from "@shared/environment";
import { errorTagOf } from "@core/telemetry/sanitize";

type PostgresWorld = ReturnType<typeof createPostgresWorld>;
type WorldEvents = PostgresWorld["events"];
type WorldRuns = PostgresWorld["runs"];
type QueueHandler = (request: Request) => Promise<Response>;
type Subscribe = NonNullable<WorldEvents["subscribe"]>;

/** A run in one of these takes no more events, and at retention 0 its data has gone. */
const ended = new Set(["completed", "failed", "cancelled"]);

const refused = () => new Response(null, { status: 404 });

const retentionAttribute = "$retention";
const retainNothing = "0";
const titleAttribute = "$eve.title";

/** What `from(address).send` is told to call a session, and what a schedule calls its run. */
const ownTitle = /^(?:Conversation [0-9a-f]{8}|Scheduled run [0-9a-f-]{36})$/u;
const blankTitle = "Conversation";

/** The attributes a new run gets: nothing kept, and no title it could have read from anyone. */
export function stampedAttributes(
  given: Readonly<Record<string, string>> | undefined
) {
  const title = given?.[titleAttribute];
  const stamped = { ...given, [retentionAttribute]: retainNothing };
  return title === undefined || ownTitle.test(title)
    ? stamped
    : { ...stamped, [titleAttribute]: blankTitle };
}

/**
 * A run comes into being on `run_created`, or on `run_started` when the queue's copy of a start
 * got there first, and that second kind is the one that holds what the run starts from.
 */
const startsARun = z.looseObject({
  eventType: z.enum(["run_created", "run_started"]),
  eventData: z.looseObject({
    deploymentId: z.string(),
    attributes: z.record(z.string(), z.string()).optional(),
  }),
});

const setsAttributes = z.looseObject({
  eventType: z.literal("attr_set"),
  eventData: z.looseObject({
    changes: z.array(
      z.looseObject({ key: z.string(), value: z.string().nullable() })
    ),
  }),
});

/** A change to a run that has started: its title stays ours, and it still keeps nothing. */
function withOwnTitle<TChange extends { readonly key: string }>(
  change: TChange & { readonly value: string | null }
) {
  if (change.key === retentionAttribute) {
    return { ...change, value: retainNothing };
  }
  return change.key === titleAttribute &&
    change.value !== null &&
    !ownTitle.test(change.value)
    ? { ...change, value: blankTitle }
    : change;
}

/** An event on its way into the world's table, as it should go in. Anything else is as it was. */
export function stampedEvent<TEvent>(data: TEvent): TEvent {
  const run = startsARun.safeParse(data);
  const stamped = run.success
    ? {
        ...run.data,
        eventData: {
          ...run.data.eventData,
          attributes: stampedAttributes(run.data.eventData.attributes),
          allowReservedAttributes: true,
        },
      }
    : undefined;
  const set = setsAttributes.safeParse(data);
  const titled = set.success
    ? {
        ...set.data,
        eventData: {
          ...set.data.eventData,
          changes: set.data.eventData.changes.map(withOwnTitle),
        },
      }
    : undefined;
  // SAFETY: the same event with fields changed to values of the same types, read through a
  // schema that keeps everything it does not name. The world validates what it stores anyway.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A parsed copy of the caller's own event.
  return (stamped ?? titled ?? data) as TEvent;
}

/**
 * At retention 0 the world clears a run's data at its end, its `run_created` included, and then
 * cannot read that run's log back: its own parse wants what it cleared. Since Eve rc.3 makes runs
 * at spec 9, a run's end can still wake it once more (a session's timer cancelled as the session
 * ends, a tool's wait firing after the tool finished), and that wake read the log, threw, and was
 * retried for days (decision HX29). A run the world cleared at its end has nothing left to replay,
 * so its log reads as empty, and the framework finds it ended and skips it. Any other failure, and
 * any failure on a run still going, is thrown as it came.
 */
function readingClearedRuns(
  events: WorldEvents,
  runs: WorldRuns
): WorldEvents["list"] {
  return async (params) => {
    try {
      return await events.list(params);
    } catch (cause) {
      const run = await runs
        .get(params.runId, { resolveData: "none" })
        .catch(() => undefined);
      if (run?.expiredAt === undefined || !ended.has(run.status)) throw cause;
      return { data: [], cursor: null, hasMore: false };
    }
  };
}

/**
 * Every event goes through here on its way into the world's own table, and every log read comes
 * back through here.
 */
function stampingEvents(events: WorldEvents, runs: WorldRuns): WorldEvents {
  // SAFETY: an overloaded method cannot be forwarded by name. These are the framework's own
  // arguments going back to the method it meant to call, and only the event changes.
  const create = ((...args: Parameters<WorldEvents["create"]>) => {
    const [runId, data, params] = args;
    return events.create(runId, stampedEvent(data), params);
  }) as WorldEvents["create"];
  return { ...events, create, list: readingClearedRuns(events, runs) };
}

/** How often a process looks for the jobs of a process that is gone, and how much that varies. */
const goneHoldersEveryMs = 2000;
const goneHoldersJitter = 0.25;

/** The header the queue names a delivery's message by. */
const messageIdHeader = "x-vqs-message-id";

/**
 * What a delivery that arrives while this process stops is answered: run it again now, which the
 * queue does on a new job that the next process takes. For a session's own delivery that is the
 * queue's handoff, so the run's lease goes with it, and the person's message is answered there.
 */
const handedBack = () => Response.json({ timeoutSeconds: 0 });

/**
 * Where a hand-back is asked for, by name, for the whole process. The build bundles this module
 * twice (the copy the framework loads as `#workflow-world`, and the one the drain imports), so a
 * set kept in the module would be a different set in each; a named channel is the same in both.
 */
const handBackChannel = "agent.workflow-world.hand-back";

/** What a hand-back asks each world: to add the promise that it is done. */
const handBackAsk = z.object({ waits: z.instanceof(Set) });

/**
 * Hands back every run this process holds: no delivery starts here again, every live run feed
 * ends, and it resolves once no delivery is running here, so the queue's own shutdown has nothing
 * left to wait for. Every world made in this process answers, whichever copy of this module made
 * it. The world does this on SIGTERM itself; the drain in `agent/lib/messaging/channel.ts` waits
 * for it.
 */
export async function handBackRuns() {
  const waits = new Set<Promise<void>>();
  diagnosticsChannel(handBackChannel).publish({ waits });
  await Promise.all(waits);
}

/**
 * A run's live feed that ends when this process stops. The world's own close only forgets its
 * subscriptions, and the runtime reads a feed as live until it is told otherwise, so a delivery
 * waiting on one would wait out its linger. The World contract asks for `onError` when a feed
 * stops for a shutdown, and that is what this says.
 */
function feedsEndingAtStop(subscribe: Subscribe) {
  const live = new Set<() => void>();
  let stopped = false;
  const stopping = new Error(
    "This process is stopping: the run goes back to the queue."
  );
  const feed: Subscribe = (runId, afterSlot, onEvent, options) => {
    if (stopped) {
      // Never synchronously: the caller has not got its unsubscribe yet.
      queueMicrotask(() => options?.onError?.(stopping));
      return () => undefined;
    }
    let over = false;
    const forget = () => {
      over = true;
      live.delete(end);
    };
    const unsubscribe = subscribe(runId, afterSlot, onEvent, {
      ...options,
      onError: (cause) => {
        if (over) return;
        forget();
        options?.onError?.(cause);
      },
    });
    const end = () => {
      if (over) return;
      forget();
      unsubscribe();
      options?.onError?.(stopping);
    };
    live.add(end);
    return () => {
      if (over) return;
      forget();
      unsubscribe();
    };
  };
  return {
    feed,
    stop() {
      stopped = true;
      // A copy: each end takes itself out of the set.
      for (const end of Array.from(live)) end();
    },
  };
}

/** The jobs of processes that are gone, released every few seconds while the queue runs. */
function releasingGoneHolders() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  // As the world's own sweep: after a failed look, the next good one only re-arms, so a holder that
  // could not renew through the same outage gets a renewal in before anything of it is released.
  let armed = true;
  const look = async () => {
    if (!armed) {
      if (await hasWorldQueue(db)) armed = true;
      return true;
    }
    if (!(await hasWorldQueue(db))) return false;
    const released = await releaseJobsOfGoneHolders(db);
    if (released.length > 0) {
      console.warn(
        `[workflow] released ${String(released.length)} job(s) whose process is gone, for redelivery: ${released.join(", ")}`
      );
    }
    return true;
  };
  /** One look, then the next after a pause, until stopped or there is no queue to look in. */
  const lookThenWait = async () => {
    let again = true;
    try {
      again = await look();
    } catch {
      armed = false;
    }
    if (!again || stopped) return;
    const delay =
      goneHoldersEveryMs *
      (1 - goneHoldersJitter + 2 * goneHoldersJitter * Math.random());
    timer = setTimeout(() => {
      void lookThenWait();
    }, delay);
    timer.unref();
  };
  return {
    start() {
      // At once on start: a job the last process left is released as soon as it can be.
      void lookThenWait();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

export function createWorld(): PostgresWorld {
  const world = createPostgresWorld();
  const delivered = new WeakSet<Request>();
  const { runs, events } = world;
  const feeds =
    events.subscribe === undefined
      ? undefined
      : feedsEndingAtStop(
          (runId, afterSlot, onEvent, options) =>
            events.subscribe?.(runId, afterSlot, onEvent, options) ??
            (() => undefined)
        );
  const sweep = releasingGoneHolders();
  let holds: DeliveryHolds | undefined;
  let stopping = false;
  let running = 0;
  let idle: (() => void)[] = [];
  const settled = () => {
    if (running > 0) return;
    for (const wake of idle) wake();
    idle = [];
  };
  const handBack = () => {
    if (!stopping) {
      stopping = true;
      sweep.stop();
      feeds?.stop();
    }
    return running === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          idle.push(resolve);
        });
  };
  diagnosticsChannel(handBackChannel).subscribe((message) => {
    handBackAsk.safeParse(message).data?.waits.add(handBack());
  });

  // The queue takes jobs only once the framework has handed it the handler they run in (OPH37).
  let startWanted = false;
  let registered = false;
  let starting: Promise<void> | undefined;
  const startNow = () => {
    starting ??= (async () => {
      await world.start();
      if (!stopping) sweep.start();
    })();
    return starting;
  };
  let closing: Promise<void> | undefined;

  const stampedEvents = stampingEvents(events, runs);
  return {
    ...world,
    events: feeds ? { ...stampedEvents, subscribe: feeds.feed } : stampedEvents,
    runs: {
      ...runs,
      // The other way a title can arrive, which is not an event.
      experimentalSetAttributes: (runId, changes, options) =>
        runs.experimentalSetAttributes?.(
          runId,
          changes.map(withOwnTitle),
          options
        ) ?? Promise.reject(new Error("This world keeps no attributes.")),
    },
    start() {
      startWanted = true;
      return registered ? startNow() : Promise.resolve();
    },
    async close() {
      closing ??= (async () => {
        await handBack();
        await world.close?.();
        await holds?.close();
      })();
      await closing;
    },
    createQueueHandler(
      ...args: Parameters<PostgresWorld["createQueueHandler"]>
    ) {
      const handler: QueueHandler = world.createQueueHandler(...args);
      return (request: Request) =>
        delivered.has(request) ? handler(request) : Promise.resolve(refused());
    },
    registerHandler(prefix, handler) {
      world.registerHandler(prefix, async (request) => {
        delivered.add(request);
        if (stopping) return handedBack();
        const messageId = request.headers.get(messageIdHeader);
        holds ??= deliveryHolds(env.DATABASE_URL);
        // Not awaited: a hold reaches the database within milliseconds, and until it does the
        // delivery is still renewed, which the release of a gone holder's jobs also asks for.
        if (messageId) void holds.hold(messageId);
        running += 1;
        try {
          return await handler(request);
        } finally {
          running -= 1;
          if (messageId) void holds.letGo(messageId);
          settled();
        }
      });
      if (!registered) {
        // At boot, before the drain takes SIGTERM over, so the drain holds this back with the
        // rest and raises it once its own work is done. Where no drain was installed, the queue
        // hears the signal beside this, and has nothing left to wait for either.
        process.on("SIGTERM", () => {
          void handBack();
        });
      }
      registered = true;
      if (startWanted) {
        startNow().catch((cause: unknown) => {
          // As a start that failed at boot: a server whose queue never runs must not stay up.
          console.error(
            `[workflow] the queue did not start: ${errorTagOf(cause)}`
          );
          process.exit(1);
        });
      }
    },
  };
}
