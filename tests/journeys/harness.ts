/**
 * The journey harness (plan C3): the app composed once in this vitest worker, as a lane's built
 * server composes it, and driven the way a lane drives that server, with no process, no port of its
 * own and no wait on the wall clock.
 *
 * - The composition root is the production one (`compose/production.ts#productionComposition`),
 *   booted as the server boots it (`bootControlPlane`), with the lane's own environment.
 * - Its vendors are the lanes' fakes (`tests/helpers/fake-*.ts`), reached through the trace proxy
 *   (`EGRESS_TRACE_PROXY`, `compose/egress.ts#egressFetch`) at a front the journey starts in this
 *   process, exactly as a lane's front is reached.
 * - The database is the file's own PGlite (`withTestDatabase`), migrated once per worker.
 * - The clock is vitest's: `Date` and the timers are faked before the app is loaded, so every
 *   `Date.now()` and `setTimeout` of the app, of the fakes and of PGlite's `now()` read it. It runs
 *   with real time, and while work in flight has made no progress for `stallMs` of real time it is
 *   waiting on the clock (a chat's send pacing, a retry's back-off, a fake vendor's scripted delay),
 *   so the clock moves `stepMs` on and the timers due by then run. A step is small beside every
 *   deadline the app keeps, so what is due first still happens first. `advance(ms)` moves it by
 *   any amount: a five-minute quiet spell takes as long as the work it starts.
 * - Background work is what a route hands the framework's `waitUntil`: `untilIdle()` waits for all
 *   of it, and for any it started in turn.
 *
 * What it is not: the framework itself. A route's `from(...).send` (a turn for the agent) is kept
 * in `turns` and not run, so a scenario whose assertions need the agent's turn (the model's steps,
 * tools, compaction) stays in its lane. The channels' routes, their gates, the door, quick
 * decisions, fixed words, the Bot API's calls and every table are the real code.
 */
import { vi } from "vitest";
import { withTestDatabase } from "./database";
import { journeyWiring } from "./wiring";

/** What a route asked the framework to run as a turn, kept, never run. */
interface JourneyTurn {
  readonly address: string;
  readonly message: unknown;
  readonly options: unknown;
}

/** What the harness hands a route in the framework's place (`RouteHandlerArgs`, in part). */
interface JourneyRouteArgs {
  readonly from: (address: string) => JourneyOperations;
  readonly to: () => JourneyOperations;
  readonly attachSession: (sessionId: string) => JourneyOperations;
  readonly resolveSession: () => Promise<{
    readonly stream: typeof noSessionLines;
  }>;
  readonly waitUntil: (task: Promise<unknown>) => void;
  readonly params: Readonly<Record<string, string>>;
  readonly requestIp: string;
}

interface JourneyOperations {
  send(...sent: JourneySend): Promise<{ readonly sessionId: string }>;
  end(): Promise<void>;
  compact(): Promise<void>;
  respond(): Promise<void>;
}

/** A turn as a route hands it to `send`: the message and its options, kept as handed over. */
type JourneySend = readonly [
  message: JourneyTurn["message"],
  options: JourneyTurn["options"],
];

interface RouteDefinition {
  readonly method: string;
  readonly path: string;
  handler(
    request: Request,
    args: JourneyRouteArgs
  ): Promise<Response> | Response;
}

interface ChannelDefinition {
  readonly routes?: readonly RouteDefinition[];
}

function routesOf(
  channel: ChannelModule["default"]
): readonly RouteDefinition[] {
  // SAFETY: `defineChannel` is mocked in `setup.ts` to hand back its definition as written, and
  // these are the parts of it the framework serves.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- A channel's definition is opaque by type.
  return (channel as unknown as ChannelDefinition).routes ?? [];
}

/** An eve path (`/app/o/:token`) against a request's, with its parameters. */
function matchPath(pattern: string, path: string) {
  const want = pattern.split("/");
  const have = path.split("/");
  if (want.length !== have.length) return undefined;
  const params: Record<string, string> = {};
  for (const [index, part] of want.entries()) {
    const given = have[index] ?? "";
    if (part.startsWith(":")) {
      if (given === "") return undefined;
      params[part.slice(1)] = decodeURIComponent(given);
    } else if (part !== given) {
      return undefined;
    }
  }
  return params;
}

/** A channel module as the journey loads it: its default export is its definition. */
interface ChannelModule {
  readonly default: object;
}

async function* noSessionLines() {
  await Promise.resolve();
  yield* [];
}

export interface JourneyOptions {
  /** The server's environment, as the lane gives its built server. */
  readonly env: Readonly<Record<string, string>>;
  /** The channels the journey serves, loaded after the app is wired. */
  readonly channels: readonly (() => Promise<ChannelModule>)[];
  /** Where the clock starts; now when not given. */
  readonly startAt?: Date;
  /**
   * What the lane would see first of a turn the journey keeps and does not run: in a lane every
   * turn asks the coordinator's model before anything else, so a scenario that checks no model ran
   * (`world.asked`, `replyCalls()`) must count a kept turn as that ask, or the check passes here
   * whatever the door decided (a reaction alone handed on as a turn fails the lane and, with this,
   * the journey too).
   */
  readonly onTurn: (turn: JourneyTurn) => void;
}

