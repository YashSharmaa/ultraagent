/**
 * The outage ledger (`schema/outages.ts`, decisions NL1 to NL3). Opening one is a short
 * transaction under one lock, so replicas that come back together agree on one row, and every
 * step of the recovery that follows is safe to run twice. It takes its database handle, as the
 * other services do.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { outageNotices, outages } from "../schema/outages";
import type { MissedReminder } from "../schema/outages";
import { scheduleRuns } from "../schema/schedules";
import type { MessagingDatabase } from "./messaging";

export type OutageRow = typeof outages.$inferSelect;
export type OutageNoticeRow = typeof outageNotices.$inferSelect;

const lockKey = "outages";

/** When a timer last said it ran, or nothing if it never has here. */
export async function readHeartbeat<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, name: string) {
  const [row] = await database
    .select({ at: scheduleRuns.lastRunAt })
    .from(scheduleRuns)
    .where(eq(scheduleRuns.name, name))
    .limit(1);
  return row?.at;
}

/**
 * A process saying, on its way out, that it is going (NL3). One open row at a time: a second
 * signal, or another replica stopping, finds it already there.
 */
export async function openShutdownOutage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: Date) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`
    );
    const [open] = await transaction
      .select({ id: outages.id })
      .from(outages)
      .where(isNull(outages.endedAt))
      .limit(1);
    if (open) return open.id;
    const [row] = await transaction
      .insert(outages)
      .values({ startedAt: now, detectedBy: "shutdown" })
      .returning({ id: outages.id });
    return row?.id;
  });
}

/**
 * A process came back. A shutdown that said it was going is closed at the moment this process
 * started. Otherwise a heartbeat the caller read as too old opens a closed row for the gap, once,
 * however many replicas notice it. What comes back is the outage now on record, if any.
 */
export async function noteOutageOnBoot<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly bootAt: Date;
    /** The gap the heartbeat shows, when it shows one. */
    readonly gap?:
      | { readonly startedAt: Date; readonly endedAt: Date }
      | undefined;
  }
): Promise<OutageRow | undefined> {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`
    );
    // A shutdown that said so: it ends where this process began, and only if it began after it.
    const [closed] = await transaction
      .update(outages)
      .set({ endedAt: input.bootAt })
      .where(and(isNull(outages.endedAt), lt(outages.startedAt, input.bootAt)))
      .returning();
    if (closed) return closed;
    const { gap } = input;
    if (!gap) return undefined;
    const [known] = await transaction
      .select()
      .from(outages)
      .where(
        and(
          // The same gap seen by another replica, or a shutdown row already closed inside it.
          lte(outages.startedAt, gap.endedAt),
          or(isNull(outages.endedAt), gt(outages.endedAt, gap.startedAt))
        )
      )
      .orderBy(desc(outages.startedAt))
      .limit(1);
    if (known) return known;
    const [row] = await transaction
      .insert(outages)
      .values({
        startedAt: gap.startedAt,
        endedAt: gap.endedAt,
        detectedBy: "heartbeat",
      })
      .returning();
    return row;
  });
}

export async function readOutage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(outages)
    .where(eq(outages.id, id))
    .limit(1);
  return row;
}

/** Outages over that nobody has recovered from yet, oldest first. */
export async function listUnrecoveredOutages<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, limit = 5) {
  return database
    .select()
    .from(outages)
    .where(and(isNotNull(outages.endedAt), isNull(outages.recoveredAt)))
    .orderBy(asc(outages.startedAt))
    .limit(limit);
}

export async function markOutageRecovered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string, now: Date) {
  await database
    .update(outages)
    .set({ recoveredAt: now })
    .where(and(eq(outages.id, id), isNull(outages.recoveredAt)));
}

/** The newest outage that ended after this moment, for what is still settling after one. */
export async function latestOutageEndedSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, since: Date) {
  const [row] = await database
    .select()
    .from(outages)
    .where(and(isNotNull(outages.endedAt), gt(outages.endedAt, since)))
    .orderBy(desc(outages.endedAt))
    .limit(1);
  return row;
}

/**
 * The outage this moment fell in, if one did: what a message sent then was sent during. Only one
 * that has ended, since a shutdown still open may be one replica going while another serves.
 */
