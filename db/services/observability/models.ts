/**
 * Language models, side by side (`GET /ops/api/v1/models`; observability plan 3.4). Counts,
 * tokens and money come from the cost ledger, which has every call whether or not it had a
 * trace, so this never shows fewer calls than `/cost` (OV29, F8). Speed, time to first token,
 * finish reasons and how many calls started cold come from `model.call` spans. Jev and OpenAI
 * Decisions sit side by side by their work code, family by family.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { costLedger } from "../../schema/audit";
import type { AuditDatabase } from "../audit/ledger";
import { costPopulationIn } from "./overview";
import { marketsWhere, protectedRow } from "./scope";
import type { MarketScope } from "./scope";
import { metricTotals, noLabel } from "./series";
import { spanBreakdown } from "./spans";

/**
 * Every billed try on the `llm` port, by what it was and what it served, with how many came from
 * testers and the public where served, which is the part a row's floor applies to (TP-SMALL-CELLS).
 */
async function modelSpend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: MarketScope & {
    readonly since: Date;
    readonly populations: readonly string[];
    readonly port?: string | undefined;
  }
) {
  const model = sql<string>`coalesce(${costLedger.model}, ${noLabel})`;
  const route = sql<string>`coalesce(${costLedger.route}, ${noLabel})`;
  const attempt = sql<string>`coalesce(${costLedger.attempt}, ${noLabel})`;
  const work = sql<string>`coalesce(${costLedger.work}, 'unattributed')`;
  const rows = await database
    .select({
      adapter: costLedger.adapter,
      model,
      route,
      attempt,
      work,
      calls: sql<number>`count(*)::int`,
      protectedCalls: sql<number>`count(*) FILTER (WHERE ${protectedRow(costLedger.market, costLedger.population, input.serving)})::int`,
      knownMicros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
      unknownCalls: sql<number>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL)::int`,
      inputTokens: sql<number>`coalesce(sum(${costLedger.inputTokens}), 0)::float8`,
      cachedTokens: sql<number>`coalesce(sum(${costLedger.cachedTokens}), 0)::float8`,
      cacheWriteTokens: sql<number>`coalesce(sum(${costLedger.cacheWriteTokens}), 0)::float8`,
      outputTokens: sql<number>`coalesce(sum(${costLedger.outputTokens}), 0)::float8`,
      reasoningTokens: sql<number>`coalesce(sum(${costLedger.reasoningTokens}), 0)::float8`,
    })
    .from(costLedger)
    .where(
      and(
        eq(costLedger.port, input.port ?? "llm"),
        gte(costLedger.at, input.since),
        marketsWhere(costLedger.market, input),
        costPopulationIn(input.populations)
      )
    )
    // By position: the same expression with bound values is a different one to Postgres.
    .groupBy(sql`1`, sql`2`, sql`3`, sql`4`, sql`5`)
    .orderBy(sql`count(*) DESC`);
  return rows.map((row) => ({
    adapter: row.adapter,
    model: row.model,
    route: row.route,
    attempt: row.attempt,
    work: row.work,
    calls: row.calls,
    protectedCalls: row.protectedCalls,
    knownMicros: row.knownMicros,
    unknownCalls: row.unknownCalls,
    inputTokens: row.inputTokens,
    cachedTokens: row.cachedTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    outputTokens: row.outputTokens,
    reasoningTokens: row.reasoningTokens,
  }));
}

/** The whole `/models` view: money by call, speed by model, finish reasons, and fallbacks. */
export async function modelsView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: MarketScope & {
    readonly since: Date;
    readonly populations: readonly string[];
  }
) {
  const [spend, speed, finish, fallbacks] = await Promise.all([
    modelSpend(database, input),
    spanBreakdown(database, {
      ...input,
      names: ["model.call"],
      by: ["adapter", "model"],
      limit: 200,
    }),
    spanBreakdown(database, {
      ...input,
      names: ["model.call"],
      by: ["adapter", "model", "finish_reason"],
      limit: 400,
    }),
    metricTotals(database, {
      ...input,
      name: "model.fallbacks",
      labels: ["adapter", "route"],
    }),
  ]);
  return { spend, speed, finish, fallbacks };
}
