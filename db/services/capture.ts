/**
 * What the capture funnel and the consent question need to read back (memory/I6; decision IN12):
 * the tags a turn's row carries. A tag is a closed code or an id of ours, never a word.
 */
import { and, eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { conversationTurns } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/** Whether an earlier turn in this conversation carries a tag: the health question asked before. */
export async function earlierTurnTagged<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly tag: string;
  }
) {
  const [row] = await database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        sql`${conversationTurns.turnKey} <> ${input.turnKey}`,
        sql`${conversationTurns.tags} ? ${input.tag}`
      )
    )
    .limit(1);
  return row !== undefined;
}

/** One tag of one turn, or undefined. */
export async function turnTag<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string, tag: string) {
  const [row] = await database
    .select({ tags: conversationTurns.tags })
    .from(conversationTurns)
    .where(eq(conversationTurns.turnKey, turnKey))
    .limit(1);
  return row?.tags[tag];
}
