/**
 * Feedback from the chat, read for `/ops/feedback` (FBK12). Selects only: nothing here writes, and
 * the marks the limits count are never read, so no page can join a note to anyone. A note's words
 * are the only words of a person's the console shows, and only because they said yes to us reading
 * them: each was shown to them whole, scrubbed and read for anything that points at someone, first.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { FeedbackArea } from "@core/feedback/scrub";
import { chatFeedback } from "../schema/feedback";
import type { AuditDatabase } from "./audit/ledger";

/** The newest notes first, in one area or all, at most `limit`. */
export async function listFeedback<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly area?: FeedbackArea | undefined; readonly limit: number }
) {
  return database
    .select({
      id: chatFeedback.id,
      words: chatFeedback.words,
      area: chatFeedback.area,
      release: chatFeedback.release,
      market: chatFeedback.market,
      channel: chatFeedback.channel,
      createdAt: chatFeedback.createdAt,
    })
    .from(chatFeedback)
    .where(
      input.area === undefined ? undefined : eq(chatFeedback.area, input.area)
    )
    .orderBy(desc(chatFeedback.createdAt), desc(chatFeedback.id))
    .limit(input.limit);
}

/** How many notes came in each UTC day since then, by area: counts and codes, no words. */
export async function feedbackPerDay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly since: Date; readonly area?: FeedbackArea | undefined }
) {
  const day = sql<string>`to_char(${chatFeedback.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  return database
    .select({
      day,
      area: chatFeedback.area,
      count: sql<number>`count(*)::int`,
    })
    .from(chatFeedback)
    .where(
      and(
        gte(chatFeedback.createdAt, input.since),
        input.area === undefined ? undefined : eq(chatFeedback.area, input.area)
      )
    )
    .groupBy(day, chatFeedback.area)
    .orderBy(desc(day), chatFeedback.area);
}
