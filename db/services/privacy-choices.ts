/**
 * What someone chose to keep less of (`privacy_choices`, decision RR14): today, the sound of their
 * voice notes, and for their export when their chats went incognito (RR13). A code and a time, never
 * a word. It takes its handle, as the other rights services do.
 */
import { eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { conversations } from "../schema/messaging";
import { incognitoWindows, privacyChoices } from "../schema/rights";
import type { AuditDatabase } from "./audit/ledger";

type VoiceAudioChoice = "keep" | "drop";

/** The choice of whoever owns this conversation, read the way a file being kept reads it. */
export async function voiceAudioChoiceInConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ voiceAudio: privacyChoices.voiceAudio })
    .from(conversations)
    .innerJoin(privacyChoices, eq(privacyChoices.userId, conversations.userId))
    .where(eq(conversations.id, conversationId));
  return row?.voiceAudio;
}

/** Their own choice, by who they are: what the Mini App's privacy screen shows (F41). */
export async function voiceAudioChoiceOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({ voiceAudio: privacyChoices.voiceAudio })
    .from(privacyChoices)
    .where(eq(privacyChoices.userId, userId));
  return row?.voiceAudio;
}

export async function chooseVoiceAudio<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly voiceAudio: VoiceAudioChoice }
) {
  await database
    .insert(privacyChoices)
    .values({ userId: input.userId, voiceAudio: input.voiceAudio })
    .onConflictDoUpdate({
      target: privacyChoices.userId,
      set: { voiceAudio: input.voiceAudio, updatedAt: sql`now()` },
    });
}

/**
 * What they chose to keep less of, for their export: the voice-note choice and when they made it,
 * and when each chat of theirs went incognito, while it is on or waiting to be said.
 */
export async function keepingLessForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const [choice] = await database
    .select({
      voiceAudio: privacyChoices.voiceAudio,
      updatedAt: privacyChoices.updatedAt,
    })
    .from(privacyChoices)
    .where(eq(privacyChoices.userId, userId));
  const incognito = await database
    .select({
      since: incognitoWindows.startedAt,
      endedByItself: incognitoWindows.endedAt,
    })
    .from(incognitoWindows)
    .where(eq(incognitoWindows.userId, userId));
  return {
    voiceNotes: choice?.voiceAudio ?? "not_chosen",
    voiceNotesChosenAt: choice?.updatedAt ?? null,
    incognito,
  };
}