/** Real time with no progress before the clock is moved on, and how far it moves. */
const stallMs = 20;
const stepMs = 250;

/** The composed app for one journey file: call it once, in `beforeAll`. */
export async function journeyApp(options: JourneyOptions) {
  // The wall clock's own timer, kept before the fake one replaces it: the one thing that waits on
  // real time is the driver's look at whether work has stalled on the clock.
  const realSetTimeout = globalThis.setTimeout;
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
    shouldAdvanceTime: true,
    advanceTimeDelta: 5,
    now: options.startAt ?? new Date(),
  });
  for (const [name, value] of Object.entries(options.env)) {
    vi.stubEnv(name, value);
  }
  const database = await withTestDatabase();
  journeyWiring().database = database.db;

  const production = await import("@compose/production");
  await production.bootControlPlane();

  const channels = await Promise.all(
    options.channels.map(async (load) => (await load()).default)
  );
  const routes = channels.flatMap(routesOf);

  // Requests being answered and what routes handed on: every start and end of either is
  // progress; the driver moves the clock whenever none has been made for `stallMs`, so time a
  // scenario waits through (an untracked timer, a helper's poll) passes as fast as the work allows.
  const pending = new Set<Promise<unknown>>();
  let progress = 0;
  let moving: Promise<unknown> = Promise.resolve();
  /** One move of the clock at a time, the driver's or a scenario's. */
  const moveClock = (ms: number) => {
    moving = moving.then(() => vi.advanceTimersByTimeAsync(ms));
    return moving;
  };
  let stopped = false;
  let seen = -1;
  const drive = () => {
    if (stopped) return;
    realSetTimeout(() => {
      const stalled = seen === progress;
      seen = progress;
      if (stalled) {
        void moveClock(stepMs).finally(drive);
        return;
      }
      drive();
    }, stallMs);
  };
  drive();

  const keep = (task: Promise<unknown>) => {
    progress += 1;
    const held = task
      .catch(() => undefined)
      .finally(() => {
        progress += 1;
        pending.delete(held);
      });
    pending.add(held);
  };

  const turns: JourneyTurn[] = [];
  const operations = (address: string): JourneyOperations => ({
    send: (...[message, sendOptions]: JourneySend) => {
      const turn = { address, message, options: sendOptions };
      turns.push(turn);
      options.onTurn(turn);
      return Promise.resolve({ sessionId: `journey-${address}` });
    },
    end: () => Promise.resolve(),
    compact: () => Promise.resolve(),
    respond: () => Promise.resolve(),
  });
  const argsFor = (params: Record<string, string>): JourneyRouteArgs => ({
    from: operations,
    to: () => operations("elsewhere"),
    attachSession: (sessionId: string) => operations(sessionId),
    resolveSession: () => Promise.resolve({ stream: noSessionLines }),
    waitUntil: keep,
    params,
    requestIp: "127.0.0.1",
  });

  /** A request to the app, as the framework hands it to the route that serves its path. */
  const request = async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, "http://127.0.0.1");
    const method = (init.method ?? "GET").toUpperCase();
    const route = routes.find(
      (each) =>
        each.method === method &&
        matchPath(each.path, url.pathname) !== undefined
    );
    if (!route) return new Response(null, { status: 404 });
    const params = matchPath(route.path, url.pathname) ?? {};
    progress += 1;
    try {
      return await route.handler(new Request(url, init), argsFor(params));
    } finally {
      progress += 1;
    }
  };

  /** Until nothing a route handed on is still running, however much more it started. */
  const untilIdle = async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Work that is waited for can start more. */
    while (pending.size > 0) {
      await Promise.all(pending);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };

  /** The clock moved on by `ms`, every timer due by then run, and what they started finished. */
  const advance = async (ms: number) => {
    await moveClock(ms);
    await untilIdle();
  };

  /**
   * A lane's `until`, on this clock: the condition is asked once what is running has finished,
   * and then after each tenth of a second of the clock, until the lane's own deadline on it.
   */
  const until = async (
    condition: () => boolean | Promise<boolean>,
    what: string,
    timeoutMs = 30_000
  ) => {
    const deadline = Date.now() + timeoutMs;
    /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then moves the clock, then checks again. */
    while (Date.now() < deadline) {
      await untilIdle();
      if (await condition()) return;
      await advance(100);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    throw new Error(`Timed out waiting for ${what}.`);
  };

  return {
    request,
    turns,
    untilIdle,
    until,
    advance,
    sql: (query: string) => database.sql(query),
    db: database.db,
    close: async () => {
      await untilIdle();
      stopped = true;
      await moving;
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await database.close();
    },
  };
}

export type JourneyApp = Awaited<ReturnType<typeof journeyApp>>;
