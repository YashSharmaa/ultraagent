/**
 * Spoken replies (decisions VR1 to VR8): a person's own say on them, kept on the way of reaching
 * them it was said on, and the words a turn has already put in front of them, which is all a
 * voice note may say.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { VoiceReplySetting } from "@core/turn/voice-reply";
import {
  channelIdentities,
  conversationMessages,
  conversations,
} from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/** What they set, or `auto` where they never said. */
export async function voiceSettingOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string
): Promise<VoiceReplySetting> {
  const [row] = await database
    .select({ voiceReplies: channelIdentities.voiceReplies })
    .from(conversations)
    .innerJoin(
      channelIdentities,
      and(
        eq(channelIdentities.channel, conversations.channel),
        eq(channelIdentities.userId, conversations.userId)
      )
    )
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return row?.voiceReplies ?? "auto";
}

/** They said how they want it. `auto` takes their say back off. */
export async function recordVoiceSetting<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly setting: VoiceReplySetting;
  }
) {
  await database
    .update(channelIdentities)
    .set({
      voiceReplies: input.setting === "auto" ? null : input.setting,
    })
    .where(
      sql`(${channelIdentities.channel}, ${channelIdentities.userId}) IN (SELECT ${conversations.channel}, ${conversations.userId} FROM ${conversations} WHERE ${conversations.id} = ${input.conversationId})`
    );
}

/**
 * What this turn said to them in so many words and is on their screen, in the order it went.
 * Answers a rights tool gave from the record are left out: a receipt is read, not heard.
 */
export async function repliesOfTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const rows = await database
    .select({
      body: conversationMessages.body,
      idempotencyKey: conversationMessages.idempotencyKey,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.turnKey, turnKey),
        eq(conversationMessages.direction, "out"),
        eq(conversationMessages.status, "sent"),
        sql`starts_with(${conversationMessages.idempotencyKey}, ${`${turnKey}:reply:`})`
      )
    )
    .orderBy(asc(conversationMessages.id));
  return rows
    .filter((row) => row.idempotencyKey?.includes(":reply:rights-") !== true)
    .map((row) => row.body);
}

/** Whether anything this turn sent asks them something they answer by tapping or replying. */
export async function turnAskedSomething<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.turnKey, turnKey),
        sql`starts_with(${conversationMessages.idempotencyKey}, ${`${turnKey}:ask:`})`
      )
    )
    .limit(1);
  return row !== undefined;
}
