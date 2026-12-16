/**
 * The way in, in the database. Replicas race here on one person's messages, so each
 * step is one atomic statement that says where it expects to find them: if someone else
 * got there first it changes nothing, and only the winner goes on to say anything.
 */
import { and, eq, inArray, lt, notExists, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { OnboardingStage } from "@core/turn/onboarding";
import {
  channelBusinessConnections,
  channelDeclines,
  channelDoorEvents,
  channelOnboarding,
  conversationMessages,
  conversations,
} from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

export async function findOnboarding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  handleHash: string
) {
  const [row] = await database
    .select()
    .from(channelOnboarding)
    .where(
      and(
        eq(channelOnboarding.channel, channel),
        eq(channelOnboarding.handleHash, handleHash)
      )
    )
    .limit(1);
  return row;
}

export type OnboardingRow = NonNullable<
  Awaited<ReturnType<typeof findOnboarding>>
>;

/** Where a step leaves someone. `consent` only ever moves in the direction it says. */
interface OnboardingWrite {
  readonly stage: OnboardingStage;
  readonly prompts: number;
  readonly prompted: boolean;
  /** `forget` is someone turned away: what they agreed to has no reason to be kept. */
  readonly consent?: "give" | "revoke" | "forget" | undefined;
  /**
   * A digest of the line they were shown as they gave consent. `null` says no line was shown (a
   * "start" on a channel with no consent step, PT15); undefined leaves what the row had.
   */
  readonly consentWording?: string | null | undefined;
}

/** What is left undefined keeps the value it had. */
function writeValues(next: OnboardingWrite) {
  const giving = next.consent === "give";
  const forgetting = next.consent === "forget";
  const revoking = next.consent === "revoke" ? sql`now()` : undefined;
  const given = giving ? sql`now()` : undefined;
  return {
    stage: next.stage,
    prompts: next.prompts,
    promptedAt: next.prompted ? sql`now()` : undefined,
    consentedAt: forgetting ? null : given,
    consentWording: forgetting
      ? null
      : giving
        ? next.consentWording
        : undefined,
    revokedAt: giving || forgetting ? null : revoking,
    updatedAt: sql`now()`,
  };
}

/** False when someone else moved them first. Only the winner may speak. */
export async function moveOnboarding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly handleHash: string;
    readonly from: OnboardingRow | undefined;
    readonly to: OnboardingWrite;
  }
) {
  const { channel, handleHash, from, to } = input;
  if (!from) {
    const inserted = await database
      .insert(channelOnboarding)
      .values({ channel, handleHash, ...writeValues(to) })
      .onConflictDoNothing()
      .returning({ stage: channelOnboarding.stage });
    return inserted.length > 0;
  }
  const updated = await database
    .update(channelOnboarding)
    .set(writeValues(to))
    .where(
      and(
        eq(channelOnboarding.channel, channel),
        eq(channelOnboarding.handleHash, handleHash),
        eq(channelOnboarding.stage, from.stage),
        eq(channelOnboarding.prompts, from.prompts)
      )
    )
    .returning({ stage: channelOnboarding.stage });
  return updated.length > 0;
}

/** The prompt never reached them, so that step did not happen. */
export async function undoOnboardingMove<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly handleHash: string;
    readonly from: OnboardingRow | undefined;
  }
) {
  const { channel, handleHash, from } = input;
  const row = and(
    eq(channelOnboarding.channel, channel),
    eq(channelOnboarding.handleHash, handleHash)
  );
  if (!from) {
    await database.delete(channelOnboarding).where(row);
    return;
  }
  await database
    .update(channelOnboarding)
    .set({
      stage: from.stage,
      prompts: from.prompts,
      promptedAt: from.promptedAt,
      consentedAt: from.consentedAt,
      consentWording: from.consentWording,
      revokedAt: from.revokedAt,
    })
    .where(row);
}

/**
 * Whether this person has told us to stop, on any channel. A channel that asks for consent
 * first has a row for everyone it let in, and any other has one only for someone who
 * stopped, so what a turn has to ask is the same on both.
 */
