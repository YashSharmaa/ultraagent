/**
 * The ledger at the model's door (registry batch 7b, design 3.6; decisions PRG246, PRG257, PRG261
 * and PRG266): the keyed digest of each paragraph the door hands a session, written as it is
 * handed, and read by the gate for each session's call. Digests alone, in their one keyed form:
 * words handed here in a digest's place are refused before anything is written, and the table's own
 * check refuses them too. One row per conversation and digest, its `seen_at` kept current by the
 * door's writes and the gate's reads, so a session that still carries a turn keeps its digest; with
 * the conversation, so its deletion takes them, and by a stretch's forget, which takes each one
 * handed in that stretch; kept 40 days past its last use (`sessionLedger.keptDays`).
 */
import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { sessionWordsDigestForm } from "@core/ports/session-words";
import { conversations } from "../schema/messaging";
import { sessionWords } from "../schema/registry";
import type { MessagingDatabase } from "./messaging";

/** A digest's form, or a refusal naming nothing of what was handed. */
function checkedDigests(digests: readonly string[]) {
  if (digests.some((digest) => !sessionWordsDigestForm.test(digest))) {
    throw new Error(
      "The session ledger takes digests alone, and was handed something else."
    );
  }
  return digests;
}

/** Rows of one conversation's sessions, or of a session of none. */
const ofConversation = (conversationId: string | null) =>
  conversationId === null
    ? isNull(sessionWords.conversationId)
    : eq(sessionWords.conversationId, conversationId);

/**
 * The door's record: each digest it is handing a session, with the session's conversation. A
 * digest it handed that conversation before is the same row, its `seen_at` made now (the fix
 * round's cold check: a recalled memory's paragraphs were written again on every turn).
 */
export async function recordSessionDigests<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string | null;
    readonly digests: readonly string[];
  }
) {
  const digests = checkedDigests(input.digests);
  if (digests.length === 0) return;
  await database
    .insert(sessionWords)
    .values(
      [...new Set(digests)].map((digest) => ({
        conversationId: input.conversationId,
        digest,
      }))
    )
    .onConflictDoUpdate({
      target: [sessionWords.conversationId, sessionWords.digest],
      set: { seenAt: sql`now()` },
    });
}

/**
 * Which of these digests the ledger holds for one conversation: what the door handed that
 * conversation's sessions, or, for `null`, a session of none (an evaluation's routine). A text the
 * door handed another conversation's session is not this one's (the cold check on batch 7b,
 * PRG261), so no conversation's record vouches for another's. Each found is marked seen now, in the
 * same statement, so a turn the session still carries keeps its digest past the ledger's days
 * (PRG266); a digest not found is written nowhere.
 */
export async function knownSessionDigests<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string | null;
    readonly digests: readonly string[];
  }
): Promise<ReadonlySet<string>> {
  const asked = [...new Set(checkedDigests(input.digests))];
  if (asked.length === 0) return new Set();
  const rows = await database
    .update(sessionWords)
    .set({ seenAt: sql`now()` })
    .where(
      and(
        inArray(sessionWords.digest, asked),
        ofConversation(input.conversationId)
      )
    )
    .returning({ digest: sessionWords.digest });
  return new Set(rows.map((row) => row.digest));
}

/**
 * A stretch's forget (decision B4; the fix round's cold check, PRG266): every digest the door
 * handed, or the gate found, from `from` on, in that one conversation, or in every conversation of
 * theirs. How many went.
 */
export async function forgetSessionWordsSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly from: Date;
    readonly conversationId?: string | undefined;
  }
) {
  const theirs = database
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.userId, input.userId));
  const gone = await database
    .delete(sessionWords)
    .where(
      and(
        gte(sessionWords.seenAt, input.from),
        input.conversationId === undefined
          ? inArray(sessionWords.conversationId, theirs)
          : and(
              eq(sessionWords.conversationId, input.conversationId),
              inArray(sessionWords.conversationId, theirs)
            )
      )
    )
    .returning({ id: sessionWords.id });
  return gone.length;
}

/** The retention job's pass: every digest last seen before `before` goes. How many went. */
export async function purgeSessionWords<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, before: Date) {
  const gone = await database
    .delete(sessionWords)
    .where(lt(sessionWords.seenAt, before))
    .returning({ id: sessionWords.id });
  return gone.length;
}
