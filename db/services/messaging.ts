/**
 * The canonical conversation. Every function takes its database handle, like the
 * control plane services, and every write that replicas can race on is one atomic
 * statement, so nothing here depends on which process a webhook landed on.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  max,
  ne,
  notExists,
  notInArray,
  notLike,
  or,
  sql,
} from "drizzle-orm";
import type { ExtractTablesWithRelations, SQL } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { InboundAttachment } from "@core/ports/channel";
import { relayRowPrefix } from "@core/circles/relay";
import { framedPersonLine, framedRelayedLine } from "@core/turn/context";
import type { ToolCallFault, TurnToolCounts } from "@core/telemetry/turn-tools";
import { asksSomething } from "@core/turn/asks";
import type { OpenOffer } from "@core/turn/offer";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { user } from "../schema/auth";
import {
  channelDeclines,
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
  turnToolCounts,
} from "../schema/messaging";
import type { DeferredSend, SendAttempt } from "../schema/messaging";
import { channelProfiles } from "../schema/portal";
import { backgroundTasks } from "../schema/tasks";
import {
  userProfiles,
  workspaceMemberships,
  workspaces,
} from "../schema/workspaces";
import { openedOrNot } from "../sealing/columns";

export const disclosureKey = "disclosure";
/**
 * The claim on a message deleted as it came in. Nobody is answering it, and it is not
 * something newer for a reply on its way to give way to.
 */
const deletedPrefix = "deleted-";
/**
 * The claim on a message that needed no words back. Nobody is answering it either, so a reply
 * on its way does not give way to it, and no turn is coming to answer everything together.
 */
export const quietPrefix = "quiet-";
/** What a turn that ran no model ended as. It never reached a session. */
const quietOutcome = "quiet";

export type MessagingDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

// Identity --------------------------------------------------------------------

export async function findChannelIdentity<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  externalId: string
) {
  const [row] = await database
    .select()
    .from(channelIdentities)
    .where(
      and(
        eq(channelIdentities.channel, channel),
        eq(channelIdentities.externalId, externalId)
      )
    )
    .limit(1);
  return row;
}

export interface NewIdentity {
  readonly channel: string;
  readonly externalId: string;
  readonly market: string;
  readonly country?: string | undefined;
  readonly verifiedPhone?: string | undefined;
  readonly timezone?: string | undefined;
  /** Whether that zone is only what their number suggests, or what they or a channel said. */
  readonly timezoneSource?: "assumed" | "stated" | undefined;
  /** How the sender was established, such as `channel_sender`. */
  readonly method: string;
  /** A stand-in address: the auth table requires a unique email. Never contacted. */
  readonly syntheticEmail: string;
}

/**
 * Find or create the person behind a channel identity. Replicas race here on a first
 * message, so a per-identity lock makes the check and the insert one step.
 *
 * A new way of reaching someone gets its own account, even when its number has one. A
 * number gets recycled, so matching on it would hand someone the last holder's memory and
 * history on first contact. Joining two takes the owner confirming it, and nothing does
 * that yet.
 */
export async function provisionChannelIdentity<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, input: NewIdentity) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.channel}:${input.externalId}`}, 0))`
    );
    const existing = await findChannelIdentity(
      transaction,
      input.channel,
      input.externalId
    );
    if (existing) return { identity: existing, created: false };

    // The account table holds a number once. Whoever has it keeps it, and this person's
    // own is on their identity below.
    const [numberTaken] = input.verifiedPhone
      ? await transaction
          .select({ id: user.id })
          .from(user)
          .where(eq(user.phoneNumber, input.verifiedPhone))
          .limit(1)
      : [];
    const accountPhone = numberTaken ? undefined : input.verifiedPhone;
    const userId = randomUUID();
    await transaction.insert(user).values({
      id: userId,
      name: "Messaging user",
      email: input.syntheticEmail,
      phoneNumber: accountPhone,
      phoneNumberVerified: accountPhone ? true : undefined,
    });

    const scope = accessScopeForUser(`better-auth:${userId}`);
    await transaction
      .insert(workspaces)
      .values({ id: scope.workspaceId })
      .onConflictDoNothing({ target: workspaces.id });
    await transaction
      .insert(workspaceMemberships)
      .values({
        role: "owner",
        userId: scope.userId,
        workspaceId: scope.workspaceId,
      })
      .onConflictDoNothing({
        target: [workspaceMemberships.workspaceId, workspaceMemberships.userId],
      });

    const [identity] = await transaction
      .insert(channelIdentities)
      .values({
        channel: input.channel,
        externalId: input.externalId,
        userId,
        market: input.market,
        country: input.country,
        phoneE164: input.verifiedPhone,
        phoneVerifiedAt: input.verifiedPhone ? new Date() : undefined,
        method: input.method,
        timezone: input.timezone,
        timezoneSource: input.timezone ? input.timezoneSource : undefined,
      })
      .returning();
    if (!identity) throw new Error("The identity was not created.");
    return { identity, created: true };
  });
}

/**
 * A provider gave this person a new key, as WhatsApp does with a new number. Their
 * thread, session and market stay as they are, and only what we call them moves. A number
 * we held for them went with the old key, so it goes unless a new one came with this.
 *
 * Webhooks can arrive out of order, so a message on the new key may already have made a
 * second identity. Nothing merges them here: that would have to choose whose words to
 * keep, and this says so instead of guessing.
 */
export async function rekeyChannelIdentity<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly previousExternalId: string;
    readonly externalId: string;
    readonly verifiedPhone?: string | undefined;
  }
) {
  const { channel, previousExternalId, externalId } = input;
  if (previousExternalId === externalId) return "unchanged" as const;
  return database.transaction(async (transaction) => {
    const keys = [previousExternalId, externalId].toSorted();
    for (const key of keys) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Taken in one order, so two rekeys cannot deadlock.
      await transaction.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${channel}:${key}`}, 0))`
      );
    }
    // Nothing under the old key: a repeat of this move, or someone we never knew.
    if (
      !(await findChannelIdentity(transaction, channel, previousExternalId))
    ) {
      return "unknown_key" as const;
    }
    if (await findChannelIdentity(transaction, channel, externalId)) {
      return "new_key_taken" as const;
    }
    await transaction
      .update(channelIdentities)
      .set({
        externalId,
        phoneE164: input.verifiedPhone ?? null,
        phoneVerifiedAt: input.verifiedPhone ? new Date() : null,
        // What the old number suggested goes with it. What they said stays.
        timezone: sql`CASE WHEN ${channelIdentities.timezoneSource} = 'assumed' THEN NULL ELSE ${channelIdentities.timezone} END`,
        timezoneSource: sql`CASE WHEN ${channelIdentities.timezoneSource} = 'assumed' THEN NULL ELSE ${channelIdentities.timezoneSource} END`,
      })
      .where(
        and(
          eq(channelIdentities.channel, channel),
          eq(channelIdentities.externalId, previousExternalId)
        )
      );
    await transaction
      .update(conversations)
      .set({ providerConversationId: externalId })
      .where(
        and(
          eq(conversations.channel, channel),
          eq(conversations.providerConversationId, previousExternalId)
        )
      );
    return "moved" as const;
  });
}

/** A disclosure send that has claimed the job. Past this the process that had it died. */
const disclosureLeaseMs = 30_000;

/**
 * Claim the job of telling this person they are talking to an AI. It is the first
 * bubble they ever get, so the claim is not the fact: `markDisclosed` records that only
 * once the send has worked, and a failed or abandoned send can be claimed again.
 * Undefined means someone else holds it, or it has already gone out.
 */
export async function claimDisclosureSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly channel: string;
    readonly body: string;
  }
) {
  const leaseCutoff = new Date(Date.now() - disclosureLeaseMs);
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId: input.conversationId,
      channel: input.channel,
      direction: "out",
      body: input.body,
      idempotencyKey: disclosureKey,
      status: "sending",
    })
    .onConflictDoUpdate({
      target: [
        conversationMessages.conversationId,
        conversationMessages.idempotencyKey,
      ],
      targetWhere: sql`${conversationMessages.idempotencyKey} IS NOT NULL`,
      set: { status: "sending", createdAt: sql`now()` },
      setWhere: or(
        eq(conversationMessages.status, "failed"),
        and(
          eq(conversationMessages.status, "sending"),
          lt(conversationMessages.createdAt, leaseCutoff)
        )
      ),
    })
    .returning({ id: conversationMessages.id });
  return row?.id;
}

/** Where the disclosure stands for this conversation. Any replica can ask. */
export async function disclosureSendState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ status: conversationMessages.status })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.idempotencyKey, disclosureKey)
      )
    )
    .limit(1);
  return row?.status;
}

/** It reached them. Only now is it a fact about this person. */
export async function markDisclosed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  externalId: string
) {
  await database
    .update(channelIdentities)
    .set({ disclosedAt: sql`now()` })
    .where(
      and(
        eq(channelIdentities.channel, channel),
        eq(channelIdentities.externalId, externalId),
        isNull(channelIdentities.disclosedAt)
      )
    );
}

/**
 * A provider took the first bubble and then said it never landed, so they were not told. The
 * row keeps its record under another key, so the next try is a new row, and a new key at a
 * provider that remembers them. Nothing says they were told any more, so whatever reaches
 * them next says so one way or another.
 */
export async function forgetDisclosure<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: bigint;
    readonly conversationId: string;
    readonly channel: string;
    readonly userId: string;
  }
) {
  await database.transaction(async (transaction) => {
    await transaction
      .update(conversationMessages)
      .set({
        idempotencyKey: `${disclosureKey}:undelivered:${input.id.toString()}`,
      })
      .where(eq(conversationMessages.id, input.id));
    await transaction
      .update(channelIdentities)
      .set({ disclosedAt: null })
      .where(
        and(
          eq(channelIdentities.channel, input.channel),
          eq(channelIdentities.userId, input.userId)
        )
      );
    await transaction
      .update(conversations)
      .set({ lastNoticeAt: null })
      .where(eq(conversations.id, input.conversationId));
  });
}

/** Record a decline. False when this handle was already told inside the window. */
export async function claimDecline<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly handleHash: string;
    readonly country?: string | undefined;
    readonly windowMs: number;
  }
) {
  const cutoff = new Date(Date.now() - input.windowMs);
  const claimed = await database
    .insert(channelDeclines)
    .values({
      channel: input.channel,
      handleHash: input.handleHash,
      country: input.country,
    })
    .onConflictDoUpdate({
      target: [channelDeclines.channel, channelDeclines.handleHash],
      set: { declinedAt: sql`now()` },
      setWhere: lt(channelDeclines.declinedAt, cutoff),
    })
    .returning({ handleHash: channelDeclines.handleHash });
  return claimed.length > 0;
}

/** The send failed, so they were not told. The next message gets to try again. */
export async function releaseDecline<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  handleHash: string
) {
  await database
    .delete(channelDeclines)
    .where(
      and(
        eq(channelDeclines.channel, channel),
        eq(channelDeclines.handleHash, handleHash)
      )
    );
}

/**
 * Forget declines past their time. A held country keeps a hash for 30 days and any other
 * for 12 months, by the contract's section 13, and the caller knows which is which.
 */
export async function purgeExpiredDeclines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly heldCountries: readonly string[];
    readonly heldWindowMs: number;
    readonly defaultWindowMs: number;
    readonly now: number;
  }
) {
  const heldCutoff = new Date(input.now - input.heldWindowMs);
  const defaultCutoff = new Date(input.now - input.defaultWindowMs);
  const removed = await database
    .delete(channelDeclines)
    .where(
      or(
        input.heldCountries.length > 0
          ? and(
              inArray(channelDeclines.country, [...input.heldCountries]),
              lt(channelDeclines.declinedAt, heldCutoff)
            )
          : undefined,
        lt(channelDeclines.declinedAt, defaultCutoff)
      )
    )
    .returning({ handleHash: channelDeclines.handleHash });
  return removed.length;
}

// Conversations ---------------------------------------------------------------

/** Someone wrote in a thread that belongs to someone else. Nothing of theirs goes in it. */
export class ConversationOwnerError extends Error {
  readonly code = "conversation.owner_mismatch";

  constructor() {
    super("This conversation belongs to someone else.");
    this.name = "ConversationOwnerError";
  }
}

/** Who a thread belongs to, if it belongs to anyone yet. */
export async function conversationOwner<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  providerConversationId: string
) {
  const [row] = await database
    .select({ userId: conversations.userId })
    .from(conversations)
    .where(
      and(
        eq(conversations.channel, channel),
        eq(conversations.providerConversationId, providerConversationId)
      )
    )
    .limit(1);
  return row?.userId;
}

/** This thread's id here, when we have ever talked in it. */
export async function findConversationId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  providerConversationId: string
) {
  const [row] = await database
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.channel, channel),
        eq(conversations.providerConversationId, providerConversationId)
      )
    )
    .limit(1);
  return row?.id;
}

export async function ensureConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly providerConversationId: string;
    readonly deliveryHint?: string | undefined;
    readonly userId: string;
    readonly market: string;
  }
) {
  const [row] = await database
    .insert(conversations)
    .values(input)
    .onConflictDoUpdate({
      target: [conversations.channel, conversations.providerConversationId],
      // Kept current, so a sweep can reach the thread with no webhook in hand.
      set: { deliveryHint: input.deliveryHint ?? null },
      // A person's session and memory hang off this row, so it answers to one person.
      setWhere: eq(conversations.userId, input.userId),
    })
    .returning({ id: conversations.id });
  if (!row) throw new ConversationOwnerError();
  return row.id;
}

