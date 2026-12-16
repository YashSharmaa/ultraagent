import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import {
  endJobsAnsweredBy,
  noteAnsweringRequested,
  noteAnsweringSettled,
} from "@agent/lib/orchestration/start";

/**
 * One ask, one answer path (OJ-1): a person's own turn's answering tools (a bill checked or split, a
 * document or a page made) are kept as they are asked for and as they come back, in this process,
 * so a job started beside one can see whether that tool already answered it, and a job started
 * before one ends when it did. Nothing is written anywhere, and nothing here can hold up a call.
 */
export default defineHook({
  events: {
    "call.requested"(event, ctx) {
      try {
        if (ctx.session.parent) return;
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        noteAnsweringRequested(
          turn.turnKey,
          event.data.callId,
          event.data.capability.name
        );
      } catch (cause) {
        logFailure("turn answers", cause);
      }
    },
    "call.settled"(event, ctx) {
      try {
        if (ctx.session.parent) return;
        const turn = turnAttributes(ctx.session.auth);
        if (!turn) return;
        const output =
          call(ctx.view, event.data.callId)?.output ?? event.data.output;
        const settled = noteAnsweringSettled(turn.turnKey, event.data.callId, {
          completed: event.data.outcome === "completed",
          text: output === undefined ? undefined : JSON.stringify(output),
        });
        // A tool that asked itself already ended what it answered (OX3); this is the rest.
        if (settled && settled.judged !== true) {
          void endJobsAnsweredBy(turn, settled);
        }
      } catch (cause) {
        logFailure("turn answers", cause);
      }
    },
  },
});