export async function outageCovering<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, at: Date) {
  const [row] = await database
    .select()
    .from(outages)
    .where(
      and(
        lte(outages.startedAt, at),
        isNotNull(outages.endedAt),
        gt(outages.endedAt, at)
      )
    )
    .orderBy(desc(outages.startedAt))
    .limit(1);
  return row;
}

// The one line each person is owed ------------------------------------------------------------

/** Each id once, those held first. */
function union(held: readonly string[], more: readonly string[] = []) {
  return [...new Set([...held, ...more])];
}

/**
 * What this person's line will carry, added to whatever it carries already. Safe to run twice: a
 * task or a reminder already on it is not added again.
 */
export async function addToOutageNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly outageId: string;
    readonly conversationId: string;
    readonly taskIds?: readonly string[] | undefined;
    readonly routineIds?: readonly string[] | undefined;
    readonly missed?: readonly MissedReminder[] | undefined;
    readonly timeNamed?: boolean | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [current] = await transaction
      .select()
      .from(outageNotices)
      .where(
        and(
          eq(outageNotices.outageId, input.outageId),
          eq(outageNotices.conversationId, input.conversationId)
        )
      )
      .for("update")
      .limit(1);
    if (!current) {
      await transaction
        .insert(outageNotices)
        .values({
          outageId: input.outageId,
          conversationId: input.conversationId,
          taskIds: union([], input.taskIds),
          routineIds: union([], input.routineIds),
          missed: [...(input.missed ?? [])],
          timeNamed: input.timeNamed ?? false,
        })
        .onConflictDoNothing();
      return;
    }
    if (current.status !== "pending") return;
    const said = new Set(
      current.missed.map((item) => `${item.at}|${item.say}`)
    );
    await transaction
      .update(outageNotices)
      .set({
        taskIds: union(current.taskIds, input.taskIds),
        routineIds: union(current.routineIds, input.routineIds),
        missed: [
          ...current.missed,
          ...(input.missed ?? []).filter(
            (item) => !said.has(`${item.at}|${item.say}`)
          ),
        ],
        timeNamed: current.timeNamed || input.timeNamed === true,
      })
      .where(
        and(
          eq(outageNotices.outageId, input.outageId),
          eq(outageNotices.conversationId, input.conversationId)
        )
      );
  });
}

/** Lines that can go now: written, not yet sent, and not held until later. */
export async function listDueOutageNotices<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly now: Date; readonly limit: number }
) {
  return database
    .select()
    .from(outageNotices)
    .where(
      and(
        eq(outageNotices.status, "pending"),
        or(isNull(outageNotices.retryAt), lte(outageNotices.retryAt, input.now))
      )
    )
    .orderBy(asc(outageNotices.createdAt))
    .limit(input.limit);
}

/** It went, or it never will: either way the reminders' words it held go now (NL1). */
export async function settleOutageNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly outageId: string;
    readonly conversationId: string;
    readonly status: "sent" | "dropped";
    readonly now: Date;
  }
) {
  await database
    .update(outageNotices)
    .set({ status: input.status, sentAt: input.now, missed: [] })
    .where(
      and(
        eq(outageNotices.outageId, input.outageId),
        eq(outageNotices.conversationId, input.conversationId),
        eq(outageNotices.status, "pending")
      )
    );
}

/** Not now: quiet hours or a pause says when to try again. */
export async function holdOutageNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly outageId: string;
    readonly conversationId: string;
    readonly until: Date;
  }
) {
  await database
    .update(outageNotices)
    .set({ retryAt: input.until })
    .where(
      and(
        eq(outageNotices.outageId, input.outageId),
        eq(outageNotices.conversationId, input.conversationId),
        eq(outageNotices.status, "pending")
      )
    );
}

/**
 * A line that went, or will never go, is gone a day later, and an outage's own row after 90 days,
 * when nothing will ask about it any more. Nothing here is anyone's beyond that.
 */
export async function purgeOutages<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: Date) {
  const dayMs = 24 * 60 * 60 * 1000;
  await database
    .delete(outageNotices)
    .where(
      and(
        inArray(outageNotices.status, ["sent", "dropped"]),
        lt(outageNotices.sentAt, new Date(now.getTime() - dayMs))
      )
    );
  await database
    .delete(outages)
    .where(
      and(
        isNotNull(outages.recoveredAt),
        lt(outages.recoveredAt, new Date(now.getTime() - 90 * dayMs))
      )
    );
}
