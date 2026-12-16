/**
 * `pnpm ctl cases`: signs someone is using this for work on patients, each with its clock. A
 * case holds a closed code, a keyed hash and dates, so nothing here shows what anyone wrote, and
 * nothing here sends anything. What the clock means is a research reading for counsel.
 */
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import { closeComplianceCase, listComplianceCases } from "@db/services/cases";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";

const dayMs = 24 * 60 * 60 * 1000;
const notAdvice =
  "These are research readings for counsel, not legal advice. Nothing here says a law is satisfied.";

export interface CasesContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly database?: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly actor: string;
  readonly now: () => number;
  print(line: string): void;
}

function needsDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: CasesContext<TQuery, TSchema>) {
  if (!context.database) {
    throw new RefusedError(
      "No database is configured, so nothing can be read. Set DATABASE_URL."
    );
  }
  return context.database;
}

function clockWords(dueAt: Date, now: number) {
  const left = Math.ceil((dueAt.getTime() - now) / dayMs);
  return left < 0
    ? `${String(-left)} days past its clock`
    : `${String(left)} days left`;
}

export async function runCases<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: CasesContext<TQuery, TSchema>,
  action: string | undefined,
  options: {
    readonly id: string | undefined;
    readonly reason: string | undefined;
    readonly json: boolean;
  }
) {
  const database = needsDatabase(context);
  const now = context.now();
  if (action === "close") {
    if (!options.id) throw new UsageError("cases close needs a case id.");
    if (!options.reason?.trim()) {
      throw new UsageError("cases close needs --reason, in your own words.");
    }
    const closed = await refusedIfUnreachable(
      closeComplianceCase(database, {
        id: options.id,
        closedBy: context.actor,
        reason: options.reason.trim(),
      })
    );
    if (!closed) throw new RefusedError("No open case has that id.");
    context.print(`case ${options.id}: closed.`);
    return;
  }
  if (action !== undefined && action !== "list") {
    throw new UsageError("cases takes `list` or `close <id> --reason`.");
  }
  const rows = await refusedIfUnreachable(listComplianceCases(database));
  if (options.json) {
    context.print(JSON.stringify(rows, null, 2));
  } else {
    if (rows.length === 0) context.print("no cases on record.");
    for (const row of rows) {
      context.print(
        row.closedAt
          ? `${row.id}: ${row.signal}, market ${row.market}, closed ${row.closedAt.toISOString()}`
          : `${row.id}: ${row.signal}, market ${row.market}, on ${row.channel}, opened ${row.openedAt.toISOString()}, ${clockWords(row.dueAt, now)}`
      );
    }
    context.print(notAdvice);
  }
  const overdue = rows.filter(
    (row) => row.closedAt === null && row.dueAt.getTime() < now
  );
  if (overdue.length > 0) {
    throw new RefusedError(
      `${String(overdue.length)} case(s) past their clock.`
    );
  }
}
