/**
 * One metric over time, `GET /ops/api/v1/series` and `pnpm ctl` alike (OV31). Raw points answer
 * the API's windows, all inside the 35 days points are kept; the minute, hour and day rollups
 * carry them further. A label to break down by is a code the route took from a closed enum, and
 * it reaches SQL only as a bound value, never as an identifier.
 */
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { telemetryPoints } from "../../schema/audit";
import type { AuditDatabase } from "../audit/ledger";
import { marketsWhere, protectedRow } from "./scope";
import type { MarketScope } from "./scope";

export const seriesSteps = ["minute", "hour", "day"] as const;
export type SeriesStep = (typeof seriesSteps)[number];

/** What a missing label reads as, so a row without one is still counted somewhere. */
export const noLabel = "none";

/** Points that say no group are the deployment's own: a resource sample, a queue reading. */
function pointInGroups(populations: readonly string[]) {
  return sql`(${telemetryPoints.labels} ->> 'population' IS NULL OR ${telemetryPoints.labels} ->> 'population' IN (${sql.join(
    populations.map((population) => sql`${population}`),
    sql`, `
  )}))`;
}

const pointMarket = sql`${telemetryPoints.labels} ->> 'market'`;
const pointPopulation = sql`${telemetryPoints.labels} ->> 'population'`;

/**
 * One metric in buckets of a minute, an hour or a day, optionally by one label. Each bucket says
 * how many of its points came from testers and the public where they are served, which is what a
 * floor counts (TP-SMALL-CELLS).
 */
export async function metricSeries<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: MarketScope & {
    readonly name: string;
    readonly since: Date;
    readonly until: Date;
    readonly step: SeriesStep;
    readonly by: string | undefined;
    readonly populations: readonly string[];
  }
) {
  const bucket = sql<Date>`date_trunc(${input.step}, ${telemetryPoints.at})`;
  const group =
    input.by === undefined
      ? sql<string>`${noLabel}`
      : sql<string>`coalesce(${telemetryPoints.labels} ->> ${input.by}, ${noLabel})`;
  const rows = await database
    .select({
      bucket,
      group,
      count: sql<number>`count(*)::int`,
      protectedCount: sql<number>`count(*) FILTER (WHERE ${protectedRow(pointMarket, pointPopulation, input.serving)})::int`,
      sum: sql<number>`sum(${telemetryPoints.value})::float8`,
      max: sql<number>`max(${telemetryPoints.value})::float8`,
      p50: sql<
        number | null
      >`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${telemetryPoints.value})`,
      p95: sql<
        number | null
      >`percentile_cont(0.95) WITHIN GROUP (ORDER BY ${telemetryPoints.value})`,
    })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, input.name),
        gte(telemetryPoints.at, input.since),
        lt(telemetryPoints.at, input.until),
        marketsWhere(pointMarket, input),
        pointInGroups(input.populations)
      )
    )
    // By position: the same expression with bound values is a different one to Postgres.
    .groupBy(sql`1`, sql`2`)
    .orderBy(sql`1`, sql`2`);
  return rows.map((row) => ({
    bucket: new Date(row.bucket),
    group: row.group,
    count: row.count,
    protectedCount: row.protectedCount,
    sum: row.sum,
    max: row.max,
    p50: row.p50 ?? undefined,
    p95: row.p95 ?? undefined,
  }));
}

/** The newest point of each series of a gauge, by its labels, for a live tile. */
export async function latestByLabel<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly names: readonly string[];
    readonly since: Date;
    readonly labels: readonly string[];
  }
) {
  if (input.names.length === 0) return [];
  const rows = await database
    .select({
      name: telemetryPoints.name,
      labels: telemetryPoints.labels,
      value: telemetryPoints.value,
      at: telemetryPoints.at,
    })
    .from(telemetryPoints)
    .where(
      and(
        inArray(telemetryPoints.name, [...input.names]),
        gte(telemetryPoints.at, input.since)
      )
    )
    .orderBy(desc(telemetryPoints.at))
    .limit(5000);
  const newest = new Map<
    string,
    {
      readonly name: string;
      readonly labels: Readonly<Record<string, string>>;
      readonly value: number;
      readonly at: Date;
    }
  >();
  for (const row of rows) {
    const labels = Object.fromEntries(
      input.labels.map((label) => [label, row.labels[label] ?? noLabel])
    );
    const key = [row.name, ...Object.values(labels)].join("|");
    if (!newest.has(key)) {
      newest.set(key, { name: row.name, labels, value: row.value, at: row.at });
    }
  }
  return [...newest.values()];
}

/**
 * The most and the sum of a metric per label over a window, for counters and peaks, with how many
 * points came from testers and the public where served (TP-SMALL-CELLS). Groups left out count
 * every group, as the deployment's own gauges need.
 */
export async function metricTotals<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: Partial<MarketScope> & {
    readonly name: string;
    readonly since: Date;
    readonly labels: readonly string[];
    readonly populations?: readonly string[] | undefined;
  }
) {
  const keyOf = sql<string>`concat_ws('|', ${sql.join(
    input.labels.map(
      (label) =>
        sql`coalesce(${telemetryPoints.labels} ->> ${label}, ${noLabel})`
    ),
    sql`, `
  )})`;
  const rows = await database
    .select({
      key: keyOf,
      count: sql<number>`count(*)::int`,
      protectedCount: sql<number>`count(*) FILTER (WHERE ${protectedRow(pointMarket, pointPopulation, input.serving)})::int`,
      sum: sql<number>`sum(${telemetryPoints.value})::float8`,
      max: sql<number>`max(${telemetryPoints.value})::float8`,
    })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, input.name),
        gte(telemetryPoints.at, input.since),
        marketsWhere(pointMarket, {
          market: input.market,
          heldBack: input.heldBack,
        }),
        input.populations === undefined
          ? undefined
          : pointInGroups(input.populations)
      )
    )
    .groupBy(sql`1`);
  return rows.map((row) => ({
    labels: Object.fromEntries(
      input.labels.map((label, index) => [
        label,
        row.key.split("|")[index] ?? noLabel,
      ])
    ),
    count: row.count,
    protectedCount: row.protectedCount,
    sum: row.sum,
    max: row.max,
  }));
}
