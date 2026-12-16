/**
 * The last file someone sent in a conversation, before the burst a turn reads (F30, decision KA3).
 * "is anything odd here?" with nothing attached points at it, and which one that was is no longer
 * left to the model. Only its kind and the name the sender's phone gave it are read, never its
 * reference, and a message that was forgotten is never one.
 */
import { and, desc, eq, lt, notLike, or, isNull, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { conversationMessages } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/** The prefix a forgotten message's claim key carries (`deleteInboundPieces`, the forget path). */
const deletedPrefix = "deleted-";

export async function lastFileSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    /** The first message of this turn's burst: only what came before it counts. */
    readonly beforeId: bigint;
  }
) {
  const [row] = await database
    .select({
      attachments: conversationMessages.attachments,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        lt(conversationMessages.id, input.beforeId),
        sql`jsonb_array_length(${conversationMessages.attachments}) > 0`,
        or(
          isNull(conversationMessages.claimKey),
          notLike(conversationMessages.claimKey, `${deletedPrefix}%`)
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  const file = row?.attachments.at(-1);
  return file && row
    ? { kind: file.kind, name: file.name, at: row.createdAt.getTime() }
    : undefined;
}
