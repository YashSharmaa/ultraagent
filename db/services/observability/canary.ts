/**
 * The operator API's one write that is not the ledger: how many values it held back for not being
 * on their own closed list (decision OV19). A count, a fixed name and one fixed label, so nothing
 * an answer held can reach it. AL8 pages on any of it.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { AuditDatabase } from "../audit/ledger";
import { writeMetricPoints } from "../telemetry";

export async function countApiCanary<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly count: number; readonly at: number }
) {
  if (input.count <= 0) return;
  await writeMetricPoints(database, [
    {
      name: "telemetry.content_canary",
      value: input.count,
      labels: { type: "api" },
      at: input.at,
    },
  ]);
}
