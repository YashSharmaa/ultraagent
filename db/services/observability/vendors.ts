/**
 * Each vendor's service (`GET /ops/api/v1/vendors`; observability plan 3.4): calls and money from
 * the cost ledger, latency from the spans of calls that reach a vendor, errors from the wire
 * watch's `vendor.errors`, and every 4xx from `vendor.refusals`, as a status code and never a
 * body (OV12).
 */
import { and, gte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { costLedger } from "../../schema/audit";
import type { AuditDatabase } from "../audit/ledger";
import { costPopulationIn } from "./overview";
import { marketsWhere, protectedRow } from "./scope";
import type { MarketScope } from "./scope";
import { metricTotals } from "./series";
import { spanBreakdown } from "./spans";

/** Spans of a call that leaves for a vendor. */
const vendorCallSpans = [
  "model.call",
  "search.query",
  "page.read",
  "connector.call",
  "voice.transcribe",
  "voice.speak",
  "image.generate",
  "document.render",
  "browser.session",
  "delivery.say",
] as const;

export async function vendorsView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: MarketScope & {
    readonly since: Date;
    readonly populations: readonly string[];
  }
) {
  const [money, latency, errors, refusals] = await Promise.all([
    database
      .select({
        adapter: costLedger.adapter,
        port: costLedger.port,
        calls: sql<number>`count(*)::int`,
        protectedCalls: sql<number>`count(*) FILTER (WHERE ${protectedRow(costLedger.market, costLedger.population, input.serving)})::int`,
        knownMicros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
        unknownCalls: sql<number>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL)::int`,
      })
      .from(costLedger)
      .where(
        and(
          gte(costLedger.at, input.since),
          marketsWhere(costLedger.market, input),
          costPopulationIn(input.populations)
        )
      )
      .groupBy(costLedger.adapter, costLedger.port),
    spanBreakdown(database, {
      ...input,
      names: vendorCallSpans,
      by: ["adapter"],
      limit: 200,
    }),
    metricTotals(database, {
      ...input,
      name: "vendor.errors",
      labels: ["adapter", "error_tag"],
    }),
    metricTotals(database, {
      ...input,
      name: "vendor.refusals",
      labels: ["adapter", "error_tag"],
    }),
  ]);
  return {
    money,
    latency,
    errors,
    refusals,
  };
}
