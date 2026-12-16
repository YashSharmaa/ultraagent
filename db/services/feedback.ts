/**
 * Feedback from the chat, written (decisions FBK8 to FBK11). A note goes in with its limit's count in
 * one transaction, so a note over the day's limit is never stored and a count never stands for a
 * note that failed. Every key here is a keyed hash the caller made (`agent/lib/feedback/draft.ts`),
 * never a chat, a subject or a day in clear, and no function here joins a mark to a note. A note and
 * a person's day mark keep the UTC day, never the instant (FBK18).
 */
import { and, eq, gte, lt, lte, or, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { isCounterDayCount } from "@core/telemetry/counters";
import type { FeedbackArea } from "@core/feedback/scrub";
import { eqDayCounts } from "../schema/eq";
import { chatFeedback, feedbackMarks } from "../schema/feedback";
import type { AuditDatabase } from "./audit/ledger";

const dayMs = 24 * 60 * 60_000;

/** A mark outlives what it counts by a day at most: the offer's window is a day, the count's a day. */
const marksKeptMs = 2 * dayMs;

function dayOf(at: number) {
  return new Date(at).toISOString().slice(0, 10);
}

/** The start of the UTC day of `at`. */
function dayStartOf(at: number) {
  return Math.floor(at / dayMs) * dayMs;
}

/** Whether this chat was offered a note to our team since then (FBK2, FBK11). */
export async function feedbackOfferedSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly key: string; readonly since: Date }
) {
  const [row] = await database
    .select({ lastAt: feedbackMarks.lastAt })
    .from(feedbackMarks)
    .where(
      and(
        eq(feedbackMarks.kind, "offered"),
        eq(feedbackMarks.key, input.key),
        gte(feedbackMarks.lastAt, input.since)
      )
    )
    .limit(1);
  return row !== undefined;
}

/** This chat was offered one now. */
export async function markFeedbackOffered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly key: string; readonly now: number }
) {
  const at = new Date(input.now);
  await database
    .insert(feedbackMarks)
    .values({
      kind: "offered",
      key: input.key,
      day: dayOf(input.now),
      lastAt: at,
    })
    .onConflictDoUpdate({
      target: [feedbackMarks.kind, feedbackMarks.key],
      set: {
        count: sql`${feedbackMarks.count} + 1`,
        day: dayOf(input.now),
        lastAt: at,
      },
    });
}

/**
 * One approved note, stored exactly as given, if the person's count for the day is under the
 * limit; `limit` otherwise, and then nothing is written. The words are checked by the caller and
 * again by the table's own size check; what is stored is what was passed, byte for byte.
 */
export async function storeFeedback<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly words: string;
    readonly area: FeedbackArea;
    readonly release: string;
    readonly market: string;
    readonly channel: string;
    /** The keyed hash of the day and the person's subject. */
    readonly limitKey: string;
    readonly perDay: number;
    readonly keptDays: number;
    readonly now: number;
  }
): Promise<"stored" | "limit"> {
  if (input.perDay < 1) return "limit";
  // The day, never the instant, on the note and on the day's mark alike (FBK18): an instant shared
  // by the two, or by the note and the ledger's approval rows, would tie the note to its sender.
  const at = new Date(dayStartOf(input.now));
  return database.transaction(async (tx) => {
    const [counted] = await tx
      .insert(feedbackMarks)
      .values({
        kind: "stored",
        key: input.limitKey,
        day: dayOf(input.now),
        lastAt: at,
      })
      .onConflictDoUpdate({
        target: [feedbackMarks.kind, feedbackMarks.key],
        set: { count: sql`${feedbackMarks.count} + 1`, lastAt: at },
        setWhere: lt(feedbackMarks.count, input.perDay),
      })
      .returning({ count: feedbackMarks.count });
    if (counted === undefined) return "limit";
    await tx.insert(chatFeedback).values({
      words: input.words,
      area: input.area,
      release: input.release,
      market: input.market,
      channel: input.channel,
      createdAt: at,
      expiresAt: new Date(at.getTime() + input.keptDays * dayMs),
    });
    return "stored";
  });
}

/** Notes past their kept days, and marks two days after they were last touched (FBK9, FBK11). */
export async function purgeEndedFeedback<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const notes = await database
    .delete(chatFeedback)
    .where(lte(chatFeedback.expiresAt, now))
    .returning({ id: chatFeedback.id });
  const marks = await database
    .delete(feedbackMarks)
    .where(
      or(
        lt(feedbackMarks.lastAt, new Date(now.getTime() - marksKeptMs)),
        lt(feedbackMarks.day, dayOf(now.getTime() - marksKeptMs))
      )
    )
    .returning({ key: feedbackMarks.key });
  return notes.length + marks.length;
}

/**
 * One more of a closed code on today's feedback count for a market (FBK13): the area a note was
 * offered or stored about, or why one was refused. A day, a market, a name and a code, as the other
 * day counts are, and never a word.
 */
export async function countFeedbackDay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly name: "feedback.offered" | "feedback.stored" | "feedback.refused";
    readonly code: string;
    readonly market: string;
    readonly at: number;
  }
) {
  if (!isCounterDayCount(input.name, input.code)) {
    throw new Error(`"${input.name}" has no day count "${input.code}".`);
  }
  await database
    .insert(eqDayCounts)
    .values({
      day: dayOf(input.at),
      market: input.market,
      name: input.name,
      code: input.code,
      count: 1,
    })
    .onConflictDoUpdate({
      target: [
        eqDayCounts.day,
        eqDayCounts.market,
        eqDayCounts.name,
        eqDayCounts.code,
      ],
      set: { count: sql`${eqDayCounts.count} + 1` },
    });
}
