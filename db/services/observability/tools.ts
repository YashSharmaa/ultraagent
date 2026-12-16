/**
 * Tool and function calls (`GET /ops/api/v1/tools`; observability plan 3.4): every model-facing
 * tool and every subagent, by name and effect class, with how many failed or were denied and how
 * long they took. Names are checked against `config/tools.ts` before anything is shown.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { AuditDatabase } from "../audit/ledger";
import type { MarketScope } from "./scope";
import { spanBreakdown } from "./spans";

export async function toolsView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: MarketScope & {
    readonly since: Date;
    readonly populations: readonly string[];
  }
) {
  return spanBreakdown(database, {
    ...input,
    names: ["tool.execute", "subagent.run"],
    by: ["tool_name", "effect_class"],
    limit: 300,
  });
}
