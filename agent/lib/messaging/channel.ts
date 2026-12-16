/**
 * The one messaging channel, used by every provider. It wraps a ChannelPort adapter
 * in an Eve channel: the adapter knows the provider's wire format, and everything a
 * person experiences, in any app, happens here and in core/turn.
 */
import { connectionStateOf } from "@core/work/providers";
import { providersOf } from "@agent/lib/work/providers";
import { defineChannel, POST } from "eve/channels";
import type { RouteDefinition } from "eve/channels";
import { activeTurn, calls, interaction } from "eve/events";
import { SessionNotActiveError } from "eve/sessions";
import { z } from "zod";
import { openDoor } from "@compose/door";
import type { ChannelDoor } from "@compose/door";
import {
  flushObservabilityEverywhere,
  productionComposition,
} from "@compose/production";
import type { ChannelId } from "@core/control-plane/types";
import type { ChannelEvent, InboundWebhook } from "@core/ports/channel";
import { errorTagOf } from "@core/telemetry/sanitize";
import { rootSpanIdOf } from "@core/telemetry/trace";
import { usageTools } from "@config/usage";
import { usageFamilies, usageToolOf } from "@core/control-plane/usage";
import { turnToolKinds } from "@core/telemetry/counters";
import type { TurnPath, TurnToolKind } from "@core/telemetry/counters";
import { familyCountOf, turnToolCountsOf } from "@core/telemetry/turn-tools";
import { runCompaction } from "@config/settings";
import { quietSpellMs } from "@core/turn/compaction";
import { llmRouteForTurn } from "@core/turn/triage";
import { finishedATask, onlyNotedSomething } from "@core/turn/delivery";
import { failureText } from "@core/turn/entry";
import { openRequestFrom } from "../channel-signals";
import type { RespondToInteraction } from "../channel-signals";
import { fetchUpload } from "../media/uploads";
import { turnAttributes } from "./attributes";
import type { TurnAttributes } from "./attributes";
import {
  acceptChannelEvent,
  eventHasSomeoneWaiting,
  inHandlingOrder,
} from "./events";
import { sayAtTheDoor } from "./delivery";
import {
  answerStillOpen,
  approvalNext,
  approvalOpened,
  approvalSettled,
  approvalsStart,
  approvalWaits,
} from "./approval-queue";
import {
  forgetTurnAsked,
  noteCallAsked,
  noteQuestionOpened,
  noteQuestionSettled,
  noteWordsSaid,
} from "./asked-first";
import {
  beginWriting,
  forgetWriting,
  keepWriting,
  restOfPart,
} from "./first-bubble";
import { clearForgottenWords } from "./forgotten-words";
import { claimsWhileWriting } from "../orchestration/chat-check";
import { noteSessionEnder } from "./session-enders";
import type { TurnSender } from "./inbound";
import {
  askInThread,
  apologize,
  deliverText,
  settleAsk,
  settleTurn,
  typingNowWordsExist,
} from "./outbound";
import { noteAppAsk } from "../app/asks";
import { handBackRuns } from "../workflow-world";
import { endSessionThatHeardIt } from "../memory/forget";
import { noteTo } from "../orchestration/control";
import {
  carriedTurn,
  personTurn,
  respondFrom,
  sendFrom,
  sendThrough,
  workerAnswer,
} from "../registry/eve-words";
import { runDueErasures } from "../rights/erasure";
import { noteCompacted, noteSessionStarted } from "./taint";
import {
  holdStatusLine,
  statusLineAnswered,
  statusLineToolStarted,
  statusLineTurnOver,
} from "./status-line";
import {
  forgetToolsOf,
  noteToolRequested,
  noteToolSettled,
} from "./turn-steps";
import {
  auditLater,
  closeTraceWithoutTurn,
  logFailure,
  newTraceId,
  recordStage,
  recordTag,
  traceMetric,
  traceSpan,
  withTrace,
} from "./trace";
import { noteShutdown } from "../orchestration/recovery";
import { thinkingLater, thinkingOver } from "./thinking";
import { db } from "@db";
import {
  newestInboundId,
  readTurnToolCounts,
  recordTurnToolCounts,
} from "@db/services/messaging";
import { takeTurnToolCounts } from "./tool-counts";

/** Bigger than any text message. A webhook bigger than this is not one. */
const defaultMaxWebhookBytes = 1024 * 1024;

const notFound = () => new Response(null, { status: 404 });

/** Stops reading at the limit, because a declared length is only what a caller says. */
async function boundedBody(request: Request, limit: number) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      total += chunk.byteLength;
      if (total > limit) return undefined;
      chunks.push(chunk);
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function readWebhook(
  request: Request,
  limit: number
): Promise<InboundWebhook | undefined> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limit) return undefined;
  const body = await boundedBody(request, limit);
  if (!body) return undefined;
  return {
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers.entries()),
    body,
  };
}

