/**
 * Which markets a view reads, and whose rows in it the cell rule protects (TP-SMALL-CELLS;
 * decisions OV10, OV61). Every read service takes the same scope, so a cell-wide answer can leave
 * out a market too small to show on its own (or it would come back by subtracting the other
 * markets' answers from the cell's), and every split row can say how much of it came from testers
 * and the public in a market that serves them, which is the part a floor applies to.
 *
 * Each market and group reaches SQL as a bound value from the plane's own list, never as an
 * identifier, and never from a request.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

export interface MarketScope {
  /** One market, or the whole cell when it is left out. */
  readonly market: string | undefined;
  /** Markets a cell-wide read leaves out, each too small to be shown on its own. */
  readonly heldBack?: readonly string[] | undefined;
  /** Markets whose testers and public are protected (standing at `beta` or `live`). */
  readonly serving?: readonly string[] | undefined;
}

/** The groups a floor protects: nobody in the founders' own or the synthetic runs needs hiding. */
export const protectedGroups = ["tester", "public"] as const;

/**
 * A market column or label held to the scope: one market, or the cell less what it holds back. A
 * row with no market (the deployment's own) stays in a cell-wide read. One market that is itself
 * held back reads nothing.
 */
export function marketsWhere(
  market: SQL | AnyPgColumn,
  scope: MarketScope
): SQL | undefined {
  if (scope.market !== undefined) {
    // One market the view holds back reads nothing at all (decision DY5).
    return scope.heldBack?.includes(scope.market) === true
      ? sql`false`
      : sql`${market} = ${scope.market}`;
  }
  if (scope.heldBack === undefined || scope.heldBack.length === 0) {
    return undefined;
  }
  return sql`(${market} IS NULL OR ${market} NOT IN (${codes(scope.heldBack)}))`;
}

/** A list of codes as bound values, for an `IN`. */
function codes(values: readonly string[]) {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `
  );
}

/** Whether a row came from someone the floor protects: a tester or the public, where served. */
export function protectedRow(
  market: SQL | AnyPgColumn,
  population: SQL | AnyPgColumn,
  serving: readonly string[] | undefined
): SQL {
  if (serving === undefined || serving.length === 0) return sql`false`;
  return sql`(${population} IN (${codes(protectedGroups)}) AND ${market} IN (${codes(serving)}))`;
}