export async function hasWithdrawn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  handleHash: string
) {
  const row = await findOnboarding(database, channel, handleHash);
  return row?.stage === "revoked" || (row?.revokedAt ?? null) !== null;
}

/** True for the first delivery of a webhook event. A retry of it gets false. */
export async function claimDoorEvent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  eventId: string
) {
  const claimed = await database
    .insert(channelDoorEvents)
    .values({ channel, eventId })
    .onConflictDoNothing()
    .returning({ eventId: channelDoorEvents.eventId });
  return claimed.length > 0;
}

/** The work behind this event did not get done, so a retry has to be able to do it. */
export async function releaseDoorEvent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  eventId: string
) {
  await database
    .delete(channelDoorEvents)
    .where(
      and(
        eq(channelDoorEvents.channel, channel),
        eq(channelDoorEvents.eventId, eventId)
      )
    );
}

/**
 * Forget what no retry can need and what never came to anything. Someone admitted or
 * who withdrew keeps their row, because that is the record of what they agreed to.
 */
export async function purgeOnboarding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly doorEventsBefore: Date;
    readonly abandonedBefore: Date;
    /** Someone turned away keeps this row only for as long as the decline's own record. */
    readonly declinedBefore: Date;
  }
) {
  const events = await database
    .delete(channelDoorEvents)
    .where(lt(channelDoorEvents.seenAt, input.doorEventsBefore))
    .returning({ eventId: channelDoorEvents.eventId });
  const abandoned = await database
    .delete(channelOnboarding)
    .where(
      and(
        inArray(channelOnboarding.stage, [
          "consent_asked",
          "contact_asked",
          "closed",
          "declined",
        ]),
        lt(channelOnboarding.updatedAt, input.abandonedBefore)
      )
    )
    .returning({ handleHash: channelOnboarding.handleHash });
  const declined = await database
    .delete(channelOnboarding)
    .where(
      and(
        eq(channelOnboarding.stage, "declined"),
        lt(channelOnboarding.updatedAt, input.declinedBefore),
        notExists(
          database
            .select({ handleHash: channelDeclines.handleHash })
            .from(channelDeclines)
            .where(
              and(
                eq(channelDeclines.channel, channelOnboarding.channel),
                eq(channelDeclines.handleHash, channelOnboarding.handleHash)
              )
            )
        )
      )
    )
    .returning({ handleHash: channelOnboarding.handleHash });
  return {
    doorEvents: events.length,
    abandoned: abandoned.length,
    declined: declined.length,
  };
}

export async function saveBusinessConnection<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly connectionId: string;
    readonly ownerHash: string;
    readonly enabled: boolean;
    readonly canReply: boolean;
  }
) {
  await database
    .insert(channelBusinessConnections)
    .values(input)
    .onConflictDoUpdate({
      target: [
        channelBusinessConnections.channel,
        channelBusinessConnections.connectionId,
      ],
      set: {
        ownerHash: input.ownerHash,
        enabled: input.enabled,
        canReply: input.canReply,
        updatedAt: sql`now()`,
      },
    });
}

/**
 * A line in the transcript that says this person stopped. A reply still being written
 * is judged against the newest message, so this is what keeps it from going out. It is
 * marked answered as it goes in, because nobody should try to answer it. A stop speaks for
 * the person who said it, so a thread that belongs to anyone else stays as it was.
 */
export async function markStoppedInTranscript<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly providerConversationId: string;
    readonly providerEventId: string;
    readonly userId: string;
  }
) {
  const [conversation] = await database
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.channel, input.channel),
        eq(conversations.providerConversationId, input.providerConversationId),
        eq(conversations.userId, input.userId)
      )
    )
    .limit(1);
  if (!conversation) return undefined;
  await database
    .insert(conversationMessages)
    .values({
      conversationId: conversation.id,
      channel: input.channel,
      direction: "in",
      status: "received",
      body: "[stopped]",
      providerEventId: input.providerEventId,
      claimKey: `stopped-${input.providerEventId}`,
      claimedAt: sql`now()`,
      dispatchedAt: sql`now()`,
    })
    .onConflictDoNothing();
  return conversation.id;
}