/**
 * Whatever broke, the person hears about it, and this path needs neither the database nor
 * a model. The provider's key on it means a retry of the same webhook says it only once.
 */
async function tellOfFailure(door: ChannelDoor, event: ChannelEvent) {
  if (!eventHasSomeoneWaiting(event)) return;
  try {
    const { plane } = await productionComposition.source.effective();
    await sayAtTheDoor({
      door,
      conversation: event.conversation,
      text: failureText(plane, "turn_failed"),
      key: `failure:${event.eventId}`,
      ctl: { market: "door", signal: new AbortController().signal },
      as: "decline",
      stranger: "say_so",
    });
  } catch (cause) {
    logFailure("failure notice", cause);
  }
}

function traceOf(turn: {
  readonly traceId?: string | undefined;
  readonly turnKey: string;
}) {
  return turn.traceId
    ? { traceId: turn.traceId, turnKey: turn.turnKey }
    : undefined;
}

const inFlight = new Set<Promise<unknown>>();
/** Sessions with a turn running on this process, and when each one started. */
const runningTurns = new Map<string, number>();
/** Past this the turns still running are handed back to the queue with everything else (OPH40). */
const drainLimitMs = 8000;
/** Long enough for a turn this process's worker just took to show up in `runningTurns`. */
const drainQuietMs = 500;
const drainPollMs = 50;
/** The end of a turn can land on another replica, so an entry cannot wait for it forever. */
const runningTurnForgetMs = 10 * 60 * 1000;
/**
 * Once everyone else has the signal, the most the runs this process holds get to be handed back
 * before it ends itself: a delivery still running past the drain's own 8 s. With the drain that
 * is 20 s at most, inside the agent's and the scheduler's 30 s stop grace in compose.yaml. Past
 * it, what is still held goes back by `db/services/workflow-holds.ts` in the next process, since
 * this one's holds end with it (OPH40).
 */
const handBackLimitMs = 12_000;
/**
 * Once nothing runs here, a moment for the queue's last writes: the job acknowledged and the run's
 * lease let go, a few round trips after the delivery returned.
 */
const exitAfterHandBackMs = 1000;
/** How a process stopped by SIGTERM reports itself (128 + 15). */
const stoppedBySignal = 143;
let drainInstalled = false;

