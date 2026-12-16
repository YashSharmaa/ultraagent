/**
 * Peaks and load (`GET /ops/api/v1/traffic`; observability plan 3.7). Fifteen-minute buckets per
 * market for 35 days, each day's busiest bucket for 25 months, and the concurrency gauges the
 * scheduler samples every 15 seconds. Everyone counts here, the founders included, because their
 * load is real load. When people use the product, in their own time, is not here: it is the
 * usage meter's weekly aggregate, shown only as shares over a gate (OV32).
 */
import { and, asc, eq, gte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { telemetrySpans } from "../../schema/audit";
import { load15m, loadDaily } from "../../schema/telemetry";
import type { AuditDatabase } from "../audit/ledger";
import { latestByLabel } from "./series";

const fifteenMinutes = 15 * 60;

export async function trafficView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly since: Date;
    readonly now: number;
    readonly market: string | undefined;
  }
) {
  const [buckets, days, turnStarts, gauges] = await Promise.all([
    database
      .select({
        bucket: load15m.bucket,
        market: load15m.market,
        activeEvents: load15m.activeEvents,
        modelCalls: load15m.modelCalls,
        tasksStarted: load15m.tasksStarted,
        browsersOpened: load15m.browsersOpened,
        busiestMinuteTurns: load15m.busiestMinuteTurns,
        maxTurnsInFlight: load15m.maxTurnsInFlight,
        maxBrowsersOpen: load15m.maxBrowsersOpen,
      })
      .from(load15m)
      .where(
        and(
          gte(load15m.bucket, input.since),
          input.market === undefined
            ? undefined
            : eq(load15m.market, input.market)
        )
      )
      .orderBy(asc(load15m.bucket), asc(load15m.market)),
    database
      .select({
        day: loadDaily.day,
        market: loadDaily.market,
        busiestBucket: loadDaily.busiestBucket,
        activeEvents: loadDaily.activeEvents,
        busiestMinuteTurns: loadDaily.busiestMinuteTurns,
        maxTurnsInFlight: loadDaily.maxTurnsInFlight,
        maxBrowsersOpen: loadDaily.maxBrowsersOpen,
        merged: loadDaily.merged,
      })
      .from(loadDaily)
      .where(
        and(
          gte(loadDaily.day, input.since),
          eq(loadDaily.market, input.market ?? "cell")
        )
      )
      .orderBy(asc(loadDaily.day)),
    // Straight from the turns, for a window the load job has not reached yet.
    database
      .select({
        bucket: sql<Date>`to_timestamp(floor(extract(epoch from ${telemetrySpans.startedAt}) / ${fifteenMinutes}) * ${fifteenMinutes})`,
        market: sql<string>`coalesce(${telemetrySpans.attributes} ->> 'market', 'none')`,
        turns: sql<number>`count(*)::int`,
      })
      .from(telemetrySpans)
      .where(
        and(
          eq(telemetrySpans.name, "turn"),
          gte(telemetrySpans.startedAt, input.since),
          input.market === undefined
            ? undefined
            : sql`${telemetrySpans.attributes} ->> 'market' = ${input.market}`
        )
      )
      .groupBy(sql`1`, sql`2`)
      .orderBy(sql`1`, sql`2`),
    latestByLabel(database, {
      names: [
        "load.turns_in_flight",
        "load.tasks_running",
        "load.browsers_open",
      ],
      since: new Date(input.now - 5 * 60_000),
      labels: ["market", "kind"],
    }),
  ]);
  return {
    buckets,
    days,
    turnStarts: turnStarts.map((row) => ({
      bucket: new Date(row.bucket),
      market: row.market,
      turns: row.turns,
    })),
    gauges,
  };
}
