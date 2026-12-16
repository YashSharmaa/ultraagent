import { defineHook } from "eve/hooks";
import { chatFailureSchema, rerunNote } from "@core/judge/chat";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { apologize } from "@agent/lib/messaging/outbound";
import { logFailure, recordTag } from "@agent/lib/messaging/trace";
import { heldTag, rerunTag } from "@agent/lib/orchestration/chat-check";
import { promptsFor } from "@agent/lib/registry/call";
import { continueTurn, theirTurn } from "@agent/lib/registry/eve-words";
import { db } from "@db";
import { readConversationTurn } from "@db/services/messaging";

/**
 * A reply was held for failing a check that a market turned on, so this runs the model again, once,
 * saying what was wrong. A continuation runs in this same session as its own turn, and it carries
 * the message's own attributes, so what it writes goes out as the answer to the same thing.
 *
 * A held reply counts as delivered when its turn settles (the rerun is on its way), so a rerun that
 * cannot start is told here (TKA4): the turn's row read once more where it could not be read, and
 * a rerun that fails to start, or that eve would not take, gets the turn's one plain line that it
 * did not finish, never silence. The held words themselves never go: a check held them.
 */
export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      if (event.data.outcome !== "completed") return;
      const turn = turnAttributes(ctx.session.auth);
      if (!turn) return;
      const readRow = () => readConversationTurn(db, turn.turnKey);
      const row = await readRow()
        .catch(readRow)
        .catch((cause: unknown) => {
          logFailure("reply rerun", cause);
          return undefined;
        });
      const held = chatFailureSchema.safeParse(row?.tags[heldTag]);
      if (!held.success || row?.tags[rerunTag] !== undefined) return;
      try {
        // The turn's own view, or the deployed seeds where the registry cannot be read (PRG47).
        const prompts = await promptsFor({
          market: turn.market,
          turnKey: turn.turnKey,
        });
        recordTag(turn.turnKey, rerunTag, "1");
        // On the ledger for their conversation first, as the turn it starts is theirs (PRG257).
        const rerun = continueTurn(
          ctx,
          await theirTurn(rerunNote(prompts, held.data), {
            conversationId: turn.conversationId,
          }),
          { auth: ctx.session.auth.current ?? undefined }
        );
        if (rerun.queued) return;
        logFailure("reply rerun", new Error(`Not taken: ${rerun.reason}.`));
      } catch (cause) {
        logFailure("reply rerun", cause);
      }
      await apologize(turn, "turn_failed");
    },
  },
});
