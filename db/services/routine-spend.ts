/**
 * What one routine run has spent so far (decision WT15): everything the cost ledger holds under its
 * trace, and a call nobody could price counted at the market's own figure for one, as a job's
 * spend is (`beginWorkerStep`). Read before each step, so a run is held to its money.
 */
import { and, eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { costLedger } from "../schema/audit";
import type { MessagingDatabase } from "./messaging";

export async function spentOnTrace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly traceId: string; readonly unknownCallMicros: number }
) {
  const [row] = await database
    .select({
      // node-postgres hands an int8 back as a string: read it as a number, or two costs join as
      // text and a run looks spent after one step (finding 139).
      known:
        sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::bigint`.mapWith(
          Number
        ),
      unknown:
        sql<number>`count(*) filter (where ${costLedger.unknownReason} is not null and ${costLedger.unknownReason} <> 'no_response')::int`.mapWith(
          Number
        ),
    })
    .from(costLedger)
    .where(and(eq(costLedger.traceId, input.traceId)));
  return (row?.known ?? 0) + (row?.unknown ?? 0) * input.unknownCallMicros;
}
