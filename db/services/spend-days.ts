/**
 * What each active person spent on each of their active days in one market (B3's reading against a
 * ceiling, N11; decision SS5): a day's known cost plus its unpriced calls at the market's stand-in,
 * as the meter counts against a ceiling, by UTC day as the ceiling's window runs. Amounts only, in
 * the order of the person's keyed ref, which does not depend on what anyone spent; no ref leaves.
 */
import { and, asc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { noResponseReason } from "@core/ports/common";
import { costLedger } from "../schema/audit";
import type { AuditDatabase } from "./audit/ledger";

export async function personDaySpend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly since: Date;
    readonly until: Date;
    readonly populations?: readonly string[] | undefined;
    /** What an unpriced call counts against a ceiling at, from the market's spend. */
    readonly unknownCallMicros: number;
  }
): Promise<readonly (readonly number[])[]> {
  const day = sql<string>`to_char(${costLedger.at} at time zone 'UTC', 'YYYY-MM-DD')`;
  const rows = await database
    .select({
      subject: costLedger.subjectRef,
      day,
      known:
        sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::bigint`.mapWith(
          Number
        ),
      unknown:
        sql<number>`count(*) filter (where ${costLedger.costMicros} is null and ${costLedger.unknownReason} is distinct from ${noResponseReason})`.mapWith(
          Number
        ),
    })
    .from(costLedger)
    .where(
      and(
        eq(costLedger.market, input.market),
        gte(costLedger.at, input.since),
        lt(costLedger.at, input.until),
        isNotNull(costLedger.subjectRef),
        ...(input.populations === undefined
          ? []
          : [inArray(costLedger.population, [...input.populations])])
      )
    )
    .groupBy(costLedger.subjectRef, day)
    .orderBy(asc(costLedger.subjectRef), asc(day));
  const people = new Map<string, number[]>();
  for (const row of rows) {
    const subject = row.subject ?? "";
    const days = people.get(subject) ?? [];
    days.push(row.known + row.unknown * input.unknownCallMicros);
    people.set(subject, days);
  }
  return [...people.values()];
}
