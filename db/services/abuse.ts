/**
 * What the attention guards read (`core/abuse`), from rows the conversation already keeps: when
 * someone's latest messages landed, and which of their latest turns were read as a trap, abuse or
 * junk. No table of its own, so every replica counts the same messages, and what it reads goes
 * when the transcript and the turn records go, under the market's retention.
 */
import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { conversationMessages, conversationTurns } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/** The tag a turn read as a trap, abuse or junk carries. Closed-set, so it can outlive the words. */
export const guardTag = { key: "guard", trap: "trap" } as const;

/** When their latest inbound messages were stored, newest first, in epoch ms. */
export async function recentArrivals<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  limit: number
) {
  const rows = await database
    .select({ at: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(limit);
  return rows.map((row) => row.at.getTime());
}

/**
 * When this conversation's latest cool-off line was put on its outbound record, in epoch ms, or
 * nothing where none ever was: one read of `conversation_messages_cool_off_idx`, made only on the
 * quiet path (registry batch 7b, design 4). A line whose send failed counts as gone, as its key
 * did before, so a cool-off line is never said twice in an hour.
 */
export async function lastCoolOffLineAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .select({ at: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        sql`${conversationMessages.idempotencyKey} LIKE 'cool-off:%'`
      )
    )
    .orderBy(desc(conversationMessages.createdAt))
    .limit(1);
  return rows[0]?.at.getTime();
}

/** When the turns read as a trap, abuse or junk since then were opened, newest first. */
export async function recentFlaggedTurns<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  since: Date
) {
  const rows = await database
    .select({ at: conversationTurns.createdAt })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, conversationId),
        gt(conversationTurns.createdAt, since),
        sql`${conversationTurns.tags} ->> ${guardTag.key} = ${guardTag.trap}`
      )
    )
    .orderBy(desc(conversationTurns.createdAt))
    .limit(50);
  return rows.map((row) => row.at.getTime());
}
