import { call, calls } from "eve/events";
import { defineHook } from "eve/hooks";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { noteTurnCalls } from "@agent/lib/steps/online";

/**
 * When a call of a person's own turn settles, the turn's tool calls so far are kept for the online
 * step check (decision WVR2): names, inputs, outputs and how each settled, in this process only,
 * for at most the last 500 turns. Nothing is written anywhere, and nothing here can hold up a call.
 */
export default defineHook({
  events: {
    "call.settled"(event, ctx) {
      try {
        if (ctx.session.parent) return;
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        const turnId = call(ctx.view, event.data.callId)?.turnId;
        if (turnId === undefined) return;
        noteTurnCalls(
          turn.turnKey,
          calls(ctx.view, { turnId, kind: "tool" }).map((one) => ({
            callId: one.callId,
            name: one.name,
            kind: one.kind,
            input: one.input,
            output: one.output,
            state: one.state,
          }))
        );
      } catch (cause) {
        logFailure("step trail", cause);
      }
    },
  },
});