/** Store one inbound message. A retried webhook gets back the row it already made. */
export async function storeInboundMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly channel: string;
    readonly providerEventId: string;
    readonly providerMessageId: string;
    readonly body: string;
    readonly attachments?: readonly InboundAttachment[] | undefined;
    /** Nothing is owed on this one, so it goes in already answered, as a line of record. */
    readonly deletedAs?: string | undefined;
    /** The trace this message started. A retry keeps the first delivery's. */
    readonly traceId?: string | undefined;
    /** When they sent it, by the channel's own clock (decision NL4). */
    readonly occurredAt?: Date | undefined;
  }
) {
  const { deletedAs, ...values } = input;
  const [inserted] = await database
    .insert(conversationMessages)
    .values({
      ...values,
      direction: "in",
      status: "received",
      claimKey: deletedAs ? `${deletedPrefix}${deletedAs}` : undefined,
      claimedAt: deletedAs ? sql`now()` : undefined,
      dispatchedAt: deletedAs ? sql`now()` : undefined,
    })
    .onConflictDoNothing({
      target: [
        conversationMessages.channel,
        conversationMessages.providerEventId,
      ],
      where: sql`${conversationMessages.providerEventId} IS NOT NULL`,
    })
    .returning({ id: conversationMessages.id });
  if (inserted) return { id: inserted.id, duplicate: false };
  const [existing] = await database
    .select({
      id: conversationMessages.id,
      claimKey: conversationMessages.claimKey,
      claimedAt: conversationMessages.claimedAt,
      dispatchedAt: conversationMessages.dispatchedAt,
      createdAt: conversationMessages.createdAt,
      traceId: conversationMessages.traceId,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.channel, input.channel),
        eq(conversationMessages.providerEventId, input.providerEventId)
      )
    )
    .limit(1);
  if (!existing) throw new Error("The inbound message could not be found.");
  return { ...existing, duplicate: true };
}

/** How long a first delivery gets to do its work before a retry may take over. */
const handlerLeaseMs = 20_000;

/**
 * Has someone else got this message covered? Only a duplicate can ask. It has been
 * answered or claimed by a live process, or the first delivery is still on it. A retry
 * proceeds only where the process holding it must have died, which is the recovery path.
 */
export function duplicateIsCovered(
  stored: Awaited<ReturnType<typeof storeInboundMessage>>,
  now: number
) {
  if (!("claimKey" in stored)) return false;
  if (stored.dispatchedAt) return true;
  if (stored.claimKey) {
    return (
      stored.claimedAt !== null &&
      now - stored.claimedAt.getTime() < claimLeaseMs
    );
  }
  return now - stored.createdAt.getTime() < handlerLeaseMs;
}

/** How long the oldest message nobody has claimed has been waiting, in ms. */
export async function oldestUnclaimedAgeMs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      age: sql<
        string | null
      >`extract(epoch from now() - min(${conversationMessages.createdAt})) * 1000`,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "in"),
        isNull(conversationMessages.claimKey)
      )
    );
  // created_at rounds to the millisecond and can round up past now().
  return row?.age ? Math.max(0, Number(row.age)) : 0;
}

/**
 * A claim nobody dispatched in this long belonged to a process that died. Longer than the steps
 * before a dispatch can run (fetching files, reading a video's stills), or a live turn's burst is
 * taken by another and answered twice (A2B5).
 */
const claimLeaseMs = 3 * 60_000;

/**
 * Take every unanswered message up to and including `throughId`, but only if nothing
 * newer is waiting: the handler for the newest message is the one that answers the
 * burst. One statement, so two replicas or a retried webhook cannot both win.
 */
export async function claimBurst<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly throughId: bigint;
    readonly claimKey: string;
  }
) {
  const newer = database
    .select({ id: sql`1` })
    .from(sql`conversation_messages newer`)
    .where(
      sql`newer.conversation_id = ${input.conversationId} AND newer.direction = 'in' AND newer.id > ${input.throughId} AND newer.claim_key IS NULL`
    );
  const leaseCutoff = new Date(Date.now() - claimLeaseMs);
  return database
    .update(conversationMessages)
    .set({ claimKey: input.claimKey, claimedAt: sql`now()` })
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        sql`${conversationMessages.id} <= ${input.throughId}`,
        or(
          isNull(conversationMessages.claimKey),
          and(
            isNull(conversationMessages.dispatchedAt),
            lt(conversationMessages.claimedAt, leaseCutoff)
          )
        ),
        sql`NOT EXISTS (${newer})`
      )
    )
    .returning({
      id: conversationMessages.id,
      body: conversationMessages.body,
      providerMessageId: conversationMessages.providerMessageId,
      attachments: conversationMessages.attachments,
      createdAt: conversationMessages.createdAt,
      occurredAt: conversationMessages.occurredAt,
      traceId: conversationMessages.traceId,
    });
}

/**
 * A turn the deployment went down in the middle of, and the framework's own recovery never
 * finished: its messages are taken under a new key, to be answered again from the start, never
 * apologised for (decision NL5). Only those no turn has dispatched again since.
 */
export async function reclaimTurnMessages<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly claimKey: string;
  }
) {
  return database
    .update(conversationMessages)
    .set({
      claimKey: input.claimKey,
      claimedAt: sql`now()`,
      dispatchedAt: null,
    })
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        eq(conversationMessages.claimKey, input.turnKey)
      )
    )
    .returning({
      id: conversationMessages.id,
      body: conversationMessages.body,
      providerMessageId: conversationMessages.providerMessageId,
      attachments: conversationMessages.attachments,
      createdAt: conversationMessages.createdAt,
      occurredAt: conversationMessages.occurredAt,
      traceId: conversationMessages.traceId,
    });
}

/** When they sent this message, by their channel's clock, if the channel said (NL4). */
export async function sentAtOfMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly id: bigint }
) {
  const [row] = await database
    .select({ occurredAt: conversationMessages.occurredAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.id, input.id),
        eq(conversationMessages.direction, "in")
      )
    )
    .limit(1);
  return row?.occurredAt ?? undefined;
}

/** Nobody can answer these yet, so whoever can next may have them. */
export async function releaseBurst<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, claimKey: string) {
  await database
    .update(conversationMessages)
    .set({ claimKey: null, claimedAt: null })
    .where(
      and(
        eq(conversationMessages.claimKey, claimKey),
        isNull(conversationMessages.dispatchedAt)
      )
    );
}

/** How far back the pieces of one thought can be, when a card is split across them. */
const piecesWithinMs = 30_000;
const piecesAtMost = 8;

/** The last few things someone said, for reading a number split across them. */
export async function recentInboundPieces<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly now: number;
  }
) {
  const rows = await database
    .select({
      id: conversationMessages.id,
      body: conversationMessages.body,
      claimKey: conversationMessages.claimKey,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        gt(
          conversationMessages.createdAt,
          new Date(input.now - piecesWithinMs)
        ),
        or(
          isNull(conversationMessages.claimKey),
          notLike(conversationMessages.claimKey, `${deletedPrefix}%`)
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(piecesAtMost);
  return rows.toReversed();
}

/**
 * Some messages turned out to hold a card between them. "I deleted that" has to be true, so
 * each keeps only a fixed line, and each is answered as it goes, with nothing left to claim.
 */
export async function deleteInboundPieces<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly ids: readonly bigint[];
    readonly body: string;
    readonly deletedAs: string;
  }
) {
  if (input.ids.length === 0) return 0;
  const taken = await database
    .update(conversationMessages)
    .set({
      body: input.body,
      attachments: [],
      claimKey: `${deletedPrefix}${input.deletedAs}`,
      claimedAt: sql`now()`,
      dispatchedAt: sql`now()`,
    })
    .where(
      and(
        inArray(conversationMessages.id, [...input.ids]),
        or(
          isNull(conversationMessages.claimKey),
          notLike(conversationMessages.claimKey, `${deletedPrefix}%`)
        )
      )
    )
    .returning({ id: conversationMessages.id });
  return taken.length;
}

/** Whether a model's reply to anything since this message has gone out. */
export async function replyLandedSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly afterId: bigint }
) {
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        eq(conversationMessages.status, "sent"),
        gt(conversationMessages.id, input.afterId),
        like(conversationMessages.idempotencyKey, "%:reply:%")
      )
    )
    .limit(1);
  return row !== undefined;
}

/** What a person's message said when it was stored, to see whether an edit changed it. */
export async function findInboundBody<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly providerConversationId: string;
    readonly providerMessageId: string;
  }
) {
  const [row] = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversations.channel, input.channel),
        eq(conversations.providerConversationId, input.providerConversationId),
        eq(conversationMessages.direction, "in"),
        eq(conversationMessages.providerMessageId, input.providerMessageId)
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row?.body;
}

/**
 * What a voice note said, once it has been heard. The audio has done its job, so a turn
 * recovered later reads these words rather than asking for a file a second time.
 */
export async function recordSpokenWords<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: bigint;
    readonly body: string;
    readonly attachments: readonly InboundAttachment[];
  }
) {
  await database
    .update(conversationMessages)
    .set({ body: input.body, attachments: input.attachments })
    .where(eq(conversationMessages.id, input.id));
}

export async function markBurstDispatched<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, claimKey: string) {
  await database
    .update(conversationMessages)
    .set({ dispatchedAt: sql`now()` })
    .where(eq(conversationMessages.claimKey, claimKey));
}

export async function newestInboundId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ id: max(conversationMessages.id) })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "in"),
        or(
          isNull(conversationMessages.claimKey),
          and(
            notLike(conversationMessages.claimKey, `${deletedPrefix}%`),
            notLike(conversationMessages.claimKey, `${quietPrefix}%`)
          )
        )
      )
    );
  return row?.id ?? 0n;
}

// A message that needs no words back -----------------------------------------------

/**
 * What decides whether silence is safe here, from our own records, so any replica can ask.
 * Whatever a turn is doing or waiting on, it has a row with no outcome yet. A message another
 * handler claimed and has not dispatched is one a turn is about to start for, with no row yet.
 */
export async function quietTurnState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  const open = await database
    .select({ stages: conversationTurns.stages })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        isNull(conversationTurns.outcome),
        sql`${conversationTurns.turnKey} <> ${input.turnKey}`
      )
    );
  const [waiting] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        isNotNull(conversationMessages.claimKey),
        sql`${conversationMessages.claimKey} <> ${input.turnKey}`,
        isNull(conversationMessages.dispatchedAt)
      )
    )
    .limit(1);
  const [lastOutbound] = await database
    .select({
      body: conversationMessages.body,
      idempotencyKey: conversationMessages.idempotencyKey,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        inArray(conversationMessages.status, ["sent", "sending", "deferred"])
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return {
    turnOpen: open.length > 0,
    // All that is open is a question they have not answered, so nothing is happening without them.
    waitingOnThem:
      open.length > 0 &&
      open.every(
        ({ stages }) =>
          stages[askedStage] !== undefined && stages.answered === undefined
      ),
    otherMessageWaiting: waiting !== undefined,
    lastOutbound,
  };
}

/** These needed no words back. They are answered, and nothing is coming to answer them. */
export async function markBurstQuiet<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, claimKey: string) {
  await database
    .update(conversationMessages)
    .set({
      claimKey: `${quietPrefix}${claimKey}`,
      dispatchedAt: sql`now()`,
    })
    .where(eq(conversationMessages.claimKey, claimKey));
}

/** A turn's record, for one that ran no model and never reached a session. */
export async function recordQuietTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly turnKey: string;
    readonly conversationId: string;
    readonly market: string;
    readonly stages: Readonly<Record<string, number>>;
    readonly tags: Readonly<Record<string, string>>;
  }
) {
  await database
    .insert(conversationTurns)
    .values({
      turnKey: input.turnKey,
      conversationId: input.conversationId,
      market: input.market,
      outcome: quietOutcome,
      stages: { ...input.stages },
      tags: { ...input.tags },
    })
    .onConflictDoNothing({ target: conversationTurns.turnKey });
}

/**
 * What they said since a turn last ran, which no session has heard: a thanks, a photo. The
 * next turn is told, so it does not read as though they never said it.
 */
export async function saidQuietlySince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly limit: number;
  }
) {
  const lastHeard = sql`coalesce((SELECT max(heard.id) FROM conversation_messages heard WHERE heard.conversation_id = ${input.conversationId} AND heard.direction = 'in' AND heard.dispatched_at IS NOT NULL AND heard.claim_key NOT LIKE ${`${quietPrefix}%`} AND heard.claim_key NOT LIKE ${`${deletedPrefix}%`} AND heard.claim_key <> ${input.turnKey}), 0)`;
  const rows = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        like(conversationMessages.claimKey, `${quietPrefix}%`),
        sql`${conversationMessages.id} > ${lastHeard}`
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(input.limit);
  return rows.map((row) => row.body).toReversed();
}

// Another person's words in this conversation (people messaging, A2) -------------------

/**
 * The key every line one person sent another through us goes under in the receiver's chat (the
 * relay's `relayRowPrefix`). Request and group cards go under their own marks (`pq:`, `pl:`,
 * `pj:` and so on), so only a row under this one is a person's relayed words (decision PXV2).
 */
export const personLineKeyPrefix = relayRowPrefix;

/** Whether an outbound row is another person's words that came through us, never our own. */
export function isPersonLineKey(key: string | null | undefined) {
  return key?.startsWith(personLineKeyPrefix) === true;
}

/**
 * A reply to mail the assistant sent, relayed into the chat with its words (C3A3, ruling R2), as
 * `reachPerson` stores its key (`proactive:` + `agent-mail:reply:<filed id>`): the sender's words,
 * never ours, so every transcript reader frames it as theirs.
 */
const agentMailReplyKeyPrefix = "proactive:agent-mail:reply:";

export function isAgentMailReplyKey(key: string | null | undefined) {
  return key?.startsWith(agentMailReplyKeyPrefix) === true;
}

/** Who a relayed mail reply is framed as: its own first line already names the sender. */
const agentMailReplyLabel = "A reply to an email sent for them";

const screenedRows = z.object({
  rows: z.array(z.object({ key: z.string(), screen: z.string().nullable() })),
});
const regclassRows = z.object({
  rows: z.array(z.object({ value: z.string().nullable() })),
});

/**
 * Which of these relayed lines no model may read as words: the content screen read them as
 * instructions to an assistant (`circle_messages.screen`, G1). The relay row is matched by the full
 * key or by the key after `proactive:`. A read that fails, or a database with no relay rows at all,
 * holds every one back: the person still sees them, and the turn hears only that one came.
 */
export async function personLinesHeld<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  keys: readonly string[]
): Promise<ReadonlySet<string>> {
  if (keys.length === 0) return new Set();
  const short = keys.map((key) => key.slice("proactive:".length));
  try {
    const [table] = regclassRows.parse(
      await database.execute(
        sql`SELECT to_regclass('circle_messages')::text AS value`
      )
    ).rows;
    if (table?.value === null || table?.value === undefined) {
      return new Set(keys);
    }
    const asked = [...keys, ...short];
    const screens = new Map(
      screenedRows
        .parse(
          await database.execute(
            sql`SELECT message_key AS key, screen FROM circle_messages WHERE message_key IN (${sql.join(
              asked.map((key) => sql`${key}`),
              sql`, `
            )})`
          )
        )
        .rows.map(({ key, screen }) => [key, screen])
    );
    // A line whose relay row is gone (purged past its day, or dropped by a block after its words
    // rode a turn) has no verdict left to read: it is held back, as a failed read is, never read
    // as clean (PX24).
    return new Set(
      keys.filter((key, index) => {
        const shortKey = short[index] ?? "";
        if (!screens.has(key) && !screens.has(shortKey)) return true;
        return (screens.get(key) ?? screens.get(shortKey)) === "injected";
      })
    );
  } catch {
    return new Set(keys);
  }
}

