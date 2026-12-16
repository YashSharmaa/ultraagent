/**
 * Whose chain a trace read goes on (review finding D8). A trace is a random id, and the cost
 * ledger is the one place a trace meets a keyed subject hash: a timeline read writes
 * `operator.trace_read` on that person's own chain, as `core/rights/record-words.ts` already
 * words it ("An operator read a trace of yours."). It selects a ref column, so it runs only as
 * `ops_person_reader`. A trace nobody's call is on goes on the system's chain, as before.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { costLedger } from "../../schema/audit";
import type { AuditDatabase } from "../audit/ledger";

export async function traceOwner<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, traceId: string) {
  const [row] = await database
    .select({ subject: costLedger.subjectRef })
    .from(costLedger)
    .where(
      and(eq(costLedger.traceId, traceId), isNotNull(costLedger.subjectRef))
    )
    .limit(1);
  const subject = row?.subject ?? undefined;
  // Only what the ledger can put a chain under: a keyed hash, nothing else.
  return subject !== undefined && /^[a-f0-9]{16,64}$/u.test(subject)
    ? subject
    : undefined;
}
