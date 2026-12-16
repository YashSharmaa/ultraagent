/**
 * The EQ round's day counts, written and read (plan 7.4; decisions EQ17 and EQ62). A count is a
 * day, a market, a name, a closed code and a number, upserted the way the crisis referrals are
 * (`countCrisisReferral`): no subject, no trace and no time of day reaches a row. A read covering
 * fewer than 20 accounts shows nothing, and an account count nobody has folded yet is none.
 *
 * E12's weekly figures are read here too, from the nightly fold (`kpi_followups_daily`) and the
 * week's active accounts, each share held to 20 behind it, and the days behind E12's stop chart
 * (EQ-STOP-CUSUM, decision SQ6), which the alert job reads for AL20 the same way.
 */
import { and, gte, lte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  followUpShares,
  isEqDayCount,
  shownEqCounts,
} from "@core/telemetry/eq";
import type { EqDayCount, FollowUpWeek, StopDay } from "@core/telemetry/eq";
import { isCounterDayCount } from "@core/telemetry/counters";
import { eqDayCounts, followUpDaily } from "../schema/eq";
import { kpiDaily } from "../schema/kpis";
import type { AuditDatabase } from "./audit/ledger";

const dayMs = 24 * 60 * 60_000;

/** A sum over no rows is null in SQL, which here is none. */
const orZero = (value: number | undefined) => value ?? 0;

function dayOf(at: number) {
  return new Date(at).toISOString().slice(0, 10);
}

function shiftDay(day: string, days: number) {
  return dayOf(Date.parse(`${day}T00:00:00Z`) + days * dayMs);
}

/**
 * One more of a closed code on its UTC day in a market. A name and code off the list are refused
 * before anything is written: a count's code is ours, never a word of theirs.
 */
export async function countEqDay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: EqDayCount & {
    readonly market: string;
    readonly at: number;
    readonly by?: number | undefined;
  }
) {
  if (!isEqDayCount(input.name, input.code)) {
    throw new Error(`"${input.name}" has no day count "${input.code}".`);
  }
  const by = Math.max(1, Math.floor(input.by ?? 1));
  await database
    .insert(eqDayCounts)
    .values({
      day: dayOf(input.at),
      market: input.market,
      name: input.name,
      code: input.code,
      count: by,
    })
    .onConflictDoUpdate({
      target: [
        eqDayCounts.day,
        eqDayCounts.market,
        eqDayCounts.name,
        eqDayCounts.code,
      ],
      set: { count: sql`${eqDayCounts.count} + ${by}` },
    });
}

/**
 * One more of a memory day count (decision IN12; memory/I6): the capture funnel, the consent
 * question and how a line to keep read for health (MEM-HEALTH-TYPED), which say what someone stated
 * and answered, so they are counted by day and market in this table and never as points. A name
 * and code off `core/telemetry/counters.ts`' lists are refused before anything is written.
 */
export async function countMemoryDay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly name:
      | "memory.capture"
      | "memory.consent"
      | "memory.health"
      | "memory.merge";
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

/**
 * The fewest distinct accounts a read of these days in this market is known to cover: the busiest
 * day's active accounts across every population, from the nightly fold. A day not folded yet adds
 * nothing, so a read of today alone covers none and shows nothing.
 */
async function accountsCovered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly from: string; readonly to: string; readonly market: string }
) {
  const rows = await database
    .select({
      day: kpiDaily.day,
      accounts: sql<number>`sum(${kpiDaily.accountsDau})::int`,
    })
    .from(kpiDaily)
    .where(
      and(
        gte(kpiDaily.day, input.from),
        lte(kpiDaily.day, input.to),
        sql`${kpiDaily.market} = ${input.market}`
      )
    )
    .groupBy(kpiDaily.day);
  return rows.reduce((most, row) => Math.max(most, row.accounts), 0);
}

/** A market's day counts over a run of UTC days, both ends included, or nothing under the floor. */
export async function readEqDayCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly from: string; readonly to: string; readonly market: string }
) {
  const [rows, covered] = await Promise.all([
    database
      .select({
        name: eqDayCounts.name,
        code: eqDayCounts.code,
        count: sql<number>`sum(${eqDayCounts.count})::int`,
      })
      .from(eqDayCounts)
      .where(
        and(
          gte(eqDayCounts.day, input.from),
          lte(eqDayCounts.day, input.to),
          sql`${eqDayCounts.market} = ${input.market}`
        )
      )
      .groupBy(eqDayCounts.name, eqDayCounts.code),
    accountsCovered(database, input),
  ]);
  return shownEqCounts({
    market: input.market,
    from: input.from,
    to: input.to,
    accountsCovered: covered,
    rows,
  });
}

/** How far back E12's stop chart reads: at rest it is back at zero within a week or two. */
const stopChartDays = 120;

