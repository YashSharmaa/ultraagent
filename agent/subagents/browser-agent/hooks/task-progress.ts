import { defineHook } from "eve/hooks";
import { noteChildProgress } from "@agent/lib/orchestration/worker";
import {
  flightKey,
  inFlightSettled,
  inFlightStarted,
} from "@agent/lib/orchestration/liveness";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * Each thing the browser asks for and each thing it gets back counts as its worker's progress, so
 * a browser job that is working is never swept up as a dead worker before its deadline. A model
 * call or a tool call in flight beats while it runs (decision NL6), so a slow page or a long
 * thought is not a dead process, and a browser that stops moving is found within 90 seconds. It
 * never throws, because a hook that does fails the turn it is watching.
 */
async function noted(auth: Parameters<typeof noteChildProgress>[0]) {
  await noteChildProgress(auth).catch((cause: unknown) => {
    logFailure("browser progress", cause);
  });
}

export default defineHook({
  events: {
    async "call.requested"(_event, ctx) {
      await noted(ctx.session.auth);
    },
    "call.started"(event, ctx) {
      inFlightStarted(
        ctx.session.auth,
        flightKey(ctx.session.id, `call:${event.data.callId}`)
      );
    },
    async "call.settled"(event, ctx) {
      inFlightSettled(
        ctx.session.auth,
        flightKey(ctx.session.id, `call:${event.data.callId}`)
      );
      await noted(ctx.session.auth);
    },
    "model.requested"(event, ctx) {
      inFlightStarted(
        ctx.session.auth,
        flightKey(ctx.session.id, `model:${event.data.runId}`)
      );
    },
    "model.settled"(event, ctx) {
      inFlightSettled(
        ctx.session.auth,
        flightKey(ctx.session.id, `model:${event.data.runId}`)
      );
    },
  },
});