// Care-reminder words someone else set (founders' D10, G16; PXS6) ----------------------------

/** Where a care reminder goes in their chat: `proactive:care:<reminder id>:<due>:<snoozes>`. */
const careLineKeyPrefix = "proactive:care:";

/** Whether an outbound row is a care reminder, whoever set it. */
function isCareLineKey(key: string | null | undefined) {
  return key?.startsWith(careLineKeyPrefix) === true;
}

const careSetterRows = z.object({
  rows: z.array(
    z.object({
      id: z.string(),
      own: z.boolean().nullable(),
      called: z.string().nullable(),
    })
  ),
});

/**
 * Which care reminders in these rows hold words someone else set (D10): another person's words, as
 * a relayed line is, framed by the same function and flagged `fromPerson`, with the reader's own
 * label for whoever set it. A reminder they set themselves is theirs. One that can't be read, or
 * is gone, is framed too (fail closed): it may be someone else's.
 */
async function careSetters<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  keys: readonly string[]
): Promise<
  ReadonlyMap<string, { readonly label: string | undefined } | "own">
> {
  const idOf = (key: string) =>
    key.slice(careLineKeyPrefix.length).split(":")[0] ?? "";
  const ids = [...new Set(keys.map(idOf))].filter((id) => id !== "");
  const found = new Map<string, { own: boolean; called: string | undefined }>();
  try {
    if (ids.length > 0) {
      const { rows } = careSetterRows.parse(
        await database.execute(
          sql`SELECT r.id::text AS id, (r.set_by_user_id = r.user_id) AS own, CASE WHEN l.a_user_id = r.user_id THEN l.a_calls_b WHEN l.b_user_id = r.user_id THEN l.b_calls_a END AS called FROM care_reminders r LEFT JOIN circle_links l ON l.id = r.link_id WHERE r.id::text IN (${sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `
          )})`
        )
      );
      for (const row of rows) {
        found.set(row.id, {
          own: row.own === true,
          called: row.called ?? undefined,
        });
      }
    }
  } catch {
    found.clear();
  }
  return new Map(
    keys.map((key) => {
      const row = found.get(idOf(key));
      return [key, row?.own === true ? "own" : { label: row?.called }];
    })
  );
}

// Our own messages that quote words nobody here wrote (SBD1) ------------------------------------

/**
 * Our own messages whose words are mostly someone else's, by the mark our code put in their key, and
 * the label a transcript names them by: a meeting's prep brief, made from an invite's title, place
 * and agenda, a mail's subject and a CRM's note (`<turn>:prep:<call>`, `proactive:help:prep:...`,
 * a tap's `monitor-tap:<event>:prep:<n>`), and another AI agent's request as told in their chat
 * (`proactive:a2a-request:<task>`). Every transcript reader frames one as data under its label, as
 * a relayed line is, and the first turn after one takes it as someone else's words, once.
 */
const outsideWordsKeys = [
  {
    within: ":prep:",
    label: "A meeting brief made from their calendar, mail and CRM",
  },
  {
    prefix: "proactive:a2a-request:",
    label: "Another AI agent's request, as told to them",
  },
] as const satisfies readonly (
  | { readonly within: string; readonly label: string }
  | { readonly prefix: string; readonly label: string }
)[];

/** The LIKE pattern of one of those keys. */
function outsideWordsPattern(key: (typeof outsideWordsKeys)[number]) {
  return "within" in key ? `%${key.within}%` : `${key.prefix}%`;
}

/** Who an outbound row of ours quoting someone else's words is framed as, or undefined (SBD1). */
export function outsideWordsLabel(key: string | null | undefined) {
  if (key === null || key === undefined) return undefined;
  return outsideWordsKeys.find((each) =>
    "within" in each ? key.includes(each.within) : key.startsWith(each.prefix)
  )?.label;
}

/**
 * Rows as every transcript reader gets them (A2): a relayed line comes back flagged `fromPerson`,
 * its body already framed as that person's words under a fixed label, or held back. A care reminder
 * someone else set comes back the same way, framed under their label (D10). Nothing else changes,
 * and a conversation with neither costs no further read.
 */
async function withPersonLinesFramed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
  TRow extends {
    readonly body: string;
    readonly idempotencyKey: string | null;
  },
>(database: MessagingDatabase<TQuery, TSchema>, rows: readonly TRow[]) {
  const keys = rows.flatMap((row) =>
    isPersonLineKey(row.idempotencyKey) && row.idempotencyKey !== null
      ? [row.idempotencyKey]
      : []
  );
  const held =
    keys.length === 0
      ? new Set<string>()
      : await personLinesHeld(database, keys);
  const careKeys = rows.flatMap((row) =>
    isCareLineKey(row.idempotencyKey) && row.idempotencyKey !== null
      ? [row.idempotencyKey]
      : []
  );
  const cares =
    careKeys.length === 0
      ? new Map<string, { readonly label: string | undefined } | "own">()
      : await careSetters(database, careKeys);
  return rows.map((row) => {
    if (row.idempotencyKey !== null && isPersonLineKey(row.idempotencyKey)) {
      return {
        ...row,
        body: framedRelayedLine(row.body, held.has(row.idempotencyKey)),
        fromPerson: true,
      };
    }
    if (isAgentMailReplyKey(row.idempotencyKey)) {
      return {
        ...row,
        body: framedPersonLine(agentMailReplyLabel, row.body),
        fromPerson: true,
      };
    }
    // A brief of ours that quotes someone else's words is theirs to every reader, not ours (SBD1).
    const outside = outsideWordsLabel(row.idempotencyKey);
    if (outside !== undefined) {
      return {
        ...row,
        body: framedPersonLine(outside, row.body),
        fromPerson: true,
        quoting: true,
      };
    }
    const care =
      row.idempotencyKey === null ? undefined : cares.get(row.idempotencyKey);
    if (care !== undefined && care !== "own") {
      return {
        ...row,
        body: framedPersonLine(care.label, row.body),
        fromPerson: true,
      };
    }
    return { ...row, fromPerson: false };
  });
}

/**
 * Whether a relayed line, a care reminder someone else set (D10), or a brief of ours quoting someone
 * else's words (SBD1, `outsideWordsLabel`), reached this conversation since a turn last heard them
 * (G2): the first turn after one is someone else's words in context,
 * once. It reads the rows themselves, so the
 * next turn, which starts after this one's own messages, does not take it again.
 */
export async function personLinesSinceLastTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  const lastHeard = sql`coalesce((SELECT max(heard.id) FROM conversation_messages heard WHERE heard.conversation_id = ${input.conversationId} AND heard.direction = 'in' AND heard.dispatched_at IS NOT NULL AND heard.claim_key NOT LIKE ${`${quietPrefix}%`} AND heard.claim_key NOT LIKE ${`${deletedPrefix}%`} AND heard.claim_key <> ${input.turnKey}), 0)`;
  const matching = (pattern: string) =>
    and(
      eq(conversationMessages.conversationId, input.conversationId),
      eq(conversationMessages.direction, "out"),
      like(conversationMessages.idempotencyKey, pattern),
      inArray(conversationMessages.status, ["sending", "sent"]),
      sql`${conversationMessages.id} > ${lastHeard}`
    );
  const since = (prefix: string) => matching(`${prefix}%`);
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(since(personLineKeyPrefix))
    .limit(1);
  if (row !== undefined) return true;
  // A relayed mail reply is someone else's words too (C3A3).
  const [reply] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(since(agentMailReplyKeyPrefix))
    .limit(1);
  if (reply !== undefined) return true;
  // A brief of ours that quoted someone else's words: a meeting's prep, another agent's request
  // as told (SBD1).
  const [quoting] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      or(...outsideWordsKeys.map((key) => matching(outsideWordsPattern(key))))
    )
    .limit(1);
  if (quoting !== undefined) return true;
  // A care reminder someone else set carries their words too (D10, DPT6): the first turn after one
  // takes it once, as after a relayed line. One they set themselves is theirs; one whose reminder
  // is gone or can't be read counts (fail closed), as the frame does.
  const cares = await database
    .select({ key: conversationMessages.idempotencyKey })
    .from(conversationMessages)
    .where(since(careLineKeyPrefix))
    .limit(20);
  const keys = cares.flatMap((care) => (care.key === null ? [] : [care.key]));
  if (keys.length === 0) return false;
  const setters = await careSetters(database, keys);
  return keys.some((key) => setters.get(key) !== "own");
}

/** How many messages a pass over one conversation's words reads at a time (DAR3). */
const redactPage = 500;

/**
 * Values sealed for a job, such as a locked file's password, taken out of every message of this
 * conversation, ours and theirs, so no later reading of the transcript sends one to a model again
 * (decision A2B8). Each becomes "[password]", every time it appears. How many messages changed.
 * The words are sealed at rest (DAR3), so the database cannot find or replace them: the
 * conversation's messages are read a page at a time under their row locks, in one transaction, and
 * each one that holds a value is written back without it, so a forget or another change at the same
 * moment is never undone.
 */
export async function redactInConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  values: readonly string[]
) {
  const wanted = values.filter((value) => value !== "");
  if (wanted.length === 0) return 0;
  return database.transaction(async (transaction) => {
    let changed = 0;
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
    for (let after = 0n; ;) {
      const page = await transaction
        .select({
          id: conversationMessages.id,
          body: conversationMessages.body,
        })
        .from(conversationMessages)
        .where(
          and(
            eq(conversationMessages.conversationId, conversationId),
            gt(conversationMessages.id, after)
          )
        )
        .orderBy(asc(conversationMessages.id))
        .limit(redactPage)
        .for("update");
      for (const row of page) {
        const body = wanted.reduce(
          (text, value) => text.replaceAll(value, "[password]"),
          row.body
        );
        if (body === row.body) continue;
        await transaction
          .update(conversationMessages)
          .set({ body })
          .where(eq(conversationMessages.id, row.id));
        changed += 1;
      }
      const last = page.at(-1);
      if (!last || page.length < redactPage) break;
      after = last.id;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return changed;
  });
}

/** Recent messages the person actually saw or sent, oldest first, for triage. */
export async function recentTranscript<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  limit: number
) {
  const rows = await database
    .select({
      id: conversationMessages.id,
      direction: conversationMessages.direction,
      body: conversationMessages.body,
      createdAt: conversationMessages.createdAt,
      // Which of ours is another person's words, framed before any reader sees it (A2).
      idempotencyKey: conversationMessages.idempotencyKey,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        or(
          eq(conversationMessages.direction, "in"),
          eq(conversationMessages.status, "sent")
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(limit);
  return withPersonLinesFramed(database, rows.toReversed());
}

/**
 * The conversation as it stood before this turn's own messages, newest last, for a session that
 * starts with no history of its own (decision NL6). What this turn claimed is left out: it is on
 * its way there already.
 */
export async function transcriptBeforeTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly limit: number;
  }
) {
  const rows = await database
    .select({
      id: conversationMessages.id,
      direction: conversationMessages.direction,
      body: conversationMessages.body,
      idempotencyKey: conversationMessages.idempotencyKey,
      // What the turn each line belongs to read, so a session told these lines can be labelled
      // as those turns were (SEC-KEEP-LABEL, decision LA4).
      tags: conversationTurns.tags,
    })
    .from(conversationMessages)
    .leftJoin(
      conversationTurns,
      eq(
        conversationTurns.turnKey,
        sql`coalesce(${conversationMessages.claimKey}, ${conversationMessages.turnKey})`
      )
    )
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        or(
          eq(conversationMessages.direction, "out"),
          isNull(conversationMessages.claimKey),
          sql`${conversationMessages.claimKey} <> ${input.turnKey}`
        ),
        or(
          eq(conversationMessages.direction, "in"),
          eq(conversationMessages.status, "sent")
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(input.limit);
  return withPersonLinesFramed(
    database,
    rows
      .map(({ id, direction, body, idempotencyKey, tags }) => ({
        id,
        direction,
        body,
        idempotencyKey,
        tags: tags ?? {},
      }))
      .toReversed()
  );
}

/**
 * What was said and answered with no session since the last turn one heard: a reminder code set
 * and said back, a tap, a kept list's yes. No session holds those lines, so the next turn is told
 * them, or a "that" in it points at the wrong thing (decision OH22). A turn the guards answered
 * is never told (OH28). Oldest first, each with its
 * turn's tags, so this turn can be labelled as those were before any line goes (A2, LA4). A quiet
 * turn's words are `saidQuietlySince`'s, and this turn's own are on their way.
 */
export async function answeredWithoutSessionSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly limit: number;
    /** What a market holds a model to reading: nothing older than this. */
    readonly notBefore?: Date | undefined;
  }
) {
  const turnOfLine = sql`coalesce(${conversationMessages.claimKey}, ${conversationMessages.turnKey})`;
  // The newest of their messages a session heard: its turn reached one (`accepted`).
  const lastHeard = sql`coalesce((SELECT max(heard.id) FROM conversation_messages heard JOIN conversation_turns heard_turn ON heard_turn.turn_key = heard.claim_key WHERE heard.conversation_id = ${input.conversationId} AND heard.direction = 'in' AND heard_turn.stages ->> 'accepted' IS NOT NULL AND heard.claim_key <> ${input.turnKey}), 0)`;
  const rows = await database
    .select({
      id: conversationMessages.id,
      direction: conversationMessages.direction,
      body: conversationMessages.body,
      idempotencyKey: conversationMessages.idempotencyKey,
      createdAt: conversationMessages.createdAt,
      tags: conversationTurns.tags,
    })
    .from(conversationMessages)
    .innerJoin(conversationTurns, eq(conversationTurns.turnKey, turnOfLine))
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        sql`${conversationTurns.turnKey} <> ${input.turnKey}`,
        sql`${conversationTurns.stages} ->> 'accepted' IS NULL`,
        sql`${conversationTurns.outcome} IS DISTINCT FROM ${quietOutcome}`,
        // A turn the guards answered (a trap, the instructions ask, a loop) has route `none`: no
        // session ever hears its words, nor what it was told (AB3).
        sql`${conversationTurns.tags} ->> 'route' IS DISTINCT FROM 'none'`,
        sql`${conversationMessages.id} > ${lastHeard}`,
        or(
          and(
            eq(conversationMessages.direction, "in"),
            isNotNull(conversationMessages.dispatchedAt)
          ),
          eq(conversationMessages.status, "sent")
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(input.limit);
  const { notBefore } = input;
  return withPersonLinesFramed(
    database,
    rows
      .filter((row) => notBefore === undefined || row.createdAt >= notBefore)
      .map(({ id, direction, body, idempotencyKey, tags }) => ({
        id,
        direction,
        body,
        idempotencyKey,
        tags,
      }))
      .toReversed()
  );
}

/**
 * What the next turn should know about earlier ones: whether the person is still
 * owed an answer, and where the last reply was cut. A reply held back because of this
 * very message lands after it in the table, so every outbound row counts here, not
 * only those older than the message. Whether a reply in flight will land cannot be
 * known either, so an unfinished earlier turn that has not answered counts as owed.
 */
export async function conversationBacklog<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
  }
) {
  // Replies only: the apology after a failed send is not an answer to anything.
  const [lastOutbound] = await database
    .select({
      status: conversationMessages.status,
      cutAt: conversationMessages.cutAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        or(
          like(conversationMessages.idempotencyKey, "%:reply:%"),
          like(conversationMessages.idempotencyKey, "%:stale:%")
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  const [unanswered] = await database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        // Still going, or told it broke: either way that message has no answer yet.
        or(
          isNull(conversationTurns.outcome),
          inArray(conversationTurns.outcome, ["failed", "unavailable"])
        ),
        sql`${conversationTurns.turnKey} <> ${input.turnKey}`,
        gt(conversationTurns.createdAt, new Date(Date.now() - 120_000)),
        notExists(
          database
            .select({ id: conversationMessages.id })
            .from(conversationMessages)
            .where(
              and(
                eq(conversationMessages.turnKey, conversationTurns.turnKey),
                eq(conversationMessages.status, "sent"),
                like(conversationMessages.idempotencyKey, "%:reply:%")
              )
            )
        )
      )
    )
    .limit(1);
  const [previousTurn] = await database
    .select({ tags: conversationTurns.tags })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        sql`${conversationTurns.turnKey} <> ${input.turnKey}`,
        sql`${conversationTurns.outcome} IS DISTINCT FROM ${quietOutcome}`
      )
    )
    .orderBy(desc(conversationTurns.createdAt))
    .limit(1);
  return {
    lastReaction: previousTurn?.tags.reaction_in,
    unansweredEarlier:
      lastOutbound?.status === "suppressed" ||
      lastOutbound?.status === "failed" ||
      lastOutbound?.status === "deferred" ||
      unanswered !== undefined,
    lastReplyCutAt: lastOutbound?.cutAt ?? undefined,
  };
}

/**
 * Reserve an outbound message. Undefined means this exact send was already made, so
 * an event replayed after a crash cannot message someone twice.
 */
/** Takes back a send that failed. Only one caller gets it, and a sent row never comes back. */
/**
 * Whether our send under this key was tried and failed, so nothing of it landed and a later try
 * with `retryFailed` sends it again (KX7).
 */
export async function outboundFailed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly idempotencyKey: string;
  }
) {
  const [row] = await database
    .select({ status: conversationMessages.status })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.idempotencyKey, input.idempotencyKey)
      )
    )
    .limit(1);
  return row?.status === "failed";
}

/**
 * Every id the channel gave the sent messages of these keys in one conversation, each bubble's
 * (FGT8): what carried a made thing there, read back once its send has landed, so a forget can
 * take each back by its id whatever its words.
 */
export async function sentIdsOfKeys<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly idempotencyKeys: readonly string[];
  }
) {
  if (input.idempotencyKeys.length === 0) return [];
  const rows = await database
    .select({
      providerMessageId: conversationMessages.providerMessageId,
      laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        inArray(conversationMessages.idempotencyKey, [
          ...input.idempotencyKeys,
        ]),
        eq(conversationMessages.status, "sent")
      )
    );
  const ids: string[] = [];
  for (const row of rows) {
    if (row.providerMessageId !== null) ids.push(row.providerMessageId);
    ids.push(...(row.laterProviderMessageIds ?? []));
  }
  return ids;
}

export async function retryFailedOutboundMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly idempotencyKey: string;
  }
) {
  const [row] = await database
    .update(conversationMessages)
    // Its time stays as written: retention and a turn's window read it. A try still with the
    // provider is known to the process sending it, which the stuck-reply sweep asks (G7V2).
    .set({ status: "sending" })
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.idempotencyKey, input.idempotencyKey),
        eq(conversationMessages.status, "failed")
      )
    )
    .returning({ id: conversationMessages.id });
  return row?.id;
}

export async function reserveOutboundMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly channel: string;
    readonly idempotencyKey: string;
    readonly turnKey?: string | undefined;
    readonly body: string;
    readonly status?: "sending" | "suppressed" | undefined;
    readonly cutAt?: string | undefined;
    /** What this message offers to do next, as data, so a yes runs it in code (decision CC1). */
    readonly offer?: OpenOffer | undefined;
    /** A job's result: the first of its tries, and what a later one needs (RW1). No words. */
    readonly attempt?: SendAttempt | undefined;
  }
) {
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId: input.conversationId,
      channel: input.channel,
      direction: "out",
      body: input.body,
      idempotencyKey: input.idempotencyKey,
      turnKey: input.turnKey,
      status: input.status ?? "sending",
      cutAt: input.cutAt,
      offer: input.offer,
      attempt: input.attempt,
    })
    .onConflictDoNothing({
      target: [
        conversationMessages.conversationId,
        conversationMessages.idempotencyKey,
      ],
      where: sql`${conversationMessages.idempotencyKey} IS NOT NULL`,
    })
    .returning({ id: conversationMessages.id });
  return row?.id;
}

// A job's result, until it lands (OR-RESULTS-ONCE, decisions RW1 to RW3) ----------------------

/** A job's result row as the next try reads it: where it stands, its words and its attempt. */
export async function resultMessageOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly idempotencyKey: string;
  }
) {
  const [row] = await database
    .select({
      id: conversationMessages.id,
      status: conversationMessages.status,
      body: conversationMessages.body,
      attempt: conversationMessages.attempt,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.idempotencyKey, input.idempotencyKey)
      )
    )
    .limit(1);
  return row;
}

/**
 * Takes a result's row back for one more try, for one caller: a failed one, or one left `sending`
 * past its lease by a process that died. Its time becomes when it was taken, which is its lease, its
 * stamp goes, since this try has not reached the provider yet, as does any word that it was over
 * (OWN41), and its tries are counted, with a resend of one that may have landed counted apart.
 * Undefined when someone else has it, or it went.
 */
export async function retakeResultMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: bigint;
    readonly staleBefore: Date;
    readonly resend: boolean;
  }
) {
  const [row] = await database
    .update(conversationMessages)
    .set({
      status: "sending",
      createdAt: sql`now()`,
      attempt: sql`(coalesce(${conversationMessages.attempt}, '{}'::jsonb) - 'at' - 'ended') || jsonb_build_object('tries', coalesce((${conversationMessages.attempt} ->> 'tries')::int, 1) + 1, 'resends', coalesce((${conversationMessages.attempt} ->> 'resends')::int, 0) + ${input.resend ? 1 : 0})`,
    })
    .where(
      and(
        eq(conversationMessages.id, input.id),
        or(
          eq(conversationMessages.status, "failed"),
          and(
            eq(conversationMessages.status, "sending"),
            lt(conversationMessages.createdAt, input.staleBefore)
          )
        )
      )
    )
    .returning({
      id: conversationMessages.id,
      body: conversationMessages.body,
      attempt: conversationMessages.attempt,
    });
  return row;
}

/**
 * Stamped just before the provider is called, so a row left `sending` says which side it died on,
 * with the buttons its last bubble carries, which are ours and go again with whatever is owed.
 */
export async function stampSendAttempt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  id: bigint,
  input: { readonly at: Date; readonly buttons?: SendAttempt["buttons"] }
) {
  const stamped = JSON.stringify(
    input.buttons === undefined
      ? ({ at: input.at.toISOString() } satisfies SendAttempt)
      : ({
          at: input.at.toISOString(),
          buttons: input.buttons,
        } satisfies SendAttempt)
  );
  await database
    .update(conversationMessages)
    .set({
      attempt: sql`coalesce(${conversationMessages.attempt}, '{}'::jsonb) || ${stamped}::jsonb`,
    })
    .where(eq(conversationMessages.id, id));
}

/** A result's try that did not land: failed, with how it failed and what of it landed. */
export async function failResultMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  id: bigint,
  record: Required<Pick<SendAttempt, "failure" | "landedAt" | "landedIds">> &
    Pick<SendAttempt, "ended">
) {
  await database
    .update(conversationMessages)
    .set({
      status: "failed",
      deferred: null,
      attempt: sql`coalesce(${conversationMessages.attempt}, '{}'::jsonb) || ${JSON.stringify(record)}::jsonb`,
    })
    .where(eq(conversationMessages.id, id));
}

export async function finishOutboundMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  id: bigint,
  status: "sent" | "failed",
  /** Every id the provider gave this message, one for each bubble it went as. */
  providerMessageIds: readonly string[] = [],
  /** This went out as their notice for today. If it never lands, they have not been told. */
  carriedNotice = false
) {
  const [first, ...later] = providerMessageIds;
  await database
    .update(conversationMessages)
    .set({
      status,
      providerMessageId: first,
      laterProviderMessageIds: later.length > 0 ? later : undefined,
      deferred: null,
      carriedNotice,
    })
    .where(eq(conversationMessages.id, id));
}

/**
 * Whether an outbound row is still `sending`, asked right before the channel is (core-fix, AE143):
 * a watch's line whose row a stop dropped meanwhile does not go. A send already at the provider
 * may still land; this only keeps one that has not started from starting.
 */
export async function outboundStillSending<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint) {
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.status, "sending")
      )
    );
  return row !== undefined;
}

/**
 * Whether a send that was refused ended `failed`, so it broke, rather than dropped meanwhile by a
 * stop or a forget that named what it says (SXR14): a refusal right before the channel writes
 * nothing, and leaves such a row as its drop left it, ended or gone.
 */
export async function outboundEndedFailed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint) {
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.status, "failed")
      )
    );
  return row !== undefined;
}

/**
 * A send that goes now or not at all and did not go (SLK27): its row is taken back, as if it never
 * was, so nothing of it waits in outbound, counts toward the day or stays in the transcript. Only
 * while it is still this send's own (`sending`): a row that went or that someone else holds stays.
 */
export async function takeBackUnsentOutbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint) {
  await database
    .delete(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.status, "sending")
      )
    );
}

/**
 * A provider asked us to hold this back. It stays on record until it can go. Only a row being sent
 * is held (core-build, AE140): one a stop dropped meanwhile stays dropped, never queued again.
 */
export async function deferOutboundMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  id: bigint,
  deferred: DeferredSend
) {
  await database
    .update(conversationMessages)
    .set({ status: "deferred", deferred })
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.status, "sending")
      )
    );
}

/**
 * A held message whose time has come. Only the replica that gets it back sends it. The time
 * on the row becomes when it was claimed, which is a lease: a process that dies holding one
 * leaves it for `listExpiredDeferredClaims`, the same way a first bubble's claim works.
 */
export async function claimDeferredOutbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint) {
  const claimed = await database
    .update(conversationMessages)
    .set({ status: "sending", createdAt: sql`now()` })
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.status, "deferred")
      )
    )
    .returning({ id: conversationMessages.id });
  return claimed.length > 0;
}

/** It is too late for this one: they have said something newer, or they stopped. */
export async function suppressOutboundMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint) {
  await database
    .update(conversationMessages)
    .set({ status: "suppressed", deferred: null })
    .where(eq(conversationMessages.id, id));
}

/** Everything a resend needs, in one place, so each way of finding a row reads the same. */
const heldRowColumns = {
  id: conversationMessages.id,
  conversationId: conversationMessages.conversationId,
  idempotencyKey: conversationMessages.idempotencyKey,
  turnKey: conversationMessages.turnKey,
  deferred: conversationMessages.deferred,
  channel: conversations.channel,
  providerConversationId: conversations.providerConversationId,
  deliveryHint: conversations.deliveryHint,
  market: conversations.market,
  userId: conversations.userId,
};

/**
 * A held row as a sweep across everyone reads it: its words opened row by row, so a held send
 * whose words no key we hold opens is that row's own loss, and never the sweep's (DAR13).
 */
const sweptRowColumns = {
  ...heldRowColumns,
  deferred: openedOrNot(conversationMessages.deferred),
};

/** What a held send keeps in the clear beside its sealed words (DAR2): what a failure line needs. */
const heldCodes = z.object({
  inboundId: z.string().optional(),
  traceId: z.string().optional(),
});

/**
 * The held rows a sweep finds, oldest first, split: those it can send (`held`), and those whose
 * words no key we hold opens (`lost`, DAR13), which can never go and keep only what it takes to end
 * them and say so. One of those never holds up the rest of the batch.
 */
async function sweptHeldRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  where: SQL | undefined,
  limit: number
) {
  const rows = await database
    .select(sweptRowColumns)
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(where)
    .orderBy(conversationMessages.id)
    .limit(limit);
  const held = rows.flatMap(({ deferred, ...row }) =>
    deferred === null || deferred.opened
      ? [{ ...row, deferred: deferred?.words ?? null }]
      : []
  );
  const lost = rows.flatMap(({ deferred, ...row }) => {
    if (deferred === null || deferred.opened) return [];
    const codes = heldCodes.safeParse(deferred.stored);
    return [
      {
        ...row,
        why: deferred.why,
        inboundId: codes.success ? codes.data.inboundId : undefined,
        traceId: codes.success ? codes.data.traceId : undefined,
      },
    ];
  });
  return { held, lost };
}

/**
 * What has waited long enough, and what it takes to reach the person. Due is decided here
 * and not after the limit, or a batch of long waits would hold up everything behind them.
 * A held send whose words no key we hold opens comes back apart, in `lost` (DAR13).
 */
export async function listDueDeferred<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly limit: number }
) {
  return sweptHeldRows(
    database,
    and(
      eq(conversationMessages.status, "deferred"),
      sql`(${conversationMessages.deferred}->>'retryAt')::timestamptz <= ${new Date(input.now).toISOString()}::timestamptz`
    ),
    input.limit
  );
}

/**
 * Held rows someone claimed and never finished. Whoever had them is gone. One whose words no key
 * we hold opens comes back apart, in `lost` (DAR13).
 */
export async function listExpiredDeferredClaims<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly claimedBefore: Date; readonly limit: number }
) {
  return sweptHeldRows(
    database,
    and(
      eq(conversationMessages.status, "sending"),
      isNotNull(conversationMessages.deferred),
      lt(conversationMessages.createdAt, input.claimedBefore)
    ),
    input.limit
  );
}

/**
 * Takes an expired claim, for one caller. `again` puts it back to go when it next can, and
 * otherwise nobody can say whether it landed, so it is over.
 */
export async function settleExpiredDeferredClaim<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: bigint;
    readonly claimedBefore: Date;
    readonly again: boolean;
  }
) {
  const taken = await database
    .update(conversationMessages)
    .set(
      input.again
        ? { status: "deferred" }
        : { status: "failed", deferred: null }
    )
    .where(
      and(
        eq(conversationMessages.id, input.id),
        eq(conversationMessages.status, "sending"),
        lt(conversationMessages.createdAt, input.claimedBefore)
      )
    )
    .returning({ id: conversationMessages.id });
  return taken.length > 0;
}

/**
 * A turn's reply a process died sending (DL-1): reserved `sending`, then never marked, so nobody can
 * say whether it landed. Only a plain reply: a held one (`deferred`) is the claims' above, and a
 * job's result (`attempt`) has its own retake (RW1). `laterReplySent` is whether a reply row written
 * after it (by its time, then its id) in the same chat was sent, on its turn or a later one (decision G7V2): they have had
 * newer words since, so a line about this one would come out of order.
 */
export async function listStuckReplies<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly reservedBefore: Date; readonly limit: number }
) {
  return (
    database
      .select({
        ...heldRowColumns,
        createdAt: conversationMessages.createdAt,
        laterReplySent: sql<boolean>`EXISTS (SELECT 1 FROM conversation_messages later WHERE later.conversation_id = ${conversationMessages.conversationId} AND later.direction = 'out' AND later.status = 'sent' AND (later.created_at, later.id) > (${conversationMessages.createdAt}, ${conversationMessages.id}) AND later.idempotency_key LIKE '%:reply:%')`,
      })
      .from(conversationMessages)
      .innerJoin(
        conversations,
        eq(conversations.id, conversationMessages.conversationId)
      )
      .where(
        and(
          eq(conversationMessages.direction, "out"),
          eq(conversationMessages.status, "sending"),
          isNull(conversationMessages.deferred),
          isNull(conversationMessages.attempt),
          isNotNull(conversationMessages.turnKey),
          like(conversationMessages.idempotencyKey, "%:reply:%"),
          lt(conversationMessages.createdAt, input.reservedBefore)
        )
      )
      // Newest first, so a backlog of old rows never ages a young one past its cut-off (G7V2).
      .orderBy(desc(conversationMessages.id))
      .limit(input.limit)
  );
}

/** Takes a stuck reply for one caller and ends it `failed`, which retention then takes on time. */
export async function settleStuckReply<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: bigint; readonly reservedBefore: Date }
) {
  const taken = await database
    .update(conversationMessages)
    .set({ status: "failed" })
    .where(
      and(
        eq(conversationMessages.id, input.id),
        eq(conversationMessages.status, "sending"),
        isNull(conversationMessages.deferred),
        isNull(conversationMessages.attempt),
        lt(conversationMessages.createdAt, input.reservedBefore)
      )
    )
    .returning({ id: conversationMessages.id });
  return taken.length > 0;
}

/** Read one held message by id, for the timer that came due on this replica. */
export async function readDeferredOutbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint) {
  const [row] = await database
    .select(heldRowColumns)
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.status, "deferred")
      )
    )
    .limit(1);
  return row;
}

// Being told it is an AI --------------------------------------------------------

/** The verified number on someone's account, for what has to place them with no message in hand. */
export async function phoneOfUser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({
      identity: channelIdentities.phoneE164,
      account: user.phoneNumber,
    })
    .from(user)
    .leftJoin(channelIdentities, eq(channelIdentities.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1);
  return row?.identity ?? row?.account ?? undefined;
}

/**
 * The way someone is reached and their number, to say whose chat a link belongs to, and that chat's
 * market, which decides what a code page's button may open there (decision SXSY4-6).
 */
export async function chatOfUser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({
      channel: channelIdentities.channel,
      phoneE164: channelIdentities.phoneE164,
      market: channelIdentities.market,
    })
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, userId))
    .orderBy(asc(channelIdentities.createdAt))
    .limit(1);
  return row;
}

/**
 * What the deployment says to its operators, the founders, as `agent/lib/proactive/operators.ts`
 * sends it: the proactive prefix and then this part. Those lines are codes and numbers to them as
 * operators (OV23), never said to them as a person, so no lookup of the last thing said lands on
 * one: a question asked just before an alert is still the question being answered (XJ13).
 */
export const operatorKeyPart = "operator:";
export const operatorLinePrefix = `proactive:${operatorKeyPart}`;

/** A row the person was told, and not one of the operators' lines. */
function toldThePerson() {
  return or(
    isNull(conversationMessages.idempotencyKey),
    notLike(conversationMessages.idempotencyKey, `${operatorLinePrefix}%`)
  );
}

/** The key of the last thing we said in this thread, to tell what they are answering. */
export async function lastOutboundKey<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ key: conversationMessages.idempotencyKey })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "out"),
        toldThePerson()
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row?.key ?? undefined;
}

/** The end of the conversation, oldest first: what was said and sent, and no failed attempt. */
export async function conversationEnd<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  limit: number
) {
  const rows = await recentTranscript(database, conversationId, limit);
  return rows.toSorted((one, other) => (one.id < other.id ? -1 : 1));
}

/**
 * The conversation's last lines up to a turn's own message, oldest first, then this turn's own
 * replies after it and what else of ours came after it before their next message, fewer than
 * `limit` lines in all, so its own message stays among the last `limit` (OWN237): what a look back reads, holding the turn's own message however many lines landed
 * after it before it settled. Ending at the conversation's end instead lost the turn's own message
 * once more than `limit` came after it, so the turn read nothing, and the next turn kept its loose
 * end on the next turn's message, where the job it started could not close it. Their newer
 * messages, and our lines of other turns after those, are the next turn's (`linesOfThisTurn`).
 */
export async function conversationThroughTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly limit: number;
    readonly throughId: bigint;
    readonly turnKey: string;
  }
) {
  const columns = {
    id: conversationMessages.id,
    direction: conversationMessages.direction,
    body: conversationMessages.body,
    createdAt: conversationMessages.createdAt,
    idempotencyKey: conversationMessages.idempotencyKey,
  };
  const told = or(
    eq(conversationMessages.direction, "in"),
    eq(conversationMessages.status, "sent")
  );
  const [upTo, after] = await Promise.all([
    database
      .select(columns)
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, input.conversationId),
          lte(conversationMessages.id, input.throughId),
          told
        )
      )
      .orderBy(desc(conversationMessages.id))
      .limit(input.limit),
    database
      .select(columns)
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, input.conversationId),
          gt(conversationMessages.id, input.throughId),
          told
        )
      )
      .orderBy(asc(conversationMessages.id))
      .limit(input.limit * 4),
  ]);
  const next = after.findIndex(({ direction }) => direction === "in");
  const ofTurn = ({
    direction,
    idempotencyKey,
  }: {
    readonly direction: string;
    readonly idempotencyKey: string | null;
  }) =>
    direction !== "in" &&
    idempotencyKey?.startsWith(`${input.turnKey}:`) === true;
  // Fewer lines after it than `limit`, this turn's own replies first, so its own message is always
  // among the last `limit` lines a reader takes.
  const own = after.filter(ofTurn);
  const room = Math.max(0, input.limit - 1 - own.length);
  const before = (next === -1 ? after : after.slice(0, next))
    .filter((row) => !ofTurn(row))
    .slice(0, room);
  const kept = new Set([...before, ...own.slice(0, input.limit - 1)]);
  return withPersonLinesFramed(database, [
    ...upTo.toReversed(),
    ...after.filter((row) => kept.has(row)),
  ]);
}

/** The last thing we said here: what it was keyed as, and its words. */
export async function lastOutboundLine<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      key: conversationMessages.idempotencyKey,
      body: conversationMessages.body,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "out"),
        toldThePerson()
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row;
}

/**
 * The newest message in a conversation, one of theirs or one of ours that went or is going: who
 * said it, and what. A question of ours waits for this to be ours and to ask nothing (XB4).
 */
export async function newestMessageIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      direction: conversationMessages.direction,
      idempotencyKey: conversationMessages.idempotencyKey,
      body: conversationMessages.body,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        or(
          eq(conversationMessages.direction, "in"),
          inArray(conversationMessages.status, ["sent", "sending", "deferred"])
        ),
        toldThePerson()
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row;
}

/** What it takes to decide whether this next message has to say so. */
export async function readNoticeState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      market: conversations.market,
      lastNoticeAt: conversations.lastNoticeAt,
      // Who they are, so a founder's own chat is told as DN1 says and a tester's is not (CBT2).
      channel: conversations.channel,
      externalId: channelIdentities.externalId,
      disclosedAt: channelIdentities.disclosedAt,
      timezone: channelIdentities.timezone,
      timezoneSource: channelIdentities.timezoneSource,
      timezoneUntil: channelIdentities.timezoneUntil,
      country: channelIdentities.country,
    })
    .from(conversations)
    .leftJoin(
      channelIdentities,
      and(
        eq(channelIdentities.channel, conversations.channel),
        eq(channelIdentities.userId, conversations.userId)
      )
    )
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return row;
}

/** They were told. It only ever moves forward, whichever replica says so last. */
/**
 * What went out as their notice never landed, so nothing has told them, and the next thing said
 * has to. Telling someone twice costs a line, and this errs that way (decision V7).
 */
export async function forgetNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  await database
    .update(conversations)
    .set({ lastNoticeAt: null })
    .where(eq(conversations.id, conversationId));
}

export async function recordNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  at: number
) {
  const when = new Date(at);
  await database
    .update(conversations)
    .set({ lastNoticeAt: when })
    .where(
      and(
        eq(conversations.id, conversationId),
        or(
          isNull(conversations.lastNoticeAt),
          lt(conversations.lastNoticeAt, when)
        )
      )
    );
}

/**
 * A line of the turn's own (its key names the turn) that answers nothing: the status line on the
 * way to work, the apology, a reply dropped as stale, and the lines the end of the turn adds itself
 * (noted, declined, its voice note, the spend ceiling's).
 */
const notAnAnswer = /:(?:status|failure|noted|declined|voice|grave)$|:stale:/u;

/**
 * The key a line that answers this turn goes under, so the turn's settlement reads it as answered
 * (`turnDeliveryState`'s `ownAnswer`, decisions XJ8 and PX15): the key as it was, where it already
 * names the turn, or the turn in front of it. A tool that says its own fixed words through
 * `sayIn` (people messaging's, a scam check's) had a key of its call alone, `people:<call>`, which
 * named no turn, so a turn whose tool said everything and whose model added nothing, as told, was
 * told "came back with nothing useful" after it (the founder, 4 December 2026).
 */
export function turnAnswerKey(turnKey: string, key: string) {
  return key.includes(turnKey) ? key : `${turnKey}:${key}`;
}

/** What came of this turn so far, for the end-of-turn decision. */
export async function turnDeliveryState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const rows = await database
    .select({
      status: conversationMessages.status,
      idempotencyKey: conversationMessages.idempotencyKey,
    })
    .from(conversationMessages)
    .where(eq(conversationMessages.turnKey, turnKey));
  // One held back for a provider's wait still counts: it goes when the wait is over.
  const gone = rows.filter(
    (row) => row.status === "sent" || row.status === "deferred"
  );
  // A tool's own answer is one however its key goes on: a statement's figures, a UPI link, a prep
  // brief, a scam check. A turn whose tool answered and whose model added nothing, as the tool's
  // note told it, was answered, and "came back with nothing useful" after it was false (S-03,
  // decision XJ8). A line sent during the turn about something else (an outage notice, a spend
  // window's) names no turn, and answers nothing.
  const ownAnswer = (key: string | null) =>
    key?.includes(turnKey) === true && !notAnAnswer.test(key);
  return {
    delivered: rows.some((row) => row.status === "sent"),
    // An answer, or a question they can answer. A status line on the way to work is not.
    answered: gone.some(
      (row) =>
        row.idempotencyKey?.includes(":reply:") === true ||
        row.idempotencyKey?.includes(":ask:") === true ||
        ownAnswer(row.idempotencyKey)
    ),
    // An answer in so many words, which a question they have answered is not.
    replied: gone.some(
      (row) =>
        row.idempotencyKey?.includes(":reply:") === true ||
        (ownAnswer(row.idempotencyKey) &&
          row.idempotencyKey?.includes(":ask:") !== true)
    ),
    droppedAsStale: rows.some((row) => row.status === "suppressed"),
    // A rights tool told them itself, from our records. See `agent/lib/rights/desk.ts`.
    answeredFromRecord: rows.some(
      (row) => row.idempotencyKey?.includes(":reply:rights-") === true
    ),
    narrationSent: rows.some((row) => row.idempotencyKey?.endsWith(":status")),
    apologized: rows.some((row) => row.idempotencyKey?.endsWith(":failure")),
  };
}

/**
 * Whether anything of this turn's own is on its way to them or has reached them: a row of its being
 * sent, sent, or held for a provider's wait, whatever its key (an answer, a question, a file, a
 * status line), beside the one row `except` names. The "On it" line goes only where nothing is, and
 * looks again once its own row holds the turn's status key (decision SXS2-S2-13).
 */
export async function turnOutboundUnderway<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  turnKey: string,
  except?: bigint
) {
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.turnKey, turnKey),
        eq(conversationMessages.direction, "out"),
        inArray(conversationMessages.status, ["sending", "sent", "deferred"]),
        except === undefined ? undefined : ne(conversationMessages.id, except)
      )
    )
    .limit(1);
  return row !== undefined;
}

/** Whether something from this turn is still waiting on a provider's say. */
export async function turnHasHeldBack<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.turnKey, turnKey),
        eq(conversationMessages.status, "deferred")
      )
    )
    .limit(1);
  return row !== undefined;
}

// Recovery --------------------------------------------------------------------

/**
 * Conversations with a message nobody is answering: never claimed, or claimed by a
 * process that died before it dispatched. They wait this long first, because a handler
 * that is alive is normally done in under a second.
 */
export async function listStrandedConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly olderThanMs: number;
    readonly limit: number;
    readonly now: number;
  }
) {
  const cutoff = new Date(input.now - input.olderThanMs);
  const leaseCutoff = new Date(input.now - claimLeaseMs);
  return database
    .select({
      conversationId: conversations.id,
      channel: conversations.channel,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
      userId: conversations.userId,
      market: conversations.market,
      throughId: max(conversationMessages.id),
    })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversationMessages.direction, "in"),
        lt(conversationMessages.createdAt, cutoff),
        or(
          isNull(conversationMessages.claimKey),
          and(
            isNull(conversationMessages.dispatchedAt),
            lt(conversationMessages.claimedAt, leaseCutoff)
          )
        )
      )
    )
    .groupBy(conversations.id)
    .limit(input.limit);
}

/** Who a conversation belongs to on its channel, for a turn with no webhook in hand. */
export async function findIdentityForConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  userId: string
) {
  const [row] = await database
    .select()
    .from(channelIdentities)
    .where(
      and(
        eq(channelIdentities.channel, channel),
        eq(channelIdentities.userId, userId)
      )
    )
    .limit(1);
  return row;
}

/** What it takes to say what time it is for the person behind a conversation. */
export async function zoneFactsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      timezone: channelIdentities.timezone,
      timezoneSource: channelIdentities.timezoneSource,
      timezoneUntil: channelIdentities.timezoneUntil,
      phoneE164: channelIdentities.phoneE164,
      country: channelIdentities.country,
    })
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
  return row;
}

/** They said where they are, or a channel did. It stands until they say otherwise or `until`. */
export async function recordStatedZone<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly zone: string;
    readonly until?: Date | undefined;
  }
) {
  await database
    .update(channelIdentities)
    .set({
      timezone: input.zone,
      timezoneSource: "stated",
      timezoneUntil: input.until ?? null,
    })
    .where(
      sql`(${channelIdentities.channel}, ${channelIdentities.userId}) IN (SELECT ${conversations.channel}, ${conversations.userId} FROM ${conversations} WHERE ${conversations.id} = ${input.conversationId})`
    );
}

/** The stage a turn stands at once it has asked someone something. */
export const askedStage = "asked";

/** Whether the last thing a turn did was ask a person, which is not going quiet. */
function isWaitingOnAnswer(stages: Readonly<Record<string, number>>) {
  const asked = stages[askedStage];
  return asked !== undefined && asked >= Math.max(...Object.values(stages));
}

/** Turns that were dispatched and have gone quiet, with what it takes to reach them. */
export async function listSilentTurns<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly noProgressMs: number;
    /** How long a person gets to answer a question, before nobody is waiting any more. */
    readonly noAnswerMs: number;
    readonly limit: number;
    readonly now: number;
  }
) {
  const cutoff = new Date(input.now - input.noProgressMs);
  // Long work keeps writing stage times. Only a turn that stopped doing so has gone quiet,
  // and a turn waiting on a person's answer has not stopped: it is their turn. The test is
  // here in SQL, before the page is cut, so turns still working or waiting never fill a page
  // and keep a quiet one from being reached (cold audit 133). A stage time that is not a number
  // is not a stage time; a turn with none has its last stage at 0, as `isWaitingOnAnswer` reads.
  const lastAt = sql`(SELECT coalesce(max((s.value)::text::numeric), 0) FROM jsonb_each(${conversationTurns.stages}) s WHERE jsonb_typeof(s.value) = 'number')`;
  const asked = sql`(CASE WHEN jsonb_typeof(${conversationTurns.stages} -> ${askedStage}) = 'number' THEN (${conversationTurns.stages} ->> ${askedStage})::numeric END)`;
  const patience = sql`(CASE WHEN ${asked} >= ${lastAt} THEN ${input.noAnswerMs}::numeric ELSE ${input.noProgressMs}::numeric END)`;
  // When the newest other turn of the same conversation was dispatched (W12): a message that came
  // in while this one ran steered the session under a key of its own and answers these words too,
  // so a quiet turn behind it was taken over, not broken. A later turn that ran no model answered
  // nothing of it, and a stage that is not a number is none.
  const laterDispatched = sql<
    string | number | null
  >`(SELECT max((later.stages ->> 'dispatched')::numeric) FROM ${conversationTurns} later WHERE later.conversation_id = ${conversationTurns.conversationId} AND later.turn_key <> ${conversationTurns.turnKey} AND later.outcome IS DISTINCT FROM ${quietOutcome} AND jsonb_typeof(later.stages -> 'dispatched') = 'number')`;
  const rows = await database
    .select({
      turnKey: conversationTurns.turnKey,
      conversationId: conversationTurns.conversationId,
      market: conversationTurns.market,
      stages: conversationTurns.stages,
      laterDispatchedAt: laterDispatched,
      channel: conversations.channel,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
      userId: conversations.userId,
    })
    .from(conversationTurns)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationTurns.conversationId)
    )
    .where(
      and(
        isNull(conversationTurns.outcome),
        lt(conversationTurns.createdAt, cutoff),
        sql`${lastAt} <= ${input.now}::numeric - ${patience}`
      )
    )
    // The oldest first, so a page is always the ones that have waited longest.
    .orderBy(conversationTurns.createdAt, conversationTurns.turnKey)
    .limit(input.limit);
  return rows.map(({ laterDispatchedAt, ...row }) =>
    Object.assign(row, {
      waitingOnAnswer: isWaitingOnAnswer(row.stages),
      laterDispatchedAt:
        laterDispatchedAt === null ? undefined : Number(laterDispatchedAt),
    })
  );
}

/**
 * Whether the session here cannot go on: the last turn was given up on, or the vendor
 * refused what it was sent. The framework sends a session's files on every call, so a
 * refusal comes round again on every later turn until that session is gone.
 */
export async function lastTurnEndedTheSession<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    /** The turn asking, whose own row is on record by now and says nothing yet. */
    readonly turnKey: string;
  }
) {
  const [row] = await database
    .select({
      outcome: conversationTurns.outcome,
      tags: conversationTurns.tags,
    })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        sql`${conversationTurns.turnKey} <> ${input.turnKey}`,
        // A turn that ran no model says nothing about the session behind it.
        sql`${conversationTurns.outcome} IS DISTINCT FROM ${quietOutcome}`
      )
    )
    .orderBy(desc(conversationTurns.createdAt))
    .limit(1);
  return (
    row?.outcome === "abandoned" ||
    row?.tags.vendor_refused !== undefined ||
    // Retired on schedule, because its first words had reached their time.
    row?.tags.session_retired !== undefined
  );
}

/**
 * Whether a session sits live at a conversation: a turn that ran a model is there, and the newest
 * such did not end its session (`lastTurnEndedTheSession`). A chat no turn ever ran in holds none, so
 * a forget never counts it as one (MEM-FORGET-EDGES).
 */
export async function sessionLiveAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [turn] = await database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, conversationId),
        sql`${conversationTurns.outcome} IS DISTINCT FROM ${quietOutcome}`
      )
    )
    .limit(1);
  return (
    turn !== undefined &&
    !(await lastTurnEndedTheSession(database, { conversationId, turnKey: "" }))
  );
}

// What a turn has read ------------------------------------------------------------

/**
 * On a turn's row: nothing older than this turn is in the session's context any more. Set
 * when a new session starts, and when a compaction has gone past what is older.
 */
const contextFloorTag = "context_floor";

/**
 * The framework keeps at most this many messages word for word through a compaction
 * (`recentWindowSize` in Eve 1.0.0-rc.8, as in rc.1), and a turn that reached a session is at least
 * one message. So a turn this many back from the newest is the oldest that can still be there.
 */
const keptThroughCompaction = 10;

/** A turn a session can still be holding the words of: none older than the newest floor. */
function isInContext(conversationId: string) {
  return and(
    eq(conversationTurns.conversationId, conversationId),
    sql`${conversationTurns.createdAt} >= coalesce((SELECT max(floor.created_at) FROM conversation_turns floor WHERE floor.conversation_id = ${conversationId} AND floor.tags->>${sql.raw(`'${contextFloorTag}'`)} IS NOT NULL), '-infinity'::timestamptz)`
  );
}

/** Tags on the turns whose words a session can still be holding: what they read, and which hosts are vouched for. */
export async function turnTagsInContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  return database
    .select({ tags: conversationTurns.tags })
    .from(conversationTurns)
    .where(isInContext(conversationId));
}

/**
 * The turn a background job was started from, where what its worker found is written so it
 * outlives the worker's process (decision R3BY1). Undefined where the task is gone or has none.
 */
export async function originTurnOfWork<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, taskId: string) {
  const [row] = await database
    .select({ turnKey: backgroundTasks.originTurnKey })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, taskId))
    .limit(1);
  return row?.turnKey ?? undefined;
}

/**
 * Tags a background job's worker holds as its session's (decision R3BY1): its task's own first
 * turn, which holds what the worker itself found, and the turns its conversation's session can
 * still be holding, whose words its assignment may carry, as its taint does (FC6). Undefined where
 * the task is gone.
 */
export async function turnTagsForWork<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, taskId: string) {
  const [task] = await database
    .select({
      conversationId: backgroundTasks.conversationId,
      originTurnKey: backgroundTasks.originTurnKey,
    })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, taskId))
    .limit(1);
  if (!task) return undefined;
  const inContext = isInContext(task.conversationId);
  return database
    .select({ tags: conversationTurns.tags })
    .from(conversationTurns)
    .where(
      task.originTurnKey === null
        ? inContext
        : or(
            and(
              eq(conversationTurns.conversationId, task.conversationId),
              eq(conversationTurns.turnKey, task.originTurnKey)
            ),
            inContext
          )
    );
}

/** How many messages a question about a session reads back. A session compacts well before this. */
const bodiesInContextLimit = 400;

/** What someone sent in the turns a session can still be holding, oldest first. */
export async function bodiesInContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "in"),
        inArray(
          conversationMessages.claimKey,
          database
            .select({ turnKey: conversationTurns.turnKey })
            .from(conversationTurns)
            .where(isInContext(conversationId))
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(bodiesInContextLimit);
  return rows.map((row) => row.body).toReversed();
}

/** How far back a question about what someone typed reads, before it counts as asked. */
const transcriptLimit = 300;

/**
 * What someone sent in this conversation however long ago, within what is kept, oldest first. A
 * value they typed is theirs whether or not a session still holds it, so this is for what a
 * session cannot show. Reading it never says anything about what a session has read.
 */
export async function bodiesOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(transcriptLimit);
  return rows.map((row) => row.body).toReversed();
}

/**
 * What their own records say about them: the number they proved, their personal info, and the name
 * they go by on this channel, which they typed at sign-up, set on their own account or told us
 * (BST5: a note a model wrote about them, with that name in it, was asked about as not theirs).
 */
export async function recordsOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [owner] = await database
    .select({
      userId: conversations.userId,
      phoneE164: channelIdentities.phoneE164,
      callName: channelProfiles.callName,
    })
    .from(conversations)
    .leftJoin(
      channelIdentities,
      and(
        eq(channelIdentities.channel, conversations.channel),
        eq(channelIdentities.userId, conversations.userId)
      )
    )
    .leftJoin(
      channelProfiles,
      and(
        eq(channelProfiles.channel, channelIdentities.channel),
        eq(channelProfiles.externalId, channelIdentities.externalId)
      )
    )
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (!owner) return [];
  const { workspaceId } = accessScopeForUser(`better-auth:${owner.userId}`);
  const [profile] = await database
    .select({
      email: userProfiles.email,
      phone: userProfiles.phone,
      firstName: userProfiles.firstName,
      lastName: userProfiles.lastName,
      addressLine1: userProfiles.addressLine1,
      addressLine2: userProfiles.addressLine2,
      city: userProfiles.city,
      region: userProfiles.region,
      postalCode: userProfiles.postalCode,
    })
    .from(userProfiles)
    .where(eq(userProfiles.workspaceId, workspaceId))
    .limit(1);
  return [
    owner.phoneE164,
    owner.callName,
    ...Object.values(profile ?? {}),
  ].filter((value): value is string => value !== null && value !== "");
}

/**
 * A new session has started here, so nothing already finished is in it. Anything not settled
 * can still have reached it, because two messages at once can arrive in either order, so
 * the line is drawn at the oldest of those. Being wrong here costs a question. `floorTags` go on
 * the same row in the same statement, so what is said about the line cannot be lost apart from it.
 */
export async function markSessionStarted<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly floorTags?: Readonly<Record<string, string>>;
  }
) {
  const [oldestOpen] = await database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        isNull(conversationTurns.outcome)
      )
    )
    .orderBy(conversationTurns.createdAt)
    .limit(1);
  await recordTurnProgress(database, oldestOpen?.turnKey ?? input.turnKey, {
    tags: { ...input.floorTags, [contextFloorTag]: "1" },
  });
}

/**
 * A compaction finished at this moment, so whatever is older than it can have kept word for
 * word is gone from the session. With too few turns to say that of anything, nothing moves.
 */
export async function markCompactedPast<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly at: Date }
) {
  const [oldestKept] = await database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        lte(conversationTurns.createdAt, input.at),
        // Only what reached a session. One that never did would use up a place in the count.
        sql`${conversationTurns.stages}->>'accepted' IS NOT NULL`
      )
    )
    .orderBy(desc(conversationTurns.createdAt))
    .limit(1)
    .offset(keptThroughCompaction - 1);
  if (!oldestKept) return;
  await recordTurnProgress(database, oldestKept.turnKey, {
    tags: { [contextFloorTag]: "1" },
  });
}

/** The provider's name for one of their messages, to put something on it later. */
export async function providerIdOfInbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, inboundId: bigint) {
  const [row] = await database
    .select({ providerMessageId: conversationMessages.providerMessageId })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, inboundId))
    .limit(1);
  return row?.providerMessageId ?? undefined;
}

/** The messages one burst was made of, in order, as the provider knows them. */
export async function providerIdsOfTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const rows = await database
    .select({ id: conversationMessages.providerMessageId })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.claimKey, turnKey),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(asc(conversationMessages.id));
  return rows.map(({ id }) => id ?? undefined);
}

/** What someone sent in one burst, to tell what they said from what they passed on. */
export async function bodiesOfTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const rows = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.claimKey, turnKey),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(conversationMessages.id);
  return rows.map((row) => row.body);
}

/**
 * What this conversation's earlier turns said under their own status keys (`<turn>:status`: the
 * "On it" line, the still-working line), newest first, at most `limit`, beside the turn `except`
 * names: what the "On it" line steps past, so it rotates (OIR2). Only what went or is going counts.
 */
export async function statusLinesOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly except: string;
    readonly limit: number;
  }
) {
  const rows = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        like(conversationMessages.idempotencyKey, "%:status"),
        ne(conversationMessages.idempotencyKey, `${input.except}:status`),
        inArray(conversationMessages.status, ["sending", "sent", "deferred"])
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(input.limit);
  return rows.map((row) => row.body);
}

/**
 * Which of these messages of theirs in this conversation are still on record, by our ids: a kept
 * file whose message a forget took is never picked for a job (SF7).
 */
export async function inboundStillHeld<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly ids: readonly bigint[] }
): Promise<ReadonlySet<string>> {
  if (input.ids.length === 0) return new Set();
  const rows = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        inArray(conversationMessages.id, [...input.ids])
      )
    );
  return new Set(rows.map(({ id }) => String(id)));
}

/** Whether someone sent a document in this turn: a file a worker cannot see (RC1). */
export async function turnHasDocument<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const rows = await database
    .select({ attachments: conversationMessages.attachments })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.claimKey, turnKey),
        eq(conversationMessages.direction, "in")
      )
    );
  return rows.some((row) =>
    row.attachments.some(({ kind }) => kind === "document")
  );
}

/** How far back an open turn can still be one a steer folded into this one. */
const steeredWindowMs = 10 * 60_000;

/**
 * What someone sent in this turn and in every earlier one it answers. A message that lands while
 * a turn runs steers it under a key of its own, and the turns it folded into stay open until this
 * one settles, so the whole burst is this turn and the open ones that started just before it.
 */
export async function bodiesOfSteeredTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  return (await steeredBurstOf(database, input)).map(({ body }) => body);
}

/**
 * The same burst, each message with our id and the provider's, in the order they came: what a job
 * started or changed in this turn can answer (SXS2-P1-1). A message a steer folded in counts as the
 * turn's own does, so a job started under "what's 17% of 2,340?" for the comparison sent just before
 * it can say it answers the comparison. Each says which turn claimed it, since `about_message` and
 * a thread mark count the claiming turn's own messages alone, as `burstNote` listed them
 * (SXS2-P1-10).
 */
export async function steeredBurstOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  const started = database
    .select({ createdAt: conversationTurns.createdAt })
    .from(conversationTurns)
    .where(eq(conversationTurns.turnKey, input.turnKey));
  const folded = database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        isNull(conversationTurns.outcome),
        sql`${conversationTurns.createdAt} <= (${started})`,
        sql`${conversationTurns.createdAt} >= (${started}) - make_interval(secs => ${steeredWindowMs / 1000})`
      )
    );
  const rows = await database
    .select({
      id: conversationMessages.id,
      providerMessageId: conversationMessages.providerMessageId,
      body: conversationMessages.body,
      attachments: conversationMessages.attachments,
      claimKey: conversationMessages.claimKey,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        or(
          eq(conversationMessages.claimKey, input.turnKey),
          inArray(conversationMessages.claimKey, folded)
        )
      )
    )
    .orderBy(conversationMessages.id);
  return rows.map((row) => ({
    id: String(row.id),
    providerMessageId: row.providerMessageId ?? undefined,
    body: row.body,
    hasFiles: row.attachments.length > 0,
    /** The turn that claimed it: this one, or an open one it folded in. */
    claimKey: row.claimKey ?? undefined,
  }));
}

/** Ids as our rows hold them, the ones that are not one dropped. */
function rowIdsOf(ids: readonly string[]) {
  return ids.flatMap((id) => (/^\d{1,20}$/u.test(id) ? [BigInt(id)] : []));
}

/**
 * Their messages a job answers, by the ids its record holds (SXS2-P1-1), in the order they came:
 * the ones still on record in this conversation, each with the provider's id and its words. A
 * forget that took one leaves it out, and an id of another conversation reads as none.
 */
export async function inboundOfIds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly ids: readonly string[] }
) {
  const ids = rowIdsOf(input.ids);
  if (ids.length === 0) return [];
  const rows = await database
    .select({
      id: conversationMessages.id,
      providerMessageId: conversationMessages.providerMessageId,
      body: conversationMessages.body,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        inArray(conversationMessages.id, ids)
      )
    )
    .orderBy(asc(conversationMessages.id));
  return rows.map((row) => ({
    id: String(row.id),
    providerMessageId: row.providerMessageId ?? undefined,
    body: row.body,
  }));
}

/**
 * How many of their newest messages the other-turn guard reads (SXS2-P1-6). What reaches a job's
 * words is its request's window, a day at most, and a long chat's older messages cannot.
 */
const otherInboundRead = 1000;

/**
 * The words of every other stored message of theirs in this conversation, newest first: each one
 * a job's record does not hold, for the guard that keeps another turn's words off what it makes.
 */
export async function otherInboundBodies<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly except: readonly string[] }
) {
  const except = rowIdsOf(input.except);
  const rows = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        except.length === 0
          ? undefined
          : notInArray(conversationMessages.id, except)
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(otherInboundRead);
  return rows.map((row) => row.body);
}

/** How far back a message can still be one that a job starting now answers, on the clock alone. */
const askedBeforeWindowMs = 30 * 60_000;
/**
 * How long a question of ours stays open for their answer: as long as a turn waiting on one is
 * kept (`unansweredAfterMs` in the sweep). A chain of questions and answers reaches back this far.
 */
const questionKeptMs = 24 * 60 * 60_000;

/**
 * A reply of ours that asked them something, which their next message answers: one a turn asked
 * with (`askInThread`, keyed `:ask:`), or one whose words ask (`asksSomething`).
 */
const ourReplyAsks = (row: {
  readonly body: string;
  readonly idempotencyKey: string | null;
}) => row.idempotencyKey?.includes(":ask:") === true || asksSomething(row.body);

/**
 * What someone sent that a job starting in this turn answers: this turn and every turn it folded
 * in, and, before them, every message of theirs since the last job in this conversation began,
 * within half an hour, and further back for as long as each of our replies between asked them
 * something. A question asked before a job settles the turn that asked it, and the answer is what
 * starts the job, so the job answers both: "compare rates at clar-banks.example", then "which
 * country?", then "norway", however long they took to answer, while the question is kept. What
 * the caller makes of each body is its own business: a voice note, a forward and a quote still
 * vouch for nothing (`typedHostsOf`).
 */
export async function bodiesBeforeTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  return (await askedBeforeTask(database, input)).map(({ body }) => body);
}

/**
 * The same messages, in the order they came, each with our id and the provider's, the names of the
 * files it carried, the turn that claimed it, and whether it is one of the `burst`, this turn's or
 * an open one's it folded in. The rest came before them: one a question of ours carried on to them
 * ("compare rates at clar-banks.example", then "which country?", then "norway"), or what they told
 * us since the last job, asking nothing, as context the job may need. A job's record is read off
 * these as it starts (SXS2-P1-11, SXS2-P1-12).
 */
export async function askedBeforeTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  const started = database
    .select({ createdAt: conversationTurns.createdAt })
    .from(conversationTurns)
    .where(eq(conversationTurns.turnKey, input.turnKey));
  const folded = database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        isNull(conversationTurns.outcome),
        sql`${conversationTurns.createdAt} <= (${started})`,
        sql`${conversationTurns.createdAt} >= (${started}) - make_interval(secs => ${steeredWindowMs / 1000})`
      )
    );
  const lastTask = database
    .select({ createdAt: max(backgroundTasks.createdAt) })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.conversationId, input.conversationId));
  const ours = or(
    eq(conversationMessages.claimKey, input.turnKey),
    inArray(conversationMessages.claimKey, folded)
  );
  const rows = await database
    .select({
      id: conversationMessages.id,
      providerMessageId: conversationMessages.providerMessageId,
      attachments: conversationMessages.attachments,
      claimKey: conversationMessages.claimKey,
      body: conversationMessages.body,
      direction: conversationMessages.direction,
      createdAt: conversationMessages.createdAt,
      idempotencyKey: conversationMessages.idempotencyKey,
      ours: sql<boolean>`coalesce(${ours}, false)`,
      recent: sql<boolean>`coalesce(${conversationMessages.createdAt} >= (${started}) - make_interval(secs => ${askedBeforeWindowMs / 1000}), false)`,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        or(
          and(eq(conversationMessages.direction, "in"), ours),
          and(
            sql`${conversationMessages.createdAt} <= (${started})`,
            sql`${conversationMessages.createdAt} >= (${started}) - make_interval(secs => ${questionKeptMs / 1000})`,
            sql`${conversationMessages.createdAt} > coalesce((${lastTask}), '-infinity'::timestamptz)`
          )
        )
      )
    )
    .orderBy(conversationMessages.id);
  // An ask of theirs that a reply of ours already answered, asking nothing back, is settled: the
  // next job does not answer it again unless this turn claims it, or a question of ours carries
  // the chain past it (below). What they told us, asking nothing, stays: it is context the
  // job may need. A "what's 17% of 2,340?", answered while a bank comparison ran,
  // went into the follow-up job's request (W14, decision KJ4).
  const answered = (at: number) => {
    if (!asksSomething(rows[at]?.body ?? "")) return false;
    const after = rows.slice(at + 1);
    const nextIn = after.findIndex((row) => row.direction === "in");
    const replies = (nextIn === -1 ? after : after.slice(0, nextIn)).filter(
      (row) => row.direction === "out"
    );
    return replies.length > 0 && !replies.some(ourReplyAsks);
  };
  // A message of theirs that a job already answers, the one that started it or a change that
  // joined it, belongs to that job and is no part of another's ask, unless this turn claims it
  // (RPL3: S05's "actually just 3 banks, and add Wise and Payoneer" was asked again of S06's job).
  const heldByAJob = new Set(
    (
      await database
        .select({ ids: backgroundTasks.ownMessageIds })
        .from(backgroundTasks)
        .where(
          and(
            eq(backgroundTasks.conversationId, input.conversationId),
            sql`${backgroundTasks.createdAt} >= (${started}) - make_interval(secs => ${questionKeptMs / 1000})`
          )
        )
    ).flatMap(({ ids }) => ids)
  );
  const kept = new Set(
    rows.filter(
      (row, at) =>
        row.direction === "in" &&
        (row.ours ||
          (row.recent && !answered(at) && !heldByAJob.has(String(row.id))))
    )
  );
  // Back from the earliest message of this turn: theirs, for as long as the reply of ours that
  // came after each one asked them something. A question of theirs that we answered without
  // asking anything back is an aside: it neither opens nor closes the chain, and is kept only if
  // the chain goes on past it ("which country?", "is norway in the EU?", "No.", "norway").
  const firstOurs = Math.min(
    ...rows
      .filter((row) => row.ours && row.direction === "in")
      .map((row) => row.createdAt.getTime())
  );
  const earlier = rows
    .filter((row) => !row.ours && row.createdAt.getTime() <= firstOurs)
    .toReversed();
  let open = false;
  let asked: boolean | undefined;
  let asides: (typeof rows)[number][] = [];
  for (const row of earlier) {
    if (row.direction === "out") {
      asked = (asked ?? false) || ourReplyAsks(row);
      continue;
    }
    // A message a job already answers ends the chain: what came before it was that job's.
    if (heldByAJob.has(String(row.id))) break;
    const answeredAside = asked === false && asksSomething(row.body);
    if (asked !== undefined) {
      open = asked;
      asked = undefined;
    }
    if (answeredAside) {
      asides.push(row);
      continue;
    }
    if (!open) break;
    for (const aside of asides) kept.add(aside);
    asides = [];
    kept.add(row);
  }
  return rows
    .filter((row) => kept.has(row))
    .map((row) => ({
      id: String(row.id),
      providerMessageId: row.providerMessageId ?? undefined,
      body: row.body,
      hasFiles: row.attachments.length > 0,
      fileNames: row.attachments.flatMap(({ name }) =>
        name === undefined ? [] : [name]
      ),
      claimKey: row.claimKey ?? undefined,
      burst: row.ours,
    }));
}

/**
 * The job of theirs this turn may follow up (W14, decision KJ4): the last job begun in this
 * conversation before the turn started, within the day a question of ours is kept, with the
 * request it answered and the hosts that request vouched. A worker is not a job of its own. Whether
 * the turn follows it up is the caller's to read; this only finds it.
 */
export async function jobBeforeTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  const started = database
    .select({ createdAt: conversationTurns.createdAt })
    .from(conversationTurns)
    .where(eq(conversationTurns.turnKey, input.turnKey));
  const [row] = await database
    .select({
      id: backgroundTasks.id,
      label: backgroundTasks.label,
      request: backgroundTasks.request,
      // Its words by their pieces, which a follow-up carries (registry batch 7b, PRG239).
      asked: backgroundTasks.asked,
      vouchedHosts: backgroundTasks.vouchedHosts,
      // Its own messages, by id, which a follow-up's record keeps after its own (SXS2-P1-3), and
      // what it was told before them (SXS2-P1-11).
      ownMessageIds: backgroundTasks.ownMessageIds,
      contextMessageIds: backgroundTasks.contextMessageIds,
    })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.conversationId, input.conversationId),
        isNull(backgroundTasks.parentId),
        sql`${backgroundTasks.createdAt} <= (${started})`,
        sql`${backgroundTasks.createdAt} >= (${started}) - make_interval(secs => ${questionKeptMs / 1000})`
      )
    )
    .orderBy(desc(backgroundTasks.createdAt))
    .limit(1);
  return row;
}

// Turn timing -----------------------------------------------------------------

export async function openConversationTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly turnKey: string;
    readonly conversationId: string;
    readonly market: string;
    readonly stages: Readonly<Record<string, number>>;
    readonly tags: Readonly<Record<string, string>>;
  }
) {
  await database
    .insert(conversationTurns)
    .values({
      turnKey: input.turnKey,
      conversationId: input.conversationId,
      market: input.market,
      stages: { ...input.stages },
      tags: { ...input.tags },
    })
    .onConflictDoNothing({ target: conversationTurns.turnKey });
}

/**
 * Merge stage times and tags in one statement, so concurrent writers cannot lose one. Says how
 * many rows it changed: none means the turn has no row, and a label written there would be lost
 * (decision LA2).
 */
export async function recordTurnProgress<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  turnKey: string,
  progress: {
    readonly stages?: Readonly<Record<string, number>>;
    readonly tags?: Readonly<Record<string, string>>;
    /**
     * Marks only the first write keeps, such as when a turn's first bubble landed (SPEED-CERT):
     * one already on the row wins, whichever write got there first.
     */
    readonly firstStages?: Readonly<Record<string, number>>;
    readonly firstTags?: Readonly<Record<string, string>>;
  }
) {
  const changed = await database
    .update(conversationTurns)
    .set({
      stages: sql`${JSON.stringify(progress.firstStages ?? {})}::jsonb || ${conversationTurns.stages} || ${JSON.stringify(progress.stages ?? {})}::jsonb`,
      tags: sql`${JSON.stringify(progress.firstTags ?? {})}::jsonb || ${conversationTurns.tags} || ${JSON.stringify(progress.tags ?? {})}::jsonb`,
    })
    .where(eq(conversationTurns.turnKey, turnKey))
    .returning({ turnKey: conversationTurns.turnKey });
  return changed.length;
}

/**
 * One tag set on a turn of this conversation only where the turn has `holds` and not yet `claim`,
 * in one conditional write, so of two such writes at once only one lands: the row's lock makes the
 * second read the first's tag and change nothing (MX3). True where this write was the one.
 */
export async function claimTurnTag<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly turnKey: string;
    readonly conversationId: string;
    readonly holds: string;
    readonly claim: string;
    readonly value: string;
  }
) {
  const claimed = await database
    .update(conversationTurns)
    .set({
      tags: sql`${conversationTurns.tags} || ${JSON.stringify({ [input.claim]: input.value })}::jsonb`,
    })
    .where(
      and(
        eq(conversationTurns.turnKey, input.turnKey),
        eq(conversationTurns.conversationId, input.conversationId),
        sql`${conversationTurns.tags} ->> ${input.holds} is not null`,
        sql`${conversationTurns.tags} ->> ${input.claim} is null`
      )
    )
    .returning({ turnKey: conversationTurns.turnKey });
  return claimed.length === 1;
}

/** End a turn, and any earlier one a steering message folded into it. Says which those were. */
export async function settleConversationTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly turnKey: string;
    readonly conversationId: string;
    readonly outcome: string;
    readonly errorCode?: string | undefined;
    readonly settledAt: number;
    /**
     * This turn only (W12): a quiet turn a later one took over is settled behind it, and the later
     * one, still answering, is not an earlier turn it folded into.
     */
    readonly alone?: boolean | undefined;
  }
) {
  await database
    .update(conversationTurns)
    .set({
      outcome: input.outcome,
      errorCode: input.errorCode,
      stages: sql`${conversationTurns.stages} || ${JSON.stringify({ settled: input.settledAt })}::jsonb`,
    })
    .where(eq(conversationTurns.turnKey, input.turnKey));
  if (input.alone === true) return [];
  return database
    .update(conversationTurns)
    .set({ outcome: "superseded" })
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        isNull(conversationTurns.outcome),
        sql`${conversationTurns.turnKey} <> ${input.turnKey}`
      )
    )
    .returning({
      turnKey: conversationTurns.turnKey,
      tags: conversationTurns.tags,
    });
}

export async function recordConversationTurnError<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  turnKey: string,
  errorCode: string
) {
  await database
    .update(conversationTurns)
    .set({ errorCode })
    .where(eq(conversationTurns.turnKey, turnKey));
}

/**
 * One more tool call the route model's stream named badly on this turn (TOOL-TURN-COUNTS, IN16):
 * counted in one statement, so two calls at once cannot lose one, and only once the turn's row
 * exists. A count and a closed code, never the call's name or its input.
 */
export async function countTurnToolFault<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  turnKey: string,
  fault: ToolCallFault
) {
  const column =
    fault === "unknown_name"
      ? turnToolCounts.unknownName
      : turnToolCounts.invalidInput;
  const key = fault === "unknown_name" ? "unknownName" : "invalidInput";
  await database
    .insert(turnToolCounts)
    .values({ turnKey, [key]: 1 })
    .onConflictDoUpdate({
      target: turnToolCounts.turnKey,
      set: { [key]: sql`${column} + 1`, updatedAt: new Date() },
    });
}

/**
 * A settled turn's tool counts (TOOL-TURN-COUNTS, IN16). The faults the stream counted on the way
 * are kept: what the turn knows at its end is added to them, never put in their place.
 */
export async function recordTurnToolCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  turnKey: string,
  counts: TurnToolCounts
) {
  const settled = {
    path: counts.path ?? null,
    modelCalls: counts.modelCalls,
    toolCalls: counts.toolCalls,
    familiesOffered: counts.familiesOffered,
    familiesCalled: counts.familiesCalled,
    notGranted: counts.notGranted,
    parked: counts.parked,
    largestResult: counts.largestResult ?? null,
    connections: counts.connections ?? null,
    capHit: counts.capHit,
    rerunWithTools: counts.rerunWithTools,
  };
  await database
    .insert(turnToolCounts)
    .values({
      turnKey,
      ...settled,
      invalidInput: counts.invalidInput,
      unknownName: counts.unknownName,
    })
    .onConflictDoUpdate({
      target: turnToolCounts.turnKey,
      set: {
        ...settled,
        invalidInput: sql`${turnToolCounts.invalidInput} + ${counts.invalidInput}`,
        unknownName: sql`${turnToolCounts.unknownName} + ${counts.unknownName}`,
        updatedAt: new Date(),
      },
    });
}

/** A turn's tool counts, as kept. Undefined for a turn that has none. */
export async function readTurnToolCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const [row] = await database
    .select()
    .from(turnToolCounts)
    .where(eq(turnToolCounts.turnKey, turnKey))
    .limit(1);
  return row;
}

export async function readConversationTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  const [row] = await database
    .select()
    .from(conversationTurns)
    .where(eq(conversationTurns.turnKey, turnKey))
    .limit(1);
  return row;
}

// What an adapter may ask ---------------------------------------------------------

const activityWindowMs = 24 * 60 * 60 * 1000;

const epochMs = (value: string | number | null) =>
  value === null ? undefined : Number(value);

/**
 * What our own records say about a conversation. Any replica can ask, which is how one
 * that started a typing signal learns that another one ended the turn. Undefined means
 * no conversation here yet.
 */
export async function readConversationActivity<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly providerConversationId: string;
    readonly now: number;
  }
) {
  const since = new Date(input.now - activityWindowMs).toISOString();
  const [row] = await database
    .select({
      lastOutboundAt: sql<
        string | number | null
      >`(SELECT extract(epoch FROM max(message.created_at)) * 1000 FROM conversation_messages message WHERE message.conversation_id = conversations.id AND message.direction = 'out' AND message.status = 'sent')`,
      inboundLastDay: sql<
        string | number
      >`(SELECT count(*) FROM conversation_messages message WHERE message.conversation_id = conversations.id AND message.direction = 'in' AND message.created_at > ${since}::timestamptz)`,
      outboundLastDay: sql<
        string | number
      >`(SELECT count(*) FROM conversation_messages message WHERE message.conversation_id = conversations.id AND message.direction = 'out' AND message.status = 'sent' AND message.created_at > ${since}::timestamptz)`,
      turnOpen: sql<boolean>`EXISTS (SELECT 1 FROM conversation_turns turn WHERE turn.conversation_id = conversations.id AND turn.outcome IS NULL)`,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.channel, input.channel),
        eq(conversations.providerConversationId, input.providerConversationId)
      )
    )
    .limit(1);
  if (!row) return undefined;
  return {
    lastOutboundAt: epochMs(row.lastOutboundAt),
    inboundLastDay: Number(row.inboundLastDay),
    outboundLastDay: Number(row.outboundLastDay),
    turnOpen: row.turnOpen,
  };
}

/**
 * Whether a turn is open in this conversation now, as `readConversationActivity` reads it: a line
 * held because it read one open looks again once its hold is written (SXR37).
 */
export async function turnOpenIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [open] = await database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, conversationId),
        isNull(conversationTurns.outcome)
      )
    )
    .limit(1);
  return open !== undefined;
}

// Signals ---------------------------------------------------------------------------

/** One of our messages, found by the id the provider gave it. */
export async function findOutboundByProviderId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    /** The chat it was in, or "" where the provider's event did not say. */
    readonly providerConversationId: string;
    readonly providerMessageId: string;
    /**
     * Only for a "never landed" report, which acts on our own line and answers nobody: with no
     * chat named (Linq can leave out `chat_id`), the message id alone on that channel, and only
     * where one line holds it (cold audit 168). Anything a person sent (a reply, a reaction, a
     * tap) still has to come from the chat the line went to.
     */
    readonly byIdWhenNoChat?: boolean;
  }
) {
  const unnamed =
    input.byIdWhenNoChat === true && input.providerConversationId === "";
  const rows = await database
    .select({
      id: conversationMessages.id,
      conversationId: conversationMessages.conversationId,
      idempotencyKey: conversationMessages.idempotencyKey,
      status: conversationMessages.status,
      turnKey: conversationMessages.turnKey,
      createdAt: conversationMessages.createdAt,
      carriedNotice: conversationMessages.carriedNotice,
      userId: conversations.userId,
      market: conversations.market,
      deliveryHint: conversations.deliveryHint,
      providerConversationId: conversations.providerConversationId,
    })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversations.channel, input.channel),
        unnamed
          ? undefined
          : eq(
              conversations.providerConversationId,
              input.providerConversationId
            ),
        eq(conversationMessages.direction, "out"),
        or(
          eq(conversationMessages.providerMessageId, input.providerMessageId),
          sql`${input.providerMessageId} = ANY(${conversationMessages.laterProviderMessageIds})`
        )
      )
    )
    .limit(2);
  // With no chat named, two lines holding the id are not guessed between.
  if (unnamed && rows.length > 1) return undefined;
  return rows[0];
}

/**
 * The last thing said in a thread. What a typed answer answers, since it lands on no message. A
 * line another person sent through us is passed over, so it never stands between a question of
 * ours and their typed yes (A10).
 */
export async function findNewestOutbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly providerConversationId: string;
  }
) {
  const [row] = await database
    .select({
      id: conversationMessages.id,
      conversationId: conversationMessages.conversationId,
      idempotencyKey: conversationMessages.idempotencyKey,
      status: conversationMessages.status,
      turnKey: conversationMessages.turnKey,
      createdAt: conversationMessages.createdAt,
      carriedNotice: conversationMessages.carriedNotice,
      userId: conversations.userId,
      market: conversations.market,
      deliveryHint: conversations.deliveryHint,
      providerConversationId: conversations.providerConversationId,
    })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversations.channel, input.channel),
        eq(conversations.providerConversationId, input.providerConversationId),
        eq(conversationMessages.direction, "out"),
        toldThePerson(),
        // Another person's words that came through us are not something we said: a question of
        // ours under one is still the last thing we asked them (A10).
        or(
          isNull(conversationMessages.idempotencyKey),
          notLike(
            conversationMessages.idempotencyKey,
            `${personLineKeyPrefix}%`
          )
        ),
        somethingSaid()
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row;
}

/**
 * The words of this turn that can answer a question of ours (LPZ2): none unless that question,
 * found by its row's key, is still the newest thing we said in this conversation outside the turn,
 * and of the turn's own messages only those written once it was made (LPA3, LPX1). A yes under a
 * line of ours that came after it, or one sent before it reached them, answers something else.
 * A message whose time cannot be read is not after.
 */
export async function wordsAnsweringQuestion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly questionKeyPrefix: string;
  }
) {
  const [newest] = await database
    .select({
      key: conversationMessages.idempotencyKey,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        toldThePerson(),
        or(
          isNull(conversationMessages.idempotencyKey),
          notLike(
            conversationMessages.idempotencyKey,
            `${personLineKeyPrefix}%`
          )
        ),
        somethingSaid(),
        or(
          isNull(conversationMessages.turnKey),
          sql`${conversationMessages.turnKey} <> ${input.turnKey}`
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  if (newest?.key?.startsWith(input.questionKeyPrefix) !== true) return [];
  const rows = await database
    .select({
      body: conversationMessages.body,
      occurredAt: conversationMessages.occurredAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.claimKey, input.turnKey),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(conversationMessages.id);
  return rows.flatMap(({ body, occurredAt }) =>
    occurredAt !== null && occurredAt.getTime() >= newest.createdAt.getTime()
      ? [body]
      : []
  );
}

/**
 * A row something was said in, not a job's screen, a card that changes in place, or a job's status
 * card (BRV3). Each can come below a question while it waits: the browser's screen sent its first
 * frame 13 s after a press's question, so a plain yes typed after it answered nothing and the job
 * waited on an answer already given.
 *
 * Nor is a status line, which asks nothing by how it is made (BW72): a turn's own (`<turn>:status`:
 * "On it" past about 30 s, "Still working", a quiet "One sec."; a line that asks them takes the
 * reply's key instead), a job's (`task:<id>:status:<n>`, its card included) and its browser's
 * (`task:<id>:browser:<call>`). The turn that started a job said "On it" 28 s after the job's
 * question had gone, so the yes typed under both went to the conversation as words, and the job
 * waited on it with its browser held (e2e-browser's "held for their answer", every run since the
 * "On it" line came, 2026-11-27). A picture is still something said: an options card asks a pick.
 */
function somethingSaid() {
  return or(
    isNull(conversationMessages.idempotencyKey),
    and(
      notLike(conversationMessages.idempotencyKey, "living:%"),
      notLike(conversationMessages.idempotencyKey, "task:%:status:%"),
      notLike(conversationMessages.idempotencyKey, "task:%:browser:%"),
      notLike(conversationMessages.idempotencyKey, "%:status")
    )
  );
}

/** The provider says this never arrived after all. A row that was never sent stays as it is. */
export async function markOutboundUndelivered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint) {
  const changed = await database
    .update(conversationMessages)
    .set({ status: "failed" })
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.status, "sent")
      )
    )
    .returning({ id: conversationMessages.id });
  return changed.length > 0;
}