async function drained() {
  const deadline = Date.now() + drainLimitMs;
  let quietSince = Date.now();
  /* oxlint-disable eslint/no-await-in-loop -- Watching work that can still arrive, so this has to look again. */
  while (Date.now() < deadline) {
    const now = Date.now();
    if (inFlight.size > 0 || runningTurns.size > 0) quietSince = now;
    else if (now - quietSince >= drainQuietMs) return;
    await new Promise((resolve) => {
      setTimeout(resolve, drainPollMs);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/**
 * A webhook is acknowledged before its work is done, so a deploy that stops the process
 * at once would drop that work with no one left to retry it, and would make every turn
 * running here wait for another replica's stale-lock recovery.
 *
 * Node has no way to run first and hold the others back, so this takes SIGTERM over. Once what
 * is in hand has finished, up to a limit, everyone else's listeners go back and the signal is
 * raised again, so they hear it as if it had only now arrived. They have to wait anyway, because a
 * turn on the Postgres world runs its steps in this process, delivered by the world's own queue.
 *
 * Then the process ends itself. None of the others does: the runtime's own listener closes the
 * HTTP server and leaves the process up, and the queue shuts its pools and raises the signal once
 * more expecting the default action, which those listeners swallow, so a deploy would otherwise
 * wait for its SIGKILL. The workflow world is among those listeners: it starts no delivery here
 * again and ends every live run feed, so a session's delivery that only waits for the next message
 * stops at once rather than holding its run locked through the next process's start (C4, OPH40).
 * The process ends once no delivery runs here and the queue has had a moment for its last writes,
 * or at a limit. It no longer counts raised signals to know the queue is done: that is known here.
 */
function installDrain() {
  if (drainInstalled) return;
  drainInstalled = true;
  const held = process.listeners("SIGTERM");
  process.removeAllListeners("SIGTERM");
  let draining = false;
  const onSignal = () => {
    // Some supervisors signal both a process and its group, and that is still one stop.
    if (draining) return;
    draining = true;
    // Work this process leaves is suspended, not dead: the ledger says when it stopped, and the
    // next process takes it back first (decision NL3).
    void Promise.all([drained(), noteShutdown()])
      .then(() =>
        // The ledger says when it stopped listening, which is half of showing no gap.
        productionComposition.ledger.record({
          type: "audit.logging_stopped",
          actor: { kind: "system" },
        })
      )
      .then(() => flushObservabilityEverywhere())
      .catch((cause: unknown) => {
        logFailure("telemetry flush", cause);
      })
      .finally(() => {
        process.removeListener("SIGTERM", onSignal);
        for (const listener of held) process.on("SIGTERM", listener);
        const exit = () => {
          process.exit(stoppedBySignal);
        };
        // After everyone held back has heard the signal raised just below, the queue among them
        // (it takes no more jobs) and the world (it hands its runs back): wait until nothing runs
        // here. A later SIGTERM (the queue's own, or a supervisor's second) changes nothing.
        let handing: Promise<void> | undefined;
        process.on("SIGTERM", () => {
          handing ??= (async () => {
            await handBackRuns();
            setTimeout(exit, exitAfterHandBackMs).unref();
          })();
        });
        setTimeout(exit, handBackLimitMs).unref();
        process.kill(process.pid, "SIGTERM");
      });
  };
  process.on("SIGTERM", onSignal);
}

function turnStartedHere(sessionId: string) {
  installDrain();
  const now = Date.now();
  for (const [id, startedAt] of runningTurns) {
    if (now - startedAt > runningTurnForgetMs) runningTurns.delete(id);
  }
  runningTurns.set(sessionId, now);
}

function track<TResult>(work: Promise<TResult>) {
  inFlight.add(work);
  void work.finally(() => {
    inFlight.delete(work);
  });
  return work;
}

type EveFrom = Parameters<Parameters<typeof POST>[1]>[1]["from"];

/** The path a settled turn took, from what routing read off it (TOOL-TURN-COUNTS). */
function turnPathOf(turn: TurnAttributes): TurnPath {
  if (turn.spend === "degrade") return "degrade";
  if (turn.crisis === true || llmRouteForTurn(turn.route) === "reply") {
    return "reply";
  }
  return "coordinator";
}

/**
 * A settled turn's tool handling, on its row and as one point a kind (TOOL-TURN-COUNTS, decision
 * CS5): the families its calls offered and called, its calls and model calls, the calls its stream
 * named badly (already on the row), the gate's refusals of a tool it does not hold, and whether it
 * went past its cap or was run again with tools on, and the results the bound parked, with the
 * largest one's size as a bucket (`withToolResultsBounded`, decision BY1). Our own tool names go in;
 * only counts, masks and closed codes come out. Which providers are connected is read from their
 * rows as one closed code, provider ids alone (OWN8); unread, the column stays unknown.
 */
async function recordToolCounts(
  turn: TurnAttributes,
  gathered: ReturnType<typeof takeTurnToolCounts>,
  called: readonly string[],
  userId: string | undefined
) {
  const path = turnPathOf(turn);
  const providers =
    userId === undefined || userId === ""
      ? undefined
      : await providersOf(userId, turn.market);
  await recordTurnToolCounts(
    db,
    turn.turnKey,
    turnToolCountsOf({
      path,
      offered: gathered?.offered ?? [],
      called,
      familyOf: (tool) => usageToolOf(usageTools, tool)?.family,
      families: usageFamilies,
      modelCalls: gathered?.modelCalls,
      notGranted: gathered?.notGranted,
      capHit: gathered?.capHit,
      rerunWithTools: gathered?.rerunWithTools,
      parkedSizes: gathered?.parkedSizes,
      connections:
        providers === undefined ? undefined : connectionStateOf(providers),
    })
  );
  const row = await readTurnToolCounts(db, turn.turnKey);
  if (!row) return;
  const counts: Readonly<Record<TurnToolKind, number>> = {
    calls: row.toolCalls,
    model_calls: row.modelCalls,
    families_offered: familyCountOf(row.familiesOffered),
    families_called: familyCountOf(row.familiesCalled),
    invalid_input: row.invalidInput,
    unknown_name: row.unknownName,
    not_granted: row.notGranted,
    parked: row.parked,
  };
  for (const kind of turnToolKinds) {
    traceMetric("turn.tools", counts[kind], {
      market: turn.market,
      kind,
      route: path,
    });
  }
}

/** A compaction for one conversation, started and left to run. A session gone has nothing left. */
function compactionFor(from: EveFrom, conversationId: string) {
  return () => {
    void from(conversationId)
      .compact()
      .catch((cause: unknown) => {
        if (!SessionNotActiveError.is(cause)) logFailure("compaction", cause);
      });
  };
}

/**
 * The turns each session has taken in its current workflow run, on this process (F23, decision
 * CSP1). A restart counts from nothing, which only lets one run go a little longer.
 */
const turnsThisRun = new Map<string, number>();

/** A compaction waiting for its conversation to go quiet, one at most each, on this process. */
const quietCompactions = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Compact once the conversation has been quiet for a spell (decision CS4). The framework queues a
 * message that arrives while a summary is written, so one sent in the middle of a burst used to
 * wait behind it. A newer message of theirs, here or on another replica, stands this down: its own
 * turn asks again as it ends, if what was said is still long. A forget, a stop or an erasure ends
 * the session before this is ever reached. Nothing is durable: a lost timer means the next turn
 * asks, and the framework's own line still holds inside a turn.
 */
function compactWhenQuiet(
  turn: TurnAttributes,
  sessionId: string,
  compact: () => void
) {
  const earlier = quietCompactions.get(turn.conversationId);
  if (earlier) clearTimeout(earlier);
  const timer = setTimeout(() => {
    quietCompactions.delete(turn.conversationId);
    void (async () => {
      if (runningTurns.has(sessionId)) return;
      const newest = await newestInboundId(db, turn.conversationId);
      if (newest > turn.inboundId) return;
      compact();
    })().catch((cause: unknown) => {
      logFailure("compaction", cause);
    });
  }, quietSpellMs);
  timer.unref();
  quietCompactions.set(turn.conversationId, timer);
}

function senderFrom(from: EveFrom) {
  return (conversationId: string): TurnSender => ({
    // Their words go as words: a yes to an approval is taken only where it is bound (LPA1).
    send: async (text, options) => {
      // Their words and the turn's notes on the ledger for their conversation first (PRG257).
      const ledger = { conversationId };
      await sendFrom(
        from(conversationId),
        await personTurn(text, options.context, ledger),
        {
          auth: options.auth,
          idempotencyKey: options.idempotencyKey,
          title: options.title,
        }
      );
    },
    // The stop under "Thinking…" (BD6): the turn ends, its session stays.
    cancel: async () => {
      await from(conversationId)
        .cancel()
        .then(
          () => undefined,
          (cause: unknown) => {
            if (!SessionNotActiveError.is(cause)) throw cause;
          }
        );
    },
    restart: () =>
      from(conversationId)
        .end({ reason: "The last turn here never finished." })
        .then(
          () => undefined,
          (cause: unknown) => {
            // Nothing there to end is the outcome this wanted anyway.
            logFailure("session restart", cause);
          }
        ),
  });
}

function responderFrom(from: EveFrom): RespondToInteraction {
  return async (address, answer) => {
    await respondFrom(
      from(address),
      workerAnswer({
        interactionId: answer.interactionId,
        optionId: answer.optionId,
      }),
      { auth: answer.auth, idempotencyKey: answer.idempotencyKey }
    );
  };
}

/**
 * Anyone on the internet can post to a webhook, so a bad signature must not be a way to write
 * to the ledger at will. One row a minute per channel, saying how many it stands for.
 */
const refusalWindowMs = 60_000;
const refusalsSeen = new Map<
  ChannelId,
  { readonly at: number; readonly since: number }
>();

function refusalsToRecord(channel: ChannelId, now: number) {
  const seen = refusalsSeen.get(channel);
  if (seen && now - seen.at < refusalWindowMs) {
    refusalsSeen.set(channel, { at: seen.at, since: seen.since + 1 });
    return undefined;
  }
  refusalsSeen.set(channel, { at: now, since: 0 });
  return (seen?.since ?? 0) + 1;
}

function webhookRoute(
  channel: ChannelId,
  path: string,
  maxWebhookBytes: number,
  onFrom: (from: EveFrom) => void
) {
  return POST(
    path,
    async (request, { from, to, waitUntil, resolveSession }) => {
      installDrain();
      onFrom(from);
      noteTo(to);
      const receivedAt = Date.now();
      // Closed means closed. Nothing about this route exists as far as a caller can tell.
      const door = await openDoor(productionComposition, channel);
      if (!door) return notFound();

      const webhook = await readWebhook(request, maxWebhookBytes);
      if (!webhook) return new Response(null, { status: 413 });
      const verifying = Date.now();
      const receipt = await door.receive(webhook, {
        market: "door",
        signal: request.signal,
      });
      const verified = Date.now();
      if (receipt.outcome === "rejected") {
        // A bad signature is someone at the door with no key. It has a trace of its own.
        const refused = refusalsToRecord(channel, verified);
        if (refused !== undefined) {
          withTrace({ traceId: newTraceId() }, () => {
            traceSpan("webhook.verify", {
              startedAt: verifying,
              endedAt: verified,
              outcome: "denied",
              errorTag: `status_${String(receipt.status)}`,
              attributes: { channel, adapter: door.adapter },
            });
            auditLater({
              type: "identity.auth_failed",
              actor: { kind: "system" },
              channel,
              adapter: door.adapter,
              reasonCode: `webhook_${String(receipt.status)}`,
              itemCount: refused,
            });
          });
        }
        return new Response(null, { status: receipt.status });
      }

      const unstored: unknown[] = [];
      /* oxlint-disable eslint/no-await-in-loop -- Stored in the order they came. */
      for (const event of inHandlingOrder(receipt.events)) {
        // One trace per thing that arrived, and everything it causes runs inside it.
        const trace = { traceId: newTraceId() };
        const fail = async (cause: unknown) => {
          logFailure("inbound", cause);
          await tellOfFailure(door, event);
        };
        withTrace(trace, () => {
          traceSpan("webhook.verify", {
            startedAt: verifying,
            endedAt: verified,
            attributes: { channel, adapter: door.adapter, stage: event.type },
          });
        });
        // Stored before the acknowledgement, so a crash after it loses nothing, and
        // answered behind it. A provider that delivers one chat's messages in order would
        // otherwise hold the next message back until this one had waited out its burst
        // window, which is exactly the message it is waiting for.
        const answer = await withTrace(trace, () =>
          track(
            acceptChannelEvent({
              door,
              event,
              sender: senderFrom(from),
              respond: responderFrom(from),
              readOpenRequest: openRequestFrom(resolveSession),
              receivedAt,
              to,
            }).catch((cause: unknown) => {
              // Not stored, so only the provider can bring it back. They hear something
              // broke now, and the retry finds it answered if anything already took it.
              logFailure("inbound", cause);
              unstored.push(event);
              waitUntil(track(tellOfFailure(door, event)));
              return undefined;
            })
          )
        );
        if (answer) {
          const attributes = { channel, stage: event.type };
          const answered = async () => {
            try {
              await answer();
              closeTraceWithoutTurn({ startedAt: receivedAt, attributes });
            } catch (cause) {
              closeTraceWithoutTurn({
                startedAt: receivedAt,
                outcome: "failed",
                errorTag: errorTagOf(cause),
                attributes,
              });
              await fail(cause);
            }
          };
          waitUntil(track(withTrace(trace, answered)));
        } else {
          // Nothing more will happen for this one: a decline, a retry, or a signal.
          withTrace(trace, () => {
            traceSpan("turn", {
              startedAt: receivedAt,
              spanId: rootSpanIdOf(trace.traceId),
              attributes: { channel, stage: event.type },
              outcome: "skipped",
            });
          });
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      // Acknowledged means stored. Everything here is safe to repeat, and a provider sees only this.
      if (unstored.length > 0) return new Response(null, { status: 503 });
      return receipt.respondWith
        ? new Response(receipt.respondWith.body, {
            status: receipt.respondWith.status,
          })
        : new Response(null, { status: 202 });
    }
  );
}

const receiveTargetSchema = z.object({
  conversationId: z.string().min(1),
  restart: z.boolean().optional(),
  end: z.boolean().optional(),
  // The person's turn, only as the registry's door made it, carried in the very call that sent it,
  // since eve's own message on a cross-channel send is empty (the fix round's cold check, PRG265).
  carried: carriedTurn,
});

export function createMessagingChannel(options: {
  readonly channel: ChannelId;
  readonly path: string;
  /** What a provider's biggest webhook can be, where that is over the usual limit. */
  readonly maxWebhookBytes?: number;
  readonly extraRoutes?: readonly RouteDefinition[];
}) {
  // The framework hands this to a route, and a turn can end with no route in hand. A
  // process that took no webhook yet has none, and the framework's safety net covers it.
  let eveFrom: EveFrom | undefined;
  const channel = defineChannel({
    // Each new message joins a running turn, which is what stops a stale reply early.
    turnPolicy: "steer",
    fetchFile: fetchUpload,
    // What each session keeps of its approvals, saved with the step its handlers run in (PRG286).
    state: approvalsStart(),
    context(state) {
      return { state };
    },
    // An answer to an approval of this session's that has closed is taken away in the very step
    // that would make it a message of the person's with the approval's words in it (eve's
    // `convertStaleResponsesToUserMessage`): the tap's own check (`answerTarget`) reads the session
    // first, and the approval can close between that read and this step (the convergence cold
    // check on batch 7b, PRG286). A message beside answers goes on as it came, since only the door
    // hands one on, and no tap of ours sends both.
    deliver(payload, held) {
      const { state } = held;
      if (
        payload.message !== undefined ||
        (payload.answers ?? []).every((answer) =>
          answerStillOpen(state, answer.interactionId)
        )
      ) {
        return undefined;
      }
      return {
        answers: payload.answers?.filter((answer) =>
          answerStillOpen(state, answer.interactionId)
        ),
        context: payload.context,
        outputSchema: payload.outputSchema,
      };
    },
    // A sweep starts a turn with no webhook in hand. `restart` retires a stuck session.
    async receive(input, { from }) {
      const target = receiveTargetSchema.parse(input.target);
      const source = from(target.conversationId);
      // Ending a session for a schedule or a deletion, with nothing to say to it.
      if (target.end) {
        return source.end({
          reason: "It has to go, by schedule or by request.",
        });
      }
      if (target.restart) {
        await source
          .end({ reason: "The last turn here never finished." })
          .catch((cause: unknown) => {
            logFailure("session restart", cause);
          });
      }
      return sendFrom(source, target.carried, {
        auth: input.auth,
        idempotencyKey: input.idempotencyKey,
        title: input.title,
        turnPolicy: input.turnPolicy,
      });
    },
    routes: [
      webhookRoute(
        options.channel,
        options.path,
        options.maxWebhookBytes ?? defaultMaxWebhookBytes,
        (from) => {
          eveFrom = from;
        }
      ),
      ...(options.extraRoutes ?? []),
    ],
    events: {
      // Awaited by the framework ahead of the first model call, so a gate can rely on it.
      async "session.started"(_event, ctx) {
        if (!ctx.session.parent) await noteSessionStarted(ctx.session.auth);
      },

      async "context.settled"(event, ctx) {
        const { kind, outcome } = event.data;
        if (kind !== "compaction" || outcome !== "completed") return;
        // The framework moves a compacted session to a fresh run, whose log starts again (F23).
        turnsThisRun.delete(ctx.session.id);
        if (!ctx.session.parent) {
          await noteCompacted(ctx.session.auth, Date.now());
        }
      },

      "turn.started"(_event, ctx) {
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        turnStartedHere(ctx.session.id);
        recordStage(turn.turnKey, "eve_turn_started");
        // Quiet a few seconds on, it shows "Thinking…" with a stop where a channel has one (BD6).
        if (!ctx.session.parent) thinkingLater(turn);
      },

      "model.started"(_event, ctx) {
        const turn = turnAttributes(ctx.session.auth);
        if (turn) recordStage(turn.turnKey, "eve_model_started");
      },

      "content.delta"(event, ctx) {
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        const { kind, partId, delta } = event.data;
        const own = !ctx.session.parent;
        // The first record of a part carries its kind, and no later one does.
        if (kind === undefined) {
          if (own) {
            keepWriting(turn, partId, delta);
            // A plain reply that claims something done is asked about as it is written (F66, CNV4).
            claimsWhileWriting(turn, partId, delta, false);
          }
          return;
        }
        if (kind !== "text") return;
        recordStage(turn.turnKey, "eve_first_text");
        typingNowWordsExist(turn, "text");
        if (own) {
          beginWriting(turn, partId, delta);
          claimsWhileWriting(turn, partId, delta, true);
        }
      },

      "call.requested"(event, ctx) {
        const turn = turnAttributes(ctx.session.auth);
        // Whether a status line still waiting goes now or leaves it to the answer (WV7).
        if (turn && !ctx.session.parent) {
          statusLineToolStarted(turn.turnKey, event.data.capability.name);
          // "One sec." goes only while something slow is running (decision FI12).
          noteToolRequested(
            turn.turnKey,
            event.data.callId,
            event.data.capability.name
          );
          // Which step asked them something, for a call of the same step (LPA4).
          noteCallAsked({
            turnKey: turn.turnKey,
            callId: event.data.callId,
            toolName: event.data.capability.name,
            runId: event.scope?.runId,
          });
        }
      },

      "call.settled"(event, ctx) {
        const turn = turnAttributes(ctx.session.auth);
        if (turn && !ctx.session.parent) {
          noteToolSettled(turn.turnKey, event.data.callId);
        }
      },

      "call.started"(_event, ctx) {
        const turn = turnAttributes(ctx.session.auth);
        if (turn) typingNowWordsExist(turn, "tool");
      },

      async "content.completed"(event, ctx) {
        const { kind, phase, value, interrupted, partId } = event.data;
        const text = z.string().safeParse(value);
        if (kind !== "text" || !text.success || interrupted) return;
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        // Words that ask them something hold back what cannot be undone in this turn (LPA4).
        if (!ctx.session.parent) {
          noteWordsSaid({
            turnKey: turn.turnKey,
            runId: event.scope?.runId,
            text: text.data,
          });
        }
        // A long answer's first bubble may have gone already, and then the rest is a reply.
        const rest = await restOfPart(turn, partId, text.data);
        if (rest.early && rest.text.trim() === "") return;
        await withTrace(traceOf(turn), async () => {
          try {
            if (phase === "reply" || rest.early) {
              // The answer is the one confirmation, so a status line still waiting stays unsaid.
              statusLineAnswered(turn.turnKey);
              await deliverText(turn, {
                partId,
                phase: "reply",
                text: rest.text,
                spent: rest.spent,
                actions: calls(ctx.view, {
                  kind: "tool",
                  turnId: activeTurn(ctx.view)?.turnId,
                }).map(({ name }) => name),
              });
            } else {
              // A status line is on the way to a tool call. Nothing should wait for it, and it
              // waits only to see whether the answer after a quick tool will say it instead (WV7).
              const held: Promise<"say" | "drop"> = ctx.session.parent
                ? Promise.resolve("say")
                : holdStatusLine(turn.turnKey);
              void (async () => {
                if ((await held) === "drop") {
                  recordTag(turn.turnKey, "narration_dropped", "answered");
                  return;
                }
                await deliverText(turn, {
                  partId,
                  phase: "narration",
                  text: text.data,
                });
              })().catch((cause: unknown) => {
                logFailure("status line", cause);
              });
            }
          } catch (cause) {
            logFailure("delivery", cause);
            await apologize(turn, "turn_failed");
          }
        });
      },

      async "interaction.opened"(event, ctx) {
        // Every session's approvals, a worker's among them, kept for the delivery hook (PRG286).
        if (event.data.request.kind === "approval") {
          approvalOpened(ctx.channel.state, event.data.interactionId);
        }
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        // The question says what is about to happen, so a line still waiting says nothing more.
        if (!ctx.session.parent) statusLineAnswered(turn.turnKey);
        if (event.data.request.kind === "question") {
          noteQuestionOpened(turn.turnKey, event.data.interactionId);
        }
        // Where it waits, ids only, so the app can show its terms and answer it (9D, AP5).
        const principal =
          ctx.session.auth.current?.principalId ??
          ctx.session.auth.initiator?.principalId;
        if (
          !ctx.session.parent &&
          event.data.request.kind === "approval" &&
          principal !== undefined
        ) {
          await noteAppAsk({
            turn,
            userId: principal.replace(/^better-auth:/u, ""),
            sessionId: ctx.session.id,
            interactionId: event.data.interactionId,
          });
        }
        // A second approval of the turn waits until the one before it has its answer (OQ1).
        if (
          !ctx.session.parent &&
          approvalWaits(ctx.view, event.data.interactionId)
        ) {
          recordTag(turn.turnKey, "approval_waits", "1");
          return;
        }
        await withTrace(traceOf(turn), () =>
          askInThread(turn, event.data).catch((cause: unknown) => {
            logFailure("ask", cause);
          })
        );
      },

      async "response.submitted"(event, ctx) {
        const turn = turnAttributes(ctx.session.auth);
        if (!turn || ctx.session.parent) return;
        // Their answer to one approval brings the next one of the turn, if one waits (OQ1).
        const next = approvalNext(ctx.view, event.data.interactionId);
        if (!next) return;
        await withTrace(traceOf(turn), () =>
          askInThread(turn, next).catch((cause: unknown) => {
            logFailure("ask", cause);
          })
        );
      },

      async "interaction.settled"(event, ctx) {
        approvalSettled(ctx.channel.state, event.data.interactionId);
        const turn = turnAttributes(ctx.session.auth);
        if (!turn || ctx.session.parent) return;
        // Its buttons come off (W8); a withdrawn approval is not said back (KX13).
        const { interactionId, outcome } = event.data;
        noteQuestionSettled(turn.turnKey, interactionId, outcome);
        await withTrace(traceOf(turn), () =>
          settleAsk(turn, {
            interactionId,
            outcome,
            request: interaction(ctx.view, interactionId)?.request,
          }).catch((cause: unknown) => {
            logFailure("settled ask", cause);
          })
        );
      },

      async "turn.settled"(event, ctx) {
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        const { outcome, error, turnId } = event.data;
        // No answer came after it, so what the status line said is all they will hear.
        statusLineTurnOver(turn.turnKey);
        forgetToolsOf(turn.turnKey);
        forgetTurnAsked(turn.turnKey);
        thinkingOver(turn);
        const toolCalls = calls(ctx.view, { kind: "tool", turnId });
        const settled = await withTrace(traceOf(turn), () =>
          settleTurn(turn, {
            outcome,
            errorCode: error?.code,
            workRan: toolCalls.length > 0,
            onlyNoted: onlyNotedSomething(toolCalls.map(({ name }) => name)),
            // Only a call that completed finished anything: one refused, failed or still waiting
            // on their yes did not, so the speak-up question waits (XB4).
            finishedTask: finishedATask(
              toolCalls
                .filter(({ state }) => state === "completed")
                .map(({ name }) => name)
            ),
            toolCalls: toolCalls.length,
            toolMs: toolCalls.reduce(
              (sum, { startedAt, endedAt }) =>
                startedAt && endedAt
                  ? sum + Date.parse(endedAt) - Date.parse(startedAt)
                  : sum,
              0
            ),
          }).catch((cause: unknown) => {
            logFailure("settle", cause);
            return undefined;
          })
        );
        runningTurns.delete(ctx.session.id);
        forgetWriting(turn.turnKey);
        // Its tool counts, unless they asked for everything to go (TOOL-TURN-COUNTS, CS5).
        const gathered = takeTurnToolCounts(turn.turnKey);
        if (!settled?.erasureRequested) {
          void withTrace(traceOf(turn), () =>
            recordToolCounts(
              turn,
              gathered,
              toolCalls.map(({ name }) => name),
              ctx.session.auth.current?.principalId.replace(
                /^better-auth:/u,
                ""
              )
            )
          ).catch((cause: unknown) => {
            logFailure("trace", cause);
          });
        }
        // Between turns, and once they have gone quiet (CS4), so a person almost never waits on a
        // summary: nothing awaits it, and a message arriving meanwhile is queued behind it.
        // Behind this turn's own end, because the session this runs in is one of the things it
        // deletes. With no handle to end it here, the sweep comes for it within a minute.
        if (settled?.erasureRequested && eveFrom) {
          const from = eveFrom;
          void runDueErasures({
            end: async (_channel, address) => {
              await from(address).end({ reason: "They asked for this." });
            },
            onlyId: settled.erasureRequested,
          }).catch((cause: unknown) => {
            logFailure("erasure", cause);
          });
          return;
        }
        // They took their consent back, in words a model had to read. It held from that moment,
        // and with its turn over there is nothing left for this session to do.
        if (settled?.stopRequested) {
          void eveFrom?.(turn.conversationId)
            .end({ reason: "They asked for this." })
            .catch((cause: unknown) => {
              if (!SessionNotActiveError.is(cause)) logFailure("stop", cause);
            });
          return;
        }
        // They asked to forget something, and this session heard it. It goes now, and the next
        // message starts a new one that is told the lines still kept.
        if (settled?.forgot) {
          clearForgottenWords(turn.turnKey);
          const workspaceId = ctx.session.auth.current?.attributes.workspaceId;
          void endSessionThatHeardIt({
            turn,
            workspaceId: z.string().safeParse(workspaceId).data ?? "",
            userId: ctx.session.auth.current?.principalId.replace(
              /^better-auth:/u,
              ""
            ),
            end: async () => {
              await eveFrom?.(turn.conversationId).end({
                reason: "They asked to forget something it holds.",
              });
            },
          }).catch((cause: unknown) => {
            logFailure("forget session", cause);
          });
          return;
        }
        // A run long enough that replaying its log slows every turn's start goes to a fresh one
        // (F23, decision CSP1), between turns, whatever was said.
        const runLength = (turnsThisRun.get(ctx.session.id) ?? 0) + 1;
        turnsThisRun.set(ctx.session.id, runLength);
        const runIsLong =
          !ctx.session.parent && runLength >= runCompaction.afterTurns;
        if (outcome === "completed" && eveFrom && runIsLong) {
          // Counted again from here, and from nothing once the compaction lands.
          turnsThisRun.set(ctx.session.id, 0);
          compactionFor(eveFrom, turn.conversationId)();
          return;
        }
        if (settled?.compactSoon && outcome === "completed" && eveFrom) {
          const compact = compactionFor(eveFrom, turn.conversationId);
          // At the cap it goes at once, as it always did; short of it, once they have gone quiet,
          // so a message in the middle of a burst does not wait behind a summary (CS4).
          if (settled.compactNow) compact();
          else compactWhenQuiet(turn, ctx.session.id, compact);
        }
      },

      async "session.ended"(event, ctx) {
        runningTurns.delete(ctx.session.id);
        turnsThisRun.delete(ctx.session.id);
        // A failed session ends its turn as cancelled, so the failure only shows here.
        if (event.data.outcome !== "failed") return;
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        await withTrace(traceOf(turn), () => apologize(turn, "turn_failed"));
      },
    },
  });
  // How a session here is ended from a tool on another channel: a forget there ends this one too
  // (MEM-FORGET-EDGES), as the sweep ends one for a deletion.
  noteSessionEnder(options.channel, async (to, conversationId) => {
    await sendThrough(to, channel, { conversationId, end: true }, undefined, {
      auth: null,
    });
  });
  return channel;
}
