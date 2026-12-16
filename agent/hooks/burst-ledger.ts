import { defineHook } from "eve/hooks";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { answerTheRest } from "@agent/lib/messaging/burst-ledger";
import { logFailure } from "@agent/lib/messaging/trace";
import { continueTurn, personTurn } from "@agent/lib/registry/eve-words";

/**
 * Every message of a burst gets its answer (OA-2, ruling E12). Once a person's turn has ended and
 * its reply gone, the ledger reads whether each of their messages was dealt with; a message that
 * plainly was not gets one more turn in this same session, carrying the message's own attributes
 * as `reply-check`'s rerun does, so it goes out as the answer to the same thing. eve drops it if
 * they write first, so a chat that moved on is never answered twice.
 */
export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      if (event.data.outcome !== "completed" || ctx.session.parent) return;
      const auth = ctx.session.auth.current;
      const turn = turnAttributes(ctx.session.auth);
      if (!turn || !auth) return;
      try {
        // Their words and the turn's notes on the ledger for their conversation first (PRG257).
        const ledger = { conversationId: turn.conversationId };
        await answerTheRest(turn, async (message, context) => {
          const continued = continueTurn(
            ctx,
            await personTurn(message, context, ledger),
            { auth }
          );
          if (!continued.queued) {
            logFailure("burst ledger", new Error(continued.reason));
          }
          return continued.queued;
        });
      } catch (cause) {
        logFailure("burst ledger", cause);
      }
    },
  },
});
