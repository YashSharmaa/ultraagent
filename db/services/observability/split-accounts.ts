/**
 * The accounts behind each split of spans the operator API shows (F29, decision CCO5), read back
 * by the views as a floor from the counts the rollup keeps an hour at a time
 * (`db/services/split-accounts.ts`): a count, and never whose.
 */
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { splitIdOf, wholeHoursOf } from "@core/telemetry/split-accounts";
import { spanSplitAccountsHour } from "../../schema/split-accounts";
import type { AuditDatabase } from "../audit/ledger";
import { noLabel } from "./series";

/**
 * At least how many accounts were behind each row of one split in the window, in the markets read:
 * the most any one hour the window holds whole counted, in any one market, which is never more
 * than the distinct accounts behind the row. Keyed by `name\nkey`, as the breakdown keys its rows.
 * A row nothing counted is absent, and so is every row of a window that holds no whole hour.
 */
export async function splitAccountsAtLeast<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly by: readonly string[];
    readonly names: readonly string[];
    readonly since: Date;
    readonly until: Date;
    /** The markets the view reads. */
    readonly markets: readonly string[];
  }
): Promise<ReadonlyMap<string, number>> {
  const hours = wholeHoursOf(input.since.getTime(), input.until.getTime());
  if (hours === undefined || input.markets.length === 0) return new Map();
  const rows = await database
    .select({
      name: spanSplitAccountsHour.name,
      key: spanSplitAccountsHour.key,
      accounts: sql<number>`max(${spanSplitAccountsHour.accounts})::int`,
    })
    .from(spanSplitAccountsHour)
    .where(
      and(
        eq(spanSplitAccountsHour.split, splitIdOf(input.by)),
        inArray(spanSplitAccountsHour.name, [...input.names]),
        gte(spanSplitAccountsHour.bucket, new Date(hours.from)),
        lt(spanSplitAccountsHour.bucket, new Date(hours.to)),
        inArray(spanSplitAccountsHour.market, [...input.markets])
      )
    )
    .groupBy(spanSplitAccountsHour.name, spanSplitAccountsHour.key);
  return new Map(
    rows.map((row) => [`${row.name}\n${row.key || noLabel}`, row.accounts])
  );
}
