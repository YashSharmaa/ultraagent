/**
 * Rate limits for the few routes anyone can call, held in the database so every replica counts
 * the same requests. It takes its database handle, as the other operator services do.
 */
import { and, eq, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { requestWindows } from "../schema/request-windows";
import type { AuditDatabase } from "./audit/ledger";

/** Every source together, which is what is left when a source can lie about itself. */
const everyone = "everyone";

export interface RequestLimit {
  readonly door: string;
  /** A keyed hash of where this came from. Spoofable, which is what `perEveryone` is for. */
  readonly source: string;
  readonly windowMs: number;
  readonly perSource: number;
  readonly perEveryone: number;
  readonly now: number;
}

async function countOne<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  key: {
    readonly door: string;
    readonly source: string;
    readonly windowStart: Date;
  }
) {
  const [row] = await database
    .insert(requestWindows)
    .values({ ...key, used: 1 })
    .onConflictDoUpdate({
      target: [
        requestWindows.door,
        requestWindows.source,
        requestWindows.windowStart,
      ],
      set: { used: sql`${requestWindows.used} + 1` },
    })
    .returning({ used: requestWindows.used });
  return row?.used ?? Number.POSITIVE_INFINITY;
}

/**
 * Whether this request may go on. Refused by its source, it costs everyone else nothing. A
 * window that has passed goes here too, so a source's hash outlives its window by one request
 * at most, and no job has to be running for that to hold.
 */
export async function takeRequestSlot<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, limit: RequestLimit) {
  const windowStart = new Date(
    Math.floor(limit.now / limit.windowMs) * limit.windowMs
  );
  await database
    .delete(requestWindows)
    .where(
      and(
        eq(requestWindows.door, limit.door),
        lt(requestWindows.windowStart, windowStart)
      )
    );
  const bySource = await countOne(database, {
    door: limit.door,
    source: limit.source,
    windowStart,
  });
  if (bySource > limit.perSource) return false;
  const byEveryone = await countOne(database, {
    door: limit.door,
    source: everyone,
    windowStart,
  });
  return byEveryone <= limit.perEveryone;
}

/** One window's count for one source, as the app caps take it (the apps round, CMCMPTOOLS5). */
export interface WindowAmount {
  readonly door: string;
  readonly source: string;
  readonly windowStart: Date;
  readonly amount: number;
}

/**
 * Add an amount to one window's count only if the count stays at or under its ceiling: the check
 * and the add are one statement, so replicas taking at the same moment never pass the ceiling
 * between them. A window of this door that has passed goes here too, as in `takeRequestSlot`. True
 * when it was taken; nothing is taken otherwise.
 */
export async function takeAmount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: WindowAmount & { readonly ceiling: number }
) {
  if (
    !Number.isSafeInteger(input.amount) ||
    input.amount < 0 ||
    input.amount > input.ceiling
  ) {
    return false;
  }
  await database
    .delete(requestWindows)
    .where(
      and(
        eq(requestWindows.door, input.door),
        lt(requestWindows.windowStart, input.windowStart)
      )
    );
  const rows = await database
    .insert(requestWindows)
    .values({
      door: input.door,
      source: input.source,
      windowStart: input.windowStart,
      used: input.amount,
    })
    .onConflictDoUpdate({
      target: [
        requestWindows.door,
        requestWindows.source,
        requestWindows.windowStart,
      ],
      set: { used: sql`${requestWindows.used} + ${input.amount}` },
      setWhere: sql`${requestWindows.used} + ${input.amount} <= ${input.ceiling}`,
    })
    .returning({ used: requestWindows.used });
  return rows.length > 0;
}

/** Give back what a refused or settled run took, never below nothing. */
export async function giveBackAmount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, input: WindowAmount) {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) return;
  await database
    .update(requestWindows)
    .set({
      used: sql`GREATEST(${requestWindows.used} - ${input.amount}, 0)`,
    })
    .where(
      and(
        eq(requestWindows.door, input.door),
        eq(requestWindows.source, input.source),
        eq(requestWindows.windowStart, input.windowStart)
      )
    );
}
