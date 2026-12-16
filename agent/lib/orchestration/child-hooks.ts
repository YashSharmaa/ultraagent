/**
 * The hooks a worker's declared child needs whatever it does, shared as `captureHook` is: a
 * declared subagent inherits no hooks, so each child's folder keeps a one-line file that names
 * these. The browser worker has its own copies from before; the code agent uses these (HX40).
 */
import { defineHook } from "eve/hooks";
import { ensureScope } from "@db/services/scope";
import { claimSession } from "@db/services/sessions";
import { scopeFromPrincipal } from "../principal-scope";
import type { FailurePlace } from "@core/telemetry/failure-places";
import { logFailure } from "../messaging/trace";
import { flightKey, inFlightSettled, inFlightStarted } from "./liveness";
import { noteChildProgress } from "./worker";

/** The child's session belongs to whoever started the work, as every session of theirs does. */
export function childSessionOwnerHook() {
  return defineHook({
    events: {
      async "session.started"(_event, ctx) {
        const initiator = ctx.session.auth.initiator;
        if (!initiator) return;
        const scope = scopeFromPrincipal(initiator);
        await ensureScope(scope);
        await claimSession(scope, ctx.session.id);
      },
    },
  });
}

/**
 * Each thing the child asks for and gets back is its worker's progress, and a model call or a tool
 * call in flight beats while it runs (decision NL6), so a child that is working is never swept up
 * as a dead worker, and one that stops moving is found. It never throws: a hook that does fails
 * the turn it is watching.
 */
export function childProgressHook(where: FailurePlace) {
  const noted = async (auth: Parameters<typeof noteChildProgress>[0]) => {
    await noteChildProgress(auth).catch((cause: unknown) => {
      logFailure(where, cause);
    });
  };
  return defineHook({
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
}
