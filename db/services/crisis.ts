/**
 * Whether a crisis pause is on for a conversation. A time and nothing else: why it is on is
 * nobody's to read back, and a pause that has passed is cleared by the sweep.
 */
import { desc, eq, isNotNull, like, lt, and, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { conversationMessages, conversations } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

export async function readCrisisUntil<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ until: conversations.crisisUntil })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return row?.until?.getTime();
}

export async function setCrisisUntil<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly until: number }
) {
  await database
    .update(conversations)
    .set({ crisisUntil: new Date(input.until) })
    .where(eq(conversations.id, input.conversationId));
}

/** When a referral last went to this conversation, from the message itself. Epoch ms. */
export async function lastReferralAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ at: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        like(conversationMessages.idempotencyKey, "%:crisis")
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row?.at.getTime();
}

/** A pause that has passed says nothing to anyone, so it is not kept. */
export async function clearPassedCrisisPauses<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: number) {
  const cleared = await database
    .update(conversations)
    .set({ crisisUntil: sql`NULL` })
    .where(
      and(
        isNotNull(conversations.crisisUntil),
        lt(conversations.crisisUntil, new Date(now))
      )
    )
    .returning({ id: conversations.id });
  return cleared.length;
}