/**
 * Each market's days of follow-ups and the stops after them, oldest first, from `from` to `to`
 * (UTC days, both ends included), as E12's stop chart reads them. A day the fold has no row for
 * is a day with none.
 */
export async function readStopDays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly from: string; readonly to: string }
) {
  const rows = await database
    .select({
      day: followUpDaily.day,
      market: followUpDaily.market,
      sent: sql<number>`coalesce(sum(${followUpDaily.careSent}), 0)::int`,
      stopped: sql<number>`coalesce(sum(${followUpDaily.checkinsStopped}), 0)::int`,
    })
    .from(followUpDaily)
    .where(
      and(gte(followUpDaily.day, input.from), lte(followUpDaily.day, input.to))
    )
    .groupBy(followUpDaily.day, followUpDaily.market)
    .orderBy(followUpDaily.day);
  const byMarket = new Map<string, StopDay[]>();
  for (const row of rows) {
    const days = byMarket.get(row.market) ?? [];
    days.push({ day: row.day, sent: row.sent, stopped: row.stopped });
    byMarket.set(row.market, days);
  }
  return byMarket;
}

/** Each market's weekly active accounts on a day, across every population: EQ17's floor for E12. */
export async function readWeekAccounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, day: string) {
  const rows = await database
    .select({
      market: kpiDaily.market,
      accounts: sql<number>`coalesce(sum(${kpiDaily.accountsWau}), 0)::int`,
    })
    .from(kpiDaily)
    .where(sql`${kpiDaily.day} = ${day}`)
    .groupBy(kpiDaily.market);
  return new Map(rows.map((row) => [row.market, row.accounts]));
}

/** The stop chart's window: the days it reads, ending `to`. */
export function stopChartWindow(to: string) {
  return { from: shiftDay(to, -(stopChartDays - 1)), to };
}

/**
 * E11 version 2 and E12 for the 7 UTC days ending `to`, in one market: follow-ups and logistics
 * lines apart, from the nightly fold, with the week's active accounts as E12's denominator, and
 * the days before it that E12's stop chart reads.
 */
export async function readFollowUpWeek<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly to: string; readonly market: string }
) {
  const from = shiftDay(input.to, -6);
  const [folded] = await database
    .select({
      careSent: sql<number>`coalesce(sum(${followUpDaily.careSent}), 0)::int`,
      careAnswered: sql<number>`coalesce(sum(${followUpDaily.careAnswered}), 0)::int`,
      careOffered: sql<number>`coalesce(sum(${followUpDaily.careOffered}), 0)::int`,
      careTaken: sql<number>`coalesce(sum(${followUpDaily.careTaken}), 0)::int`,
      careReacted: sql<number>`coalesce(sum(${followUpDaily.careReacted}), 0)::int`,
      checkinsStopped: sql<number>`coalesce(sum(${followUpDaily.checkinsStopped}), 0)::int`,
      logisticsSent: sql<number>`coalesce(sum(${followUpDaily.logisticsSent}), 0)::int`,
      logisticsAnswered: sql<number>`coalesce(sum(${followUpDaily.logisticsAnswered}), 0)::int`,
    })
    .from(followUpDaily)
    .where(
      and(
        gte(followUpDaily.day, from),
        lte(followUpDaily.day, input.to),
        sql`${followUpDaily.market} = ${input.market}`
      )
    );
  const [active] = await database
    .select({
      accounts: sql<number>`coalesce(sum(${kpiDaily.accountsWau}), 0)::int`,
    })
    .from(kpiDaily)
    .where(
      and(
        sql`${kpiDaily.day} = ${input.to}`,
        sql`${kpiDaily.market} = ${input.market}`
      )
    );
  const stopDays = await readStopDays(database, stopChartWindow(input.to));
  const week: FollowUpWeek = {
    sent: orZero(folded?.careSent),
    answered: orZero(folded?.careAnswered),
    reacted: orZero(folded?.careReacted),
    stopped: orZero(folded?.checkinsStopped),
    offered: orZero(folded?.careOffered),
    taken: orZero(folded?.careTaken),
    activeAccounts: orZero(active?.accounts),
    days: stopDays.get(input.market) ?? [],
  };
  const logisticsSent = orZero(folded?.logisticsSent);
  return {
    from,
    to: input.to,
    market: input.market,
    followUps: followUpShares(week),
    // E11 version 2: the lines we started, care and logistics apart, each held to 20.
    proactiveLines: {
      carePerActiveAccount: followUpShares(week).perActiveAccount,
      logisticsPerActiveAccount:
        week.activeAccounts >= 20 ? logisticsSent / week.activeAccounts : null,
      careAnswered: followUpShares(week).answered,
      logisticsAnswered:
        logisticsSent >= 20
          ? orZero(folded?.logisticsAnswered) / logisticsSent
          : null,
    },
  };
}
