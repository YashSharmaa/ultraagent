import { calls, deliveries, reply, turns, usage } from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";
import { createLogger, initLogger } from "evlog";
import { contentText, deliveredText } from "@agent/lib/content-text";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { bytesBucket, errorTagOf } from "@core/telemetry/sanitize";

// evlog's eve hook (evlog/eve) still reads v26 session events, which eve 1.0
// no longer emits. This hook keeps the same per-turn wide event from v27
// events until evlog ships an eve 1.0 integration.
let loggerInitialized = false;

function logger(context: Parameters<typeof createLogger>[0]) {
  if (!loggerInitialized) {
    initLogger({ env: { service: "agent" }, redact: true });
    loggerInitialized = true;
  }
  return createLogger(context);
}

/**
 * How long, not what. A person's words have no business in a log line, and a failure
 * is named by its code because a message can quote them.
 */
function failureCode(error: { readonly code?: string } | undefined) {
  return error?.code ?? "unknown";
}

/**
 * The turn's own trace id, the one its spans, points and `logFailure` lines carry: a random id that
 * joins nothing once they deleted everything. Never the session's id, which outlives a turn in a
 * log kept 180 days (observability plan 3.11, A4).
 */
function traceIdOf(ctx: Pick<HookContext, "session">) {
  return turnAttributes(ctx.session.auth)?.traceId;
}

function channelKind(ctx: Pick<HookContext, "channel">) {
  return ctx.channel.kind.replace(/^channel:/, "");
}

export default defineHook({
  events: {
    "turn.settled"(event, ctx) {
      try {
        const { outcome, turnId } = event.data;
        const received = deliveries(ctx.view, { turnId })
          .map(({ parts }) => deliveredText(parts ?? []))
          .filter(Boolean)
          .join("\n\n");
        const log = logger({
          agent: { name: ctx.agent.name },
          channel: { kind: channelKind(ctx) },
          // Matches the evlog.request_id that agent/instrumentation/evlog.ts
          // puts on this turn's model-call spans: the turn's trace id, where it has one.
          requestId: traceIdOf(ctx),
          // Sizes as classes, never exact lengths, which can tell one message from another.
          message: {
            received: bytesBucket(Buffer.byteLength(received)),
            response: bytesBucket(
              Buffer.byteLength(
                contentText(
                  reply(ctx.view, turnId).filter(({ kind }) => kind === "text")
                )
              )
            ),
          },
          tools: calls(ctx.view, { kind: "tool", turnId }).map((call) => ({
            name: call.name,
            outcome: call.outcome ?? call.state,
          })),
          turn: { id: turnId, outcome },
          usage: usage(ctx.view).total,
        });
        if (outcome === "failed") {
          log.error(`The turn failed: ${failureCode(event.data.error)}.`);
        }
        log.emit();
      } catch (error) {
        // Telemetry must never fail the turn, and an error can quote content.
        console.warn(`[evlog] turn event failed: ${errorTagOf(error)}`);
      }
    },
    "session.ended"(event, ctx) {
      try {
        const log = logger({
          agent: { name: ctx.agent.name },
          channel: { kind: channelKind(ctx) },
          requestId: traceIdOf(ctx),
          session: {
            outcome: event.data.outcome,
            turns: turns(ctx.view).length,
          },
          usage: usage(ctx.view).total,
        });
        if (event.data.outcome === "failed") {
          log.error(`The session failed: ${failureCode(event.data.error)}.`);
        }
        log.emit();
      } catch (error) {
        console.warn(`[evlog] session event failed: ${errorTagOf(error)}`);
      }
    },
  },
});
