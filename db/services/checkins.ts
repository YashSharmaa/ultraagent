/**
 * What check-ins read from the record (decisions EQ7, EQ80 to EQ89): where a person's word stands
 * across every hash of theirs, whether a follow-up went in a conversation lately, and the words of
 * the speak-up question as it reached them. Every function takes its database handle.
 */
import { and, desc, eq, gte, inArray, like } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { conversationMessages } from "../schema/messaging";
import { consentRecords } from "../schema/rights";
import { momentKeyPrefix } from "./proactive";
import type { MessagingDatabase } from "./messaging";

/**
 * Every consent and withdrawal on record for these hashes, for `consentStanding`, which takes the
 * newest of each scope. A person with several ways in has one say across all of them (V10).
 */
export async function consentEntriesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, subjects: readonly string[]) {
  if (subjects.length === 0) return [];
  return database
    .select({
      subjectHash: consentRecords.subjectHash,
      scope: consentRecords.scope,
      action: consentRecords.action,
      at: consentRecords.at,
    })
    .from(consentRecords)
    .where(inArray(consentRecords.subjectHash, [...subjects]));
}

/**
 * When the newest follow-up they could have seen went in this conversation, at or after `since`.
 * Epoch ms, or undefined when none did.
 */
export async function followUpSentSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly since: number }
) {
  const [row] = await database
    .select({ at: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        // A follow-up after a moment, asked for or not, under builder C's key (EQ40).
        like(conversationMessages.idempotencyKey, `${momentKeyPrefix}%`),
        inArray(conversationMessages.status, ["sending", "sent"]),
        gte(conversationMessages.createdAt, new Date(input.since))
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row?.at.getTime();
}

/** What we sent under this key in this conversation, as it went: a question's words, read back. */
export async function sentWordsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly key: string }
) {
  const [row] = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        eq(conversationMessages.idempotencyKey, input.key)
      )
    )
    .limit(1);
  return row?.body;
}
