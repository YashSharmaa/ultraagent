/**
 * The rollup's fold of the accounts behind each split of spans the operator API shows (F29,
 * decision CCO5), an hour at a time: a span names nobody, but the billed calls of its trace were
 * someone's (`cost_ledger`, the person where the trace carried one, else the identity, OV27), so
 * the fold counts the distinct accounts behind the testers' and public spans of each split, by
 * market, and keeps only that count. It runs with the rollup's own rights, never `ops_reader`'s;
 * the views read the counts through `observability/split-accounts.ts`.
 */
import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  accountSplits,
  hoursToFold,
  splitAccountsHourMs,
  splitIdOf,
} from "@core/telemetry/split-accounts";
import { costLedger, telemetrySpans } from "../schema/audit";
import { spanSplitAccountsHour } from "../schema/split-accounts";
import type { AuditDatabase } from "./audit/ledger";
import { protectedGroups } from "./observability/scope";
import { spanDimension } from "./observability/spans";

const spanMarket = sql<string>`coalesce(${telemetrySpans.attributes} ->> 'market', 'none')`;
const spanPopulation = sql`${telemetrySpans.attributes} ->> 'population'`;
/** How far from a span's hour its trace's billed calls are looked for: a long job's run late. */
const traceReachMs = 24 * splitAccountsHourMs;
/** What `span_split_accounts_hour_codes_check` lets a key be. */
const keyPattern = /^[A-Za-z0-9_.:|/-]{0,400}$/u; // Postgres holds the length apart.

/**
 * One hour's counts for every split, in place of what was there: this hour and the one before are
 * folded each minute, so a span that lands late is counted. How many rows were written.
 */
export async function foldSplitAccounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  let written = 0;
  for (const bucket of hoursToFold(now)) {
    const from = new Date(bucket);
    const to = new Date(bucket + splitAccountsHourMs);
    const rows: (typeof spanSplitAccountsHour.$inferInsert)[] = [];
    // Each trace's accounts, once: a turn bills several calls, every one of them the same person's.
    const traces = database
      .selectDistinct({
        traceId: costLedger.traceId,
        account:
          sql<string>`coalesce(${costLedger.personRef}, ${costLedger.subjectRef})`.as(
            "account"
          ),
      })
      .from(costLedger)
      .where(
        and(
          isNotNull(costLedger.traceId),
          sql`coalesce(${costLedger.personRef}, ${costLedger.subjectRef}) IS NOT NULL`,
          gte(costLedger.at, new Date(bucket - traceReachMs)),
          lt(
            costLedger.at,
            new Date(bucket + splitAccountsHourMs + traceReachMs)
          )
        )
      )
      .as("trace_accounts");
    for (const { names, by } of accountSplits) {
      const key = sql<string>`concat_ws('|', ${sql.join(
        by.map((dimension) => spanDimension(dimension)),
        sql`, `
      )})`;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One bounded read a split.
      const counted = await database
        .select({
          name: telemetrySpans.name,
          key,
          market: spanMarket,
          accounts: sql<number>`count(DISTINCT ${traces.account})::int`,
        })
        .from(telemetrySpans)
        .innerJoin(traces, eq(traces.traceId, telemetrySpans.traceId))
        .where(
          and(
            inArray(telemetrySpans.name, [...names]),
            gte(telemetrySpans.startedAt, from),
            lt(telemetrySpans.startedAt, to),
            sql`${spanPopulation} IN (${sql.join(
              protectedGroups.map((group) => sql`${group}`),
              sql`, `
            )})`
          )
        )
        .groupBy(sql`1`, sql`2`, sql`3`);
      for (const row of counted) {
        // A key the table's own check would refuse is left out, so one odd code loses one row.
        if (row.accounts <= 0 || !keyPattern.test(row.key)) continue;
        rows.push({
          bucket: from,
          name: row.name,
          split: splitIdOf(by),
          key: row.key,
          market: row.market,
          accounts: row.accounts,
        });
      }
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One hour at a time, in its own transaction.
    await database.transaction(async (transaction) => {
      await transaction
        .delete(spanSplitAccountsHour)
        .where(eq(spanSplitAccountsHour.bucket, from));
      if (rows.length > 0) {
        await transaction.insert(spanSplitAccountsHour).values(rows);
      }
    });
    written += rows.length;
  }
  return written;
}

/** Counts kept longer than the spans they were read from describe nothing that is still here. */
export async function purgeSplitAccounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, before: Date) {
  await database
    .delete(spanSplitAccountsHour)
    .where(lt(spanSplitAccountsHour.bucket, before));
}
