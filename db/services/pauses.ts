/**
 * The account paused from a chat of theirs (F51, `account_pauses`): set from any of their own
 * chats, read for every channel of the person, and lifted only from the chat that set it, so
 * whoever holds the other phone cannot lift it. Codes and times, never a word. It takes its
 * handle, as the other rights services do.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { accountPauses } from "../schema/rights";
import type { AuditDatabase } from "./audit/ledger";

export async function pauseAccount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly channel: string;
    readonly subject: string;
  }
) {
  const rows = await database
    .insert(accountPauses)
    .values({
      userId: input.userId,
      pausedFromChannel: input.channel,
      pausedFromSubject: input.subject,
    })
    .onConflictDoNothing()
    .returning({ userId: accountPauses.userId });
  return rows.length > 0 ? ("paused" as const) : ("already" as const);
}

/** The pause over any of these accounts, if one is on. */
export async function pauseOver<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userIds: readonly string[]) {
  if (userIds.length === 0) return undefined;
  const [row] = await database
    .select()
    .from(accountPauses)
    .where(inArray(accountPauses.userId, [...userIds]))
    .limit(1);
  return row;
}

/** Lifted only by the keyed hash that set it: the chat that paused it. */
export async function resumeAccount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userIds: readonly string[]; readonly subject: string }
) {
  const over = await pauseOver(database, input.userIds);
  if (!over) return "not_paused" as const;
  if (over.pausedFromSubject !== input.subject) return "elsewhere" as const;
  await database
    .delete(accountPauses)
    .where(
      and(
        eq(accountPauses.userId, over.userId),
        eq(accountPauses.pausedFromSubject, input.subject)
      )
    );
  return "resumed" as const;
}
