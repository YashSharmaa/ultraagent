/**
 * The words a turn's replies already put in front of the person, from the record of what was sent
 * (decision BOV10). With a chat reply's first bubble let go early (`chatFirstBubbleEarly`, C1 step
 * 2), a process that stops between the bubble and the rest has the framework run that model call
 * again, and a person's stop or steer after the bubble starts a new one. Neither call's history
 * holds the bubble: the framework keeps no unfinished reply. This record does, so the call can be
 * told what already went and carry on from it, instead of saying it again.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { conversationMessages } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/**
 * Each reply bubble or part of this turn that went, or may have gone, oldest first: one still being
 * sent counts, since a process that stopped mid-send cannot say whether it landed, and saying
 * nothing twice is the side to err on. One held back for a provider's wait counts, as it goes when
 * the wait is over. A reply dropped as stale, a failed send, a status line and the turn's own
 * closing lines (`:status`, `:failure`, `:noted`, ...) do not: only keys under `<turn>:reply:`.
 */
export async function replyWordsSentOnTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  turn: { readonly conversationId: string; readonly turnKey: string }
) {
  const rows = await database
    .select({
      body: conversationMessages.body,
      idempotencyKey: conversationMessages.idempotencyKey,
    })
    .from(conversationMessages)
    .where(
      and(
        // By the conversation first, which its index serves.
        eq(conversationMessages.conversationId, turn.conversationId),
        eq(conversationMessages.direction, "out"),
        eq(conversationMessages.turnKey, turn.turnKey),
        inArray(conversationMessages.status, ["sending", "sent", "deferred"])
      )
    )
    .orderBy(asc(conversationMessages.id));
  const replyKey = `${turn.turnKey}:reply:`;
  return rows
    .filter((row) => row.idempotencyKey?.startsWith(replyKey) === true)
    .map((row) => row.body);
}
