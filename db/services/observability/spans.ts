/**
 * Spans over time and broken down (`GET /ops/api/v1/spans/series` and `/spans/breakdown`), one
 * function per number (OV31). Durations come from spans and nothing else (OV29). An attribute to
 * break down by reaches SQL only as a bound value, and the route has already held it to a closed
 * enum; whatever value a row holds is checked against its own list before it is shown.
 */
import { and, gte, inArray, lt, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { telemetrySpans } from "../../schema/audit";
import type { AuditDatabase } from "../audit/ledger";
import { marketsWhere, protectedRow } from "./scope";
import type { MarketScope } from "./scope";
import { noLabel } from "./series";
import type { SeriesStep } from "./series";

/** Spans that never said their group are older than the label, or the deployment's own. */
function spanInGroups(populations: readonly string[]): SQL {
  return sql`(${telemetrySpans.attributes} ->> 'population' IS NULL OR ${telemetrySpans.attributes} ->> 'population' IN (${sql.join(
    populations.map((population) => sql`${population}`),
    sql`, `
  )}))`;
}

/** Where a dimension is held on a span: a column, or an allow-listed attribute. */
export function spanDimension(by: string | undefined): SQL<string> {
  if (by === undefined) return sql<string>`${noLabel}`;
  if (by === "outcome") return sql<string>`${telemetrySpans.outcome}`;
  if (by === "error_tag") {
    return sql<string>`coalesce(${telemetrySpans.errorTag}, ${noLabel})`;
  }
  return sql<string>`coalesce(${telemetrySpans.attributes} ->> ${by}, ${noLabel})`;
}

const spanMarket = sql`${telemetrySpans.attributes} ->> 'market'`;
const spanPopulation = sql`${telemetrySpans.attributes} ->> 'population'`;

function spansWhere(
  input: MarketScope & {
    readonly names: readonly string[];
    readonly since: Date;
    readonly until?: Date | undefined;
    readonly populations: readonly string[];
  }
) {
  return and(
    inArray(telemetrySpans.name, [...input.names]),
    gte(telemetrySpans.startedAt, input.since),
    input.until === undefined
      ? undefined
      : lt(telemetrySpans.startedAt, input.until),
    marketsWhere(spanMarket, input),
    spanInGroups(input.populations)
  );
}

/** Spans from testers and the public where served: what a floor counts (TP-SMALL-CELLS). */
function protectedSpans(serving: readonly string[] | undefined) {
  return sql<number>`count(*) FILTER (WHERE ${protectedRow(spanMarket, spanPopulation, serving)})::int`;
}

const percentile = (fraction: number) =>
  sql<
    number | null
  >`percentile_cont(${fraction}) WITHIN GROUP (ORDER BY ${telemetrySpans.durationMs})`;

const failedCount = sql<number>`count(*) FILTER (WHERE ${telemetrySpans.outcome} IN ('failed', 'blocked'))::int`;
const deniedCount = sql<number>`count(*) FILTER (WHERE ${telemetrySpans.outcome} = 'denied')::int`;

/** One span name in buckets, optionally by one dimension. */
export async function spanSeries<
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
  const bucket = sql<Date>`date_trunc(${input.step}, ${telemetrySpans.startedAt})`;
  const group = spanDimension(input.by);
  const rows = await database
    .select({
      bucket,
      group,
      count: sql<number>`count(*)::int`,
      protectedCount: protectedSpans(input.serving),
      failed: failedCount,
      p50: percentile(0.5),
      p95: percentile(0.95),
    })
    .from(telemetrySpans)
    .where(spansWhere({ ...input, names: [input.name] }))
    // By position: the same expression with bound values is a different one to Postgres.
    .groupBy(sql`1`, sql`2`)
    .orderBy(sql`1`, sql`2`);
  return rows.map((row) => ({
    bucket: new Date(row.bucket),
    group: row.group,
    count: row.count,
    protectedCount: row.protectedCount,
    failed: row.failed,
    p50: row.p50 ?? undefined,
    p95: row.p95 ?? undefined,
  }));
}

/** The busiest values of one dimension for some span names, with their speed and failures. */
export async function spanBreakdown<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: MarketScope & {
    readonly names: readonly string[];
    readonly since: Date;
    readonly by: readonly string[];
    readonly populations: readonly string[];
    readonly limit: number;
  }
) {
  const dimensions = input.by.map((by) => spanDimension(by));
  const key = sql<string>`concat_ws('|', ${sql.join(dimensions, sql`, `)})`;
  const rows = await database
    .select({
      name: telemetrySpans.name,
      key,
      count: sql<number>`count(*)::int`,
      protectedCount: protectedSpans(input.serving),
      failed: failedCount,
      denied: deniedCount,
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
      ttftP95: sql<
        number | null
      >`percentile_cont(0.95) WITHIN GROUP (ORDER BY (${telemetrySpans.attributes} ->> 'ttft_ms')::float8)`,
      ttftSamples: sql<number>`count(*) FILTER (WHERE (${telemetrySpans.attributes} ->> 'ttft_ms') IS NOT NULL)::int`,
      cold: sql<number>`count(*) FILTER (WHERE coalesce((${telemetrySpans.attributes} ->> 'cached_tokens')::float8, 0) = 0)::int`,
    })
    .from(telemetrySpans)
    .where(spansWhere(input))
    .groupBy(sql`1`, sql`2`)
    .orderBy(sql`count(*) DESC`)
    .limit(input.limit);
  return rows.map((row) => ({
    name: row.name,
    dims: Object.fromEntries(
      input.by.map((by, index) => [by, row.key.split("|")[index] ?? noLabel])
    ),
    count: row.count,
    protectedCount: row.protectedCount,
    failed: row.failed,
    denied: row.denied,
    p50: row.p50 ?? undefined,
    p95: row.p95 ?? undefined,
    p99: row.p99 ?? undefined,
    ttftP95: row.ttftP95 ?? undefined,
    ttftSamples: row.ttftSamples,
    cold: row.cold,
  }));
}
