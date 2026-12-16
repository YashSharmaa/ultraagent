/**
 * A sign someone is using this for work on patients opens a case with a clock, for an operator.
 * Takes its database handle, so `pnpm ctl` can read it with no application around it. Nothing
 * about what they said is here, and a second sign while one is open changes nothing.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { complianceCases } from "../schema/cases";
import { thirdPartyContacts } from "../schema/third-party";
import type { ControlPlaneDatabase } from "./control-plane";

/** True only for the sign that opened it, so only that one tells anyone. */
export async function openComplianceCase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: {
    readonly signal: "clinician" | "work_inbox" | "age_below_line";
    readonly subjectHash: string;
    readonly market: string;
    readonly channel: string;
    readonly dueAt: Date;
  }
) {
  const opened = await database
    .insert(complianceCases)
    .values(input)
    .onConflictDoNothing()
    .returning({ id: complianceCases.id });
  return opened[0]?.id;
}

export async function listComplianceCases<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: { readonly open?: boolean | undefined } = {}
) {
  return database
    .select()
    .from(complianceCases)
    .where(input.open ? isNull(complianceCases.closedAt) : undefined)
    .orderBy(asc(complianceCases.dueAt));
}

export async function closeComplianceCase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly closedBy: string;
    readonly reason: string;
  }
) {
  const closed = await database
    .update(complianceCases)
    .set({
      closedAt: sql`now()`,
      closedBy: input.closedBy,
      closedReason: input.reason,
    })
    .where(
      and(eq(complianceCases.id, input.id), isNull(complianceCases.closedAt))
    )
    .returning({ id: complianceCases.id });
  return closed.length > 0;
}

/** Which of these a person's agent has already written to. */
export async function listThirdPartyContacts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly recipientHashes: readonly string[];
  }
) {
  if (input.recipientHashes.length === 0) return [];
  const rows = await database
    .select({ recipientHash: thirdPartyContacts.recipientHash })
    .from(thirdPartyContacts)
    .where(
      and(
        eq(thirdPartyContacts.userId, input.userId),
        inArray(thirdPartyContacts.recipientHash, [...input.recipientHashes])
      )
    );
  return rows.map(({ recipientHash }) => recipientHash);
}

/** Only the first message says what this is, so this goes down once one has really gone. */
export async function claimThirdPartyContact<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly recipientHash: string }
) {
  const claimed = await database
    .insert(thirdPartyContacts)
    .values(input)
    .onConflictDoNothing()
    .returning({ recipientHash: thirdPartyContacts.recipientHash });
  return claimed.length > 0;
}
