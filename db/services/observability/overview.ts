/**
 * The operator API's headline tiles (observability plan 3.9, `GET /overview`), one function per
 * number (OV31): `/ops/api/v1/overview` and `pnpm ctl` both call these. Counts, sums and codes
 * only, from rows that hold no words: spans, points, the cost ledger's money columns and the
 * spend windows. No ref column is selected, so `ops_reader` can run every query here.
 *
 * How many accounts stand behind a market is what small-cell suppression needs (OV10). It is
 * counted from the spend windows, live, for the window itself (TP-SMALL-CELLS): one row per
 * account with a billed call in a UTC day or month, stamped with its last call and its group, and
 * counted without reading whose it is.
 */
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  costLedger,
  costSpendWindows,
  telemetryPoints,
  telemetrySpans,
} from "../../schema/audit";
import type { AuditDatabase } from "../audit/ledger";
import { marketsWhere, protectedGroups } from "./scope";
import type { MarketScope } from "./scope";

/** Groups, as codes. A row that never said its group is `none`. */
function spanPopulationIn(populations: readonly string[]): SQL {
  return inArray(
    sql<string>`coalesce(${telemetrySpans.attributes} ->> 'population', 'none')`,
    [...populations]
  );
}

function pointPopulationIn(populations: readonly string[]): SQL {
  return inArray(
    sql<string>`coalesce(${telemetryPoints.labels} ->> 'population', 'none')`,
    [...populations]
  );
}

export function costPopulationIn(populations: readonly string[]): SQL {
  return inArray(sql<string>`coalesce(${costLedger.population}, 'none')`, [
    ...populations,
  ]);
}

function spanMarketIs(scope: MarketScope) {
  return marketsWhere(sql`${telemetrySpans.attributes} ->> 'market'`, scope);
}

function pointMarketIs(scope: MarketScope) {
  return marketsWhere(sql`${telemetryPoints.labels} ->> 'market'`, scope);
}

const dayMs = 24 * 60 * 60 * 1000;

function utcDayStart(at: number) {
  return new Date(Math.floor(at / dayMs) * dayMs);
}

function utcMonthStart(at: number) {
  const date = new Date(at);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/**
 * Testers and the public with a billed call inside a window, per market: the floor's own count
 * (TP-SMALL-CELLS). An account has one spend-window row per UTC day and per month it spent in,
 * stamped with its last call there, so the rows of one start updated inside the window are distinct
 * accounts active in it. Where the window crosses midnight or the 1st, each start is counted
 * apart and the largest count stands, which can only be fewer than the truth. Every column it reads
 * is one `ops_reader` holds; whose row it is never leaves the database, or even the query.
 */
export async function protectedAccountsLive<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly since: Date;
    readonly until: Date;
    /** The groups counted: testers and the public unless asked otherwise. */
    readonly populations?: readonly string[] | undefined;
  }
) {
  const since = input.since.getTime();
  const until = input.until.getTime();
  const starts = [
    ...new Set(
      [
        utcDayStart(since),
        utcDayStart(until),
        utcMonthStart(since),
        utcMonthStart(until),
      ].map((start) => start.getTime())
    ),
  ].map((start) => new Date(start));
  const rows = await database
    .select({
      market: costSpendWindows.market,
      windowStart: costSpendWindows.windowStart,
      accounts: sql<number>`count(*)::int`,
    })
    .from(costSpendWindows)
    .where(
      and(
        inArray(costSpendWindows.windowStart, starts),
        gte(costSpendWindows.updatedAt, input.since),
        lte(costSpendWindows.updatedAt, input.until),
        inArray(costSpendWindows.population, [
          ...(input.populations ?? protectedGroups),
        ])
      )
    )
    .groupBy(costSpendWindows.market, costSpendWindows.windowStart);
  const most = new Map<string, number>();
  for (const row of rows) {
    most.set(row.market, Math.max(most.get(row.market) ?? 0, row.accounts));
  }
  return most;
}

/** Accounts with a billed call in the last so many minutes, per market. Counted, never named. */
export async function accountsActiveNow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly minutes: number }
) {
  const rows = await database
    .select({
      market: costSpendWindows.market,
      accounts: sql<number>`count(*)::int`,
    })
    .from(costSpendWindows)
    .where(
      and(
        eq(costSpendWindows.windowStart, utcDayStart(input.now)),
        gte(
          costSpendWindows.updatedAt,
          new Date(input.now - input.minutes * 60_000)
        )
      )
    )
    .groupBy(costSpendWindows.market);
  return new Map(rows.map((row) => [row.market, row.accounts]));
}

/**
 * The live stream's figures for a short window, per market, in one query per source, so the
 * stream's load on the database is the same with one viewer or fifty (R12).
 */
