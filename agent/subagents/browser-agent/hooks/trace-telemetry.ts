import { defineHook } from "eve/hooks";
import type { HookContext } from "eve/hooks";
import {
  beginBrowserTrace,
  completeBrowserTrace,
  recordBrowserTraceEvents,
} from "@db/services/browser-traces";
import { traceTimelineRows } from "@agent/subagents/browser-agent/lib/trace/timeline";
import { deliveredText } from "@agent/lib/content-text";
import { listWorkerBrowserSessions } from "@db/services/browsers";
import type { AccessScope } from "@shared/identity/access-scope";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { taskCompletionOutputSchema } from "@agent/subagents/browser-agent/lib/completion";
import { turnStack } from "@agent/lib/turn-stack";
import { harvestBrowserTraceDomains } from "@agent/subagents/browser-agent/lib/trace/domains";
import { errorTagOf } from "@core/telemetry/sanitize";

function traceScope(ctx: HookContext) {
  const initiator = ctx.session.auth.initiator;
  return initiator ? scopeFromPrincipal(initiator) : undefined;
}

/**
 * A code, never the error or the session: an error here can carry the worker's task in the
 * person's own words, and a log line outlives any erasure (OV14, A1).
 */
function logTraceFailure(_sessionId: string, cause: unknown) {
  console.warn(`[browser-trace] telemetry write failed: ${errorTagOf(cause)}`);
}

async function sweepLiveBrowserDomains(
  ctx: HookContext,
  scope: AccessScope,
  sessionId: string
) {
  const browsers = await listWorkerBrowserSessions(scope, sessionId);
  if (browsers.length === 0) return;
  const { stack, ctl } = await turnStack(ctx);
  await Promise.all(
    browsers.map((browser) =>
      harvestBrowserTraceDomains(scope, sessionId, {
        ...browser,
        port: stack.browser,
        ctl: ctl(),
      })
    )
  );
}

async function finishTrace(
  ctx: HookContext,
  emittedAt: string,
  outcome: {
    resultMessage?: string;
    status: "success" | "failure" | "error" | "cancelled";
  }
) {
  const scope = traceScope(ctx);
  if (!scope) return;
  await completeBrowserTrace(scope, ctx.session.id, {
    completedAt: emittedAt,
    resultMessage: outcome.resultMessage,
    status: outcome.status,
  });
  await sweepLiveBrowserDomains(ctx, scope, ctx.session.id);
}

export default defineHook({
  events: {
    async "*"(event, ctx) {
      try {
        const scope = traceScope(ctx);
        if (!scope) return;
        await recordBrowserTraceEvents(
          scope,
          ctx.session.id,
          traceTimelineRows(event, ctx)
        );
      } catch (error) {
        logTraceFailure(ctx.session.id, error);
      }
    },
    async "delivery.consumed"(event, ctx) {
      try {
        const scope = traceScope(ctx);
        if (!scope) return;
        await beginBrowserTrace(scope, {
          sessionId: ctx.session.id,
          startedAt: ctx.now.toISOString(),
          task: deliveredText(event.data.parts),
        });
      } catch (error) {
        logTraceFailure(ctx.session.id, error);
      }
    },
    async "content.completed"(event, ctx) {
      if (event.data.kind !== "result") return;
      try {
        const completion = taskCompletionOutputSchema.safeParse(
          event.data.value
        );
        if (!completion.success) return;
        await finishTrace(ctx, ctx.now.toISOString(), {
          resultMessage: completion.data.message,
          status: completion.data.status,
        });
      } catch (error) {
        logTraceFailure(ctx.session.id, error);
      }
    },
    async "turn.settled"(event, ctx) {
      if (event.data.outcome === "completed") return;
      try {
        await finishTrace(
          ctx,
          ctx.now.toISOString(),
          event.data.outcome === "failed"
            ? { resultMessage: event.data.error?.message, status: "error" }
            : { status: "cancelled" }
        );
      } catch (error) {
        logTraceFailure(ctx.session.id, error);
      }
    },
    async "session.ended"(event, ctx) {
      if (event.data.outcome !== "failed") return;
      try {
        await finishTrace(ctx, ctx.now.toISOString(), { status: "error" });
      } catch (error) {
        logTraceFailure(ctx.session.id, error);
      }
    },
  },
});
