/**
 * The beta-gate round's counters, read (`GET /ops/api/v1/counters`; decision
 * IN12): for each name, how many points and their sum, and the same by each label it carries, each
 * with how many points came from testers and the public where served, which is what a floor counts
 * (TP-SMALL-CELLS). One query per label, so a label reaches SQL only as a bound value from the
 * names' own closed lists, never from a request. Counts and codes only.
 */
import { and, gte, inArray, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { telemetryPoints } from "../../schema/audit";
import type { AuditDatabase } from "../audit/ledger";
import { marketsWhere, protectedRow } from "./scope";
import type { MarketScope } from "./scope";
import { noLabel } from "./series";

const pointMarket = sql`${telemetryPoints.labels} ->> 'market'`;
const pointPopulation = sql`${telemetryPoints.labels} ->> 'population'`;

/** Points that say no group are the deployment's own, and are about nobody. */
function inGroups(populations: readonly string[]) {
  return sql`(${pointPopulation} IS NULL OR ${pointPopulation} IN (${sql.join(
    populations.map((population) => sql`${population}`),
    sql`, `
  )}))`;
}

export async function counterTotals<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: MarketScope & {
    readonly names: readonly string[];
    /** Each label to break down by, with the names that carry it. */
    readonly labels: ReadonlyMap<string, readonly string[]>;
    readonly since: Date;
    readonly until: Date;
    readonly populations: readonly string[];
  }
) {
  if (input.names.length === 0) return { totals: [], byLabel: [] };
  const where = (names: readonly string[]) =>
    and(
      inArray(telemetryPoints.name, [...names]),
      gte(telemetryPoints.at, input.since),
      lt(telemetryPoints.at, input.until),
      marketsWhere(pointMarket, input),
      inGroups(input.populations)
    );
  const figures = {
    points: sql<number>`count(*)::int`,
    protectedPoints: sql<number>`count(*) FILTER (WHERE ${protectedRow(pointMarket, pointPopulation, input.serving)})::int`,
    sum: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
  };
  const [totals, ...byLabel] = await Promise.all([
    database
      .select({ name: telemetryPoints.name, ...figures })
      .from(telemetryPoints)
      .where(where(input.names))
      .groupBy(telemetryPoints.name),
    ...[...input.labels.entries()]
      .filter(([, names]) => names.length > 0)
      .map(async ([label, names]) => {
        const rows = await database
          .select({
            name: telemetryPoints.name,
            code: sql<string>`coalesce(${telemetryPoints.labels} ->> ${label}, ${noLabel})`,
            ...figures,
          })
          .from(telemetryPoints)
          .where(where(names))
          // By position: the same expression with bound values is a different one to Postgres.
          .groupBy(sql`1`, sql`2`);
        return rows.map((row) => ({
          name: row.name,
          code: row.code,
          points: row.points,
          protectedPoints: row.protectedPoints,
          sum: row.sum,
          label,
        }));
      }),
  ]);
  return { totals, byLabel: byLabel.flat() };
}