export async function liveTotals<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly since: Date;
    readonly until: Date;
    readonly populations: readonly string[];
  }
) {
  const spanMarket = sql<string>`coalesce(${telemetrySpans.attributes} ->> 'market', 'none')`;
  const pointMarket = sql<string>`coalesce(${telemetryPoints.labels} ->> 'market', 'none')`;
  const [turns, spend, points] = await Promise.all([
    database
      .select({
        market: spanMarket,
        turns: sql<number>`count(*)::int`,
        failed: sql<number>`count(*) FILTER (WHERE ${telemetrySpans.outcome} IN ('failed', 'blocked'))::int`,
      })
      .from(telemetrySpans)
      .where(
        and(
          eq(telemetrySpans.name, "turn"),
          gte(telemetrySpans.startedAt, input.since),
          sql`${telemetrySpans.startedAt} < ${input.until}`,
          spanPopulationIn(input.populations)
        )
      )
      .groupBy(spanMarket),
    database
      .select({
        market: costLedger.market,
        adapter: costLedger.adapter,
        calls: sql<number>`count(*)::int`,
        knownMicros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
        unknownCalls: sql<number>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL)::int`,
      })
      .from(costLedger)
      .where(
        and(
          gte(costLedger.at, input.since),
          sql`${costLedger.at} < ${input.until}`,
          costPopulationIn(input.populations)
        )
      )
      .groupBy(costLedger.market, costLedger.adapter),
    database
      .select({
        name: telemetryPoints.name,
        market: pointMarket,
        adapter: sql<string>`coalesce(${telemetryPoints.labels} ->> 'adapter', 'none')`,
        sum: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
      })
      .from(telemetryPoints)
      .where(
        and(
          inArray(telemetryPoints.name, [
            "turn.inbound",
            "ops.failure",
            "vendor.errors",
            "vendor.refusals",
          ]),
          gte(telemetryPoints.at, input.since),
          sql`${telemetryPoints.at} < ${input.until}`
        )
      )
      .groupBy(telemetryPoints.name, sql`2`, sql`3`),
  ]);
  return { turns, spend, points };
}

/** The counters that must stay at zero, as AL8 and AL9 read them. */
const mustStayZero = [
  "telemetry.content_canary",
  "telemetry.unknown_attribute",
  "card.guard_hit",
  "audit.write_failures",
  "telemetry.dropped",
  // A safety read that found mail no ping announced (round 7's cold check).
  "mail_push.missed",
  // An app connection that never finished, and an app's first read that failed (OLK23); AL8 says
  // which app and market.
  "apps.connect_unfinished",
  "apps.first_read_failed",
] as const;

/** Every headline tile for one window, market and set of groups. */
export async function opsOverview<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: MarketScope & {
    readonly since: Date;
    readonly now: number;
    readonly populations: readonly string[];
  }
) {
  const turnsWhere = and(
    eq(telemetrySpans.name, "turn"),
    gte(telemetrySpans.startedAt, input.since),
    spanMarketIs(input),
    spanPopulationIn(input.populations)
  );
  const [turns] = await database
    .select({
      total: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${telemetrySpans.outcome} IN ('failed', 'blocked'))::int`,
    })
    .from(telemetrySpans)
    .where(turnsWhere);
  const pointsOf = (name: string, extra?: SQL) =>
    and(
      eq(telemetryPoints.name, name),
      gte(telemetryPoints.at, input.since),
      pointMarketIs(input),
      extra
    );
  const [inbound] = await database
    .select({
      count: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
    })
    .from(telemetryPoints)
    .where(pointsOf("turn.inbound", pointPopulationIn(input.populations)));
  const [failures] = await database
    .select({
      count: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
    })
    .from(telemetryPoints)
    .where(pointsOf("ops.failure"));
  const [delivered] = await database
    .select({
      samples: sql<number>`count(*)::int`,
      p50: sql<
        number | null
      >`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${telemetryPoints.value})`,
      p90: sql<
        number | null
      >`percentile_cont(0.9) WITHIN GROUP (ORDER BY ${telemetryPoints.value})`,
    })
    .from(telemetryPoints)
    .where(pointsOf("turn.delivered", pointPopulationIn(input.populations)));
  const [spend] = await database
    .select({
      knownMicros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
      unknownCalls: sql<number>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL)::int`,
      calls: sql<number>`count(*)::int`,
    })
    .from(costLedger)
    .where(
      and(
        gte(costLedger.at, input.since),
        marketsWhere(costLedger.market, input),
        costPopulationIn(input.populations)
      )
    );
  const zero = await database
    .select({
      name: telemetryPoints.name,
      count: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
    })
    .from(telemetryPoints)
    .where(
      and(
        inArray(telemetryPoints.name, [...mustStayZero]),
        gte(telemetryPoints.at, input.since)
      )
    )
    .groupBy(telemetryPoints.name);
  const zeroCounts = new Map(zero.map((row) => [row.name, row.count]));
  return {
    turns: turns?.total ?? 0,
    turnsFailed: turns?.failed ?? 0,
    inbound: inbound?.count ?? 0,
    failures: failures?.count ?? 0,
    deliveredSamples: delivered?.samples ?? 0,
    deliveredP50Ms: delivered?.p50 ?? undefined,
    deliveredP90Ms: delivered?.p90 ?? undefined,
    spentMicros: spend?.knownMicros ?? 0,
    unpricedCalls: spend?.unknownCalls ?? 0,
    calls: spend?.calls ?? 0,
    mustStayZero: mustStayZero.map((name) => ({
      name,
      count: zeroCounts.get(name) ?? 0,
    })),
  };
}
