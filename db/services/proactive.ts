/**
 * What it takes to decide whether we may message someone first, and what a person's word about
 * that changes. Every function takes its database handle. A person can have several channels
 * and an account for each (decision V10), so "this person" here is every identity with the same
 * account or the same verified number, because one opt-out has to hold across all of them.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  notLike,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { peopleNoticePrefixes } from "@core/circles/keys";
import {
  framedPersonLine,
  heldBackLineOf,
  relayedLineParts,
} from "@core/turn/context";
import type { SentFirst, SentFirstKind } from "@core/turn/context";
import {
  channelIdentities,
  conversationMessages,
  conversations,
} from "../schema/messaging";
import { groupChats } from "../schema/groups";
import { consentRecords } from "../schema/rights";
import { scheduledAgentJobs, scheduledAgentRuns } from "../schema/schedules";
import { monitors } from "../schema/monitors";
import {
  isAgentMailReplyKey,
  isPersonLineKey,
  personLineKeyPrefix,
  personLinesHeld,
  reserveOutboundMessage,
  retryFailedOutboundMessage,
} from "./messaging";
import type { MessagingDatabase } from "./messaging";

/** The key of a message we started, whichever path started it. */
export const proactiveKeyPrefix = "proactive:";
/**
 * What they asked us to go and find out. A turn is told about it as about anything else that went
 * out with nobody waiting, and it takes no place in the day's cap, because they asked for it.
 */
const workResultKeyPrefix = `${proactiveKeyPrefix}result:`;
/** Help the agent thought of itself, as `help:<kind>:<digest>` after the prefix. */
export const helpKeyPrefix = `${proactiveKeyPrefix}help:`;
/** A nudge before a call (PCN3): its own, apart from help, so help's two a day are kept for help. */
export const precallKeyPrefix = `${proactiveKeyPrefix}precall:`;

/** Everything the decision reads about one conversation. */
export async function readConversationForProactive<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      conversationId: conversations.id,
      channel: conversations.channel,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
      userId: conversations.userId,
      market: conversations.market,
      crisisUntil: conversations.crisisUntil,
      externalId: channelIdentities.externalId,
      timezone: channelIdentities.timezone,
      timezoneSource: channelIdentities.timezoneSource,
      timezoneUntil: channelIdentities.timezoneUntil,
      country: channelIdentities.country,
      phoneE164: channelIdentities.phoneE164,
      disclosedAt: channelIdentities.disclosedAt,
      ageStatus: channelIdentities.ageStatus,
      // A sign opened the one further question, and whether it has been answered since (EQ5, S11).
      ageAskedAgainAt: channelIdentities.ageAskedAgainAt,
      ageCheckedAt: channelIdentities.ageCheckedAt,
      // A room, where nothing of ours that is about one person belongs (GR4, EQ5).
      group: sql<boolean>`EXISTS (SELECT 1 FROM ${groupChats} g WHERE g.channel = ${conversations.channel} AND g.provider_conversation_id = ${conversations.providerConversationId})`,
    })
    .from(conversations)
    .innerJoin(
      channelIdentities,
      and(
        eq(channelIdentities.channel, conversations.channel),
        eq(channelIdentities.userId, conversations.userId)
      )
    )
    .where(sql`${conversations.id}::text = ${conversationId}`)
    .limit(1);
  return row;
}

/** Every identity that is this person, on any channel, as far as anyone can say. */
export async function identitiesOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly phoneE164?: string | null | undefined;
  }
) {
  return database
    .select({
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
      userId: channelIdentities.userId,
      // One person has one age (A2B1): a stop on any of these holds for every one.
      ageStatus: channelIdentities.ageStatus,
    })
    .from(channelIdentities)
    .where(
      input.phoneE164
        ? or(
            eq(channelIdentities.userId, input.userId),
            eq(channelIdentities.phoneE164, input.phoneE164)
          )
        : eq(channelIdentities.userId, input.userId)
    );
}

/**
 * The latest crisis pause on any conversation of the person this conversation is: their account
 * across every link, and any account on their number, the same reach as `identitiesOfPerson`
 * (decision A2B3). A pause someone needed on one chat holds on every chat of theirs. Epoch ms.
 */
export async function crisisUntilOfPersonAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ until: conversations.crisisUntil })
    .from(conversations)
    .where(
      and(
        isNotNull(conversations.crisisUntil),
        // Written out: the subquery's own tables are aliased, so the outer row is unambiguous.
        sql`(${conversations.id}::text = ${conversationId} OR ${conversations.userId} IN (SELECT other.user_id FROM conversations here JOIN channel_identities own ON own.channel = here.channel AND own.user_id = here.user_id JOIN channel_identities other ON other.user_id = here.user_id OR (own.phone_e164 IS NOT NULL AND other.phone_e164 = own.phone_e164) WHERE here.id::text = ${conversationId}))`
      )
    )
    .orderBy(desc(conversations.crisisUntil))
    .limit(1);
  return row?.until?.getTime();
}

/** Every account that is the person at this conversation: its own, and any linked or on their number. */
export async function accountsOfPersonAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const row = await readConversationForProactive(database, conversationId);
  if (!row) return [];
  const person = await identitiesOfPerson(database, {
    userId: row.userId,
    phoneE164: row.phoneE164,
  });
  return [
    ...new Set([row.userId, ...person.map((identity) => identity.userId)]),
  ];
}

/** What went out by this path to these accounts since then. Waiting rows count, as they will go. */
export async function countProactiveSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userIds: readonly string[];
    readonly since: Date;
    /** Only keys under this, such as one kind of help. */
    readonly prefix?: string | undefined;
  }
) {
  if (input.userIds.length === 0) return 0;
  const [row] = await database
    .select({ sent: count() })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        inArray(conversations.userId, [...input.userIds]),
        eq(conversationMessages.direction, "out"),
        like(
          conversationMessages.idempotencyKey,
          `${input.prefix ?? proactiveKeyPrefix}%`
        ),
        notLike(conversationMessages.idempotencyKey, `${workResultKeyPrefix}%`),
        // Another person's words are not ours to count: they have their own caps (PX5, PX12).
        notLike(conversationMessages.idempotencyKey, `${personLineKeyPrefix}%`),
        // Nor are people messaging's own cards and notices ("... wants to connect", "... joined"):
        // a person's doing, never the bot's idea, so never a place in its day (PXI18, DPT4).
        ...peopleNoticePrefixes.map((start) =>
          notLike(
            conversationMessages.idempotencyKey,
            `${proactiveKeyPrefix}${start}%`
          )
        ),
        inArray(conversationMessages.status, ["sending", "sent", "deferred"]),
        gte(conversationMessages.createdAt, input.since)
      )
    );
  return row?.sent ?? 0;
}

/**
 * A place in today's cap, or that there is none left. The count and the row it counts are one
 * step, under a lock on this person and not on anyone else, on any replica: twenty reminders due
 * in one tick each read 7 sent, each saw room for one more, and thirteen went where eight may.
 * A row that already went comes back as that and is not sent again.
 *
 * A watch's line (`watch`, core-build, AE127, AE133): it is reserved only while that watch is
 * `active`, read under a share lock on its row in this same step, so a stop, which takes that row
 * exclusively and drops the watch's unsent lines (I5), comes either before it (and nothing is
 * reserved: `stopped`) or after it (and finds this row to drop). Its key names the person and the
 * mail, and is the person's across every chat of theirs, under the same lock, and this says what it
 * found there: `already` only where a row of it went (its reading is told); `in_hand` where one is
 * being sent right now, or held for a provider's wait in another chat of theirs (asked again at
 * the next look); and in this chat a row dropped by a stop, a `failed` or `deferred` row, or one
 * left `sending` past `watch.leaseMs` by a process that died, is taken back and sent again under
 * the same key (core-fix, AE142). One left `sending` past the lease in another chat of theirs, as
 * a watch moved to this chat leaves it, is marked `failed` there and the line goes here, counted
 * as retold (AE153), so no move strands it. A drop is the stopping watch's, never the reply's: another watch
 * that places the same reply and is still active tells it, and the stopping watch's own reserve is
 * barred by its status above. So a reply is told once whatever looks at it, a failed send is tried
 * again, and the one window a line can go twice is a death between the provider's accept and the
 * row's mark (counted, `errand.retold_uncertain`).
 */
export async function reserveProactivePlace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userIds: readonly string[];
    readonly since: Date;
    readonly cap: number;
    readonly conversationId: string;
    readonly channel: string;
    readonly idempotencyKey: string;
    readonly body: string;
    /**
     * Narrower caps inside the day's, each over the keys under its prefix, since the day began or
     * since a time of its own, such as a week's follow-ups (EQ5).
     */
    readonly alsoCapped?:
      | readonly {
          readonly prefix: string;
          readonly cap: number;
          readonly since?: Date | undefined;
        }[]
      | undefined;
    /** The watch whose line this is: reserved only while it is active, its key the person's. */
    readonly watch?:
      | { readonly id: string; readonly leaseMs: number }
      | undefined;
  }
): Promise<
  | {
      readonly outcome: "reserved";
      readonly id: bigint;
      /** Taken back from a row left `sending`, which may have gone already. */
      readonly retaken?: boolean | undefined;
    }
  | { readonly outcome: "already" }
  | { readonly outcome: "in_hand" }
  | { readonly outcome: "stopped" }
  | { readonly outcome: "full"; readonly sent: number }
> {
  // Whichever way this person is written, the same lock, and an empty list locks nobody else.
  const person = [...input.userIds].toSorted()[0] ?? input.conversationId;
  const watch = input.watch;
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`proactive:${person}`}, 0))`
    );
    let taken:
      | {
          readonly id: bigint;
          readonly retaken: boolean;
          /** What it goes back to if the day is full: a drop stays a drop, the rest is failed. */
          readonly was: "suppressed" | "failed";
        }
      | undefined;
    /** A stale row taken back from another chat of theirs (AE153): this line may be a retelling. */
    let strandedElsewhere = false;
    if (watch !== undefined) {
      // Their stop, pause or forget wins: a line is only ever reserved for a live watch.
      const [row] = await transaction
        .select({ status: monitors.status })
        .from(monitors)
        .where(eq(monitors.id, watch.id))
        .for("share");
      if (row?.status !== "active") return { outcome: "stopped" as const };
      const found =
        input.userIds.length === 0
          ? []
          : await transaction
              .select({
                id: conversationMessages.id,
                status: conversationMessages.status,
                conversationId: conversationMessages.conversationId,
                stale: sql<boolean>`${conversationMessages.createdAt} < now() - make_interval(secs => ${watch.leaseMs / 1000}::double precision)`,
              })
              .from(conversationMessages)
              .innerJoin(
                conversations,
                eq(conversations.id, conversationMessages.conversationId)
              )
              .where(
                and(
                  inArray(conversations.userId, [...input.userIds]),
                  eq(conversationMessages.idempotencyKey, input.idempotencyKey)
                )
              );
      // Gone: this reply's line is told. Only a send settles it (AE142).
      if (found.some(({ status }) => status === "sent")) {
        return { outcome: "already" as const };
      }
      const here = ({ conversationId }: { readonly conversationId: string }) =>
        conversationId === input.conversationId;
      const busy = found.filter(
        (each) =>
          (each.status === "sending" && !each.stale) ||
          (each.status === "deferred" && !here(each))
      );
      if (busy.length > 0) return { outcome: "in_hand" as const };
      // A row left `sending` past its lease in another chat of theirs, by a process that died, is
      // taken back from there (AE153): the watch's line now goes in this chat, so a move of the
      // watch to another chat never strands it. It may have gone, so this one counts as retold.
      const strandedIds = found
        .filter(
          (each) => each.status === "sending" && each.stale && !here(each)
        )
        .map(({ id }) => id);
      const stranded =
        strandedIds.length === 0
          ? []
          : await transaction
              .update(conversationMessages)
              .set({ status: "failed", deferred: null })
              .where(
                and(
                  inArray(conversationMessages.id, strandedIds),
                  eq(conversationMessages.status, "sending")
                )
              )
              .returning({ id: conversationMessages.id });
      if (stranded.length < strandedIds.length) {
        return { outcome: "in_hand" as const };
      }
      strandedElsewhere = stranded.length > 0;
      // A drop by a stop of some other watch, a failure, a provider's wait or a death: taken back.
      const mine = found.find(
        (each) =>
          here(each) &&
          (each.status === "failed" ||
            each.status === "suppressed" ||
            each.status === "deferred" ||
            each.status === "sending")
      );
      if (mine !== undefined) {
        const [back] = await transaction
          .update(conversationMessages)
          .set({
            status: "sending",
            body: input.body,
            deferred: null,
            createdAt: sql`now()`,
          })
          .where(
            and(
              eq(conversationMessages.id, mine.id),
              eq(conversationMessages.status, mine.status)
            )
          )
          .returning({ id: conversationMessages.id });
        if (back === undefined) return { outcome: "in_hand" as const };
        taken = {
          id: back.id,
          retaken: mine.status === "sending",
          was: mine.status === "suppressed" ? "suppressed" : "failed",
        };
      }
    }
    const reserved =
      taken?.id ??
      (await reserveOutboundMessage(transaction, {
        conversationId: input.conversationId,
        channel: input.channel,
        idempotencyKey: input.idempotencyKey,
        body: input.body,
      }));
    // An earlier try that failed gets its own place in today's count like anything new.
    const retried =
      reserved ??
      (await retryFailedOutboundMessage(transaction, {
        conversationId: input.conversationId,
        idempotencyKey: input.idempotencyKey,
      }));
    if (retried === undefined) return { outcome: "already" as const };
    const sent = await countProactiveSent(transaction, {
      userIds: input.userIds,
      since: input.since,
    });
    const narrower = await Promise.all(
      (input.alsoCapped ?? []).map(async ({ prefix, cap, since }) => ({
        cap,
        sent: await countProactiveSent(transaction, {
          userIds: input.userIds,
          since: since ?? input.since,
          prefix,
        }),
      }))
    );
    if (sent <= input.cap && narrower.every((each) => each.sent <= each.cap)) {
      return {
        outcome: "reserved" as const,
        id: retried,
        retaken:
          taken?.retaken === true || strandedElsewhere ? true : undefined,
      };
    }
    // Over. A row taken back goes back as it was found, dropped or failed, to be taken again (a
    // provider's wait, its words gone, is failed); a new one was never there, and what it would
    // have said is not in the transcript.
    if (taken !== undefined) {
      await transaction
        .update(conversationMessages)
        .set({ status: taken.was })
        .where(eq(conversationMessages.id, retried));
      return { outcome: "full" as const, sent: sent - 1 };
    }
    await transaction
      .delete(conversationMessages)
      .where(eq(conversationMessages.id, retried));
    return { outcome: "full" as const, sent: sent - 1 };
  });
}

/** The last thing they wrote in this conversation, and whether a turn is running for them. */
export async function readLastInbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ at: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row?.at;
}

/** Where someone's word on being messaged first stands, across every hash they have. */
export async function readProactiveConsent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  subjects: readonly string[],
  scope: "proactive" | "proactive_help" | "checkins" = "proactive"
) {
  if (subjects.length === 0) return undefined;
  const [row] = await database
    .select({ action: consentRecords.action, at: consentRecords.at })
    .from(consentRecords)
    .where(
      and(
        inArray(consentRecords.subjectHash, [...subjects]),
        eq(consentRecords.scope, scope)
      )
    )
    .orderBy(desc(consentRecords.at))
    .limit(1);
  return row;
}

/** Whether this person has said yes to keeping health facts, and has not taken it back. */
export async function hasHealthConsent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, subject: string) {
  const [row] = await database
    .select({ action: consentRecords.action })
    .from(consentRecords)
    .where(
      and(
        eq(consentRecords.subjectHash, subject),
        eq(consentRecords.scope, "health_facts")
      )
    )
    .orderBy(desc(consentRecords.at))
    .limit(1);
  return row?.action === "given";
}

// Follow-ups after moments (EQ40 to EQ49) ------------------------------------------------

/** Their own conversations with us, never a room, where what they write is to us alone. */
function directConversationsOf(userIds: readonly string[]) {
  return and(
    inArray(conversations.userId, [...userIds]),
    sql`NOT EXISTS (SELECT 1 FROM ${groupChats} g WHERE g.channel = ${conversations.channel} AND g.provider_conversation_id = ${conversations.providerConversationId})`
  );
}

/** The newest thing of ours under this prefix for these accounts since then, with its key. */
export async function lastSentUnder<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userIds: readonly string[];
    readonly prefix: string;
    readonly since: Date;
  }
) {
  if (input.userIds.length === 0) return undefined;
  const [row] = await database
    .select({
      at: conversationMessages.createdAt,
      key: conversationMessages.idempotencyKey,
    })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        inArray(conversations.userId, [...input.userIds]),
        eq(conversationMessages.direction, "out"),
        like(conversationMessages.idempotencyKey, `${input.prefix}%`),
        inArray(conversationMessages.status, ["sending", "sent", "deferred"]),
        gte(conversationMessages.createdAt, input.since)
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row?.key ? { at: row.at, key: row.key } : undefined;
}

/**
 * The keys of the newest messages we sent them under a prefix, newest first, at most `most`: the
 * welcome backs a greeting leaves out (PSV6).
 */
export async function keysSentUnder<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userIds: readonly string[];
    readonly prefix: string;
    readonly since: Date;
    readonly most: number;
  }
): Promise<readonly string[]> {
  if (input.userIds.length === 0 || input.most < 1) return [];
  const rows = await database
    .select({ key: conversationMessages.idempotencyKey })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        inArray(conversations.userId, [...input.userIds]),
        eq(conversationMessages.direction, "out"),
        like(conversationMessages.idempotencyKey, `${input.prefix}%`),
        inArray(conversationMessages.status, ["sending", "sent", "deferred"]),
        gte(conversationMessages.createdAt, input.since)
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(input.most);
  return rows.flatMap(({ key }) => (key ? [key] : []));
}

/** When they last wrote to us, in any conversation of theirs that is not a room. */
export async function lastWroteAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userIds: readonly string[] }
) {
  if (input.userIds.length === 0) return undefined;
  const [row] = await database
    .select({ at: conversationMessages.createdAt })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        directConversationsOf(input.userIds),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(
      desc(conversationMessages.createdAt),
      desc(conversationMessages.id)
    )
    .limit(1);
  return row?.at;
}

/**
 * What they wrote to us since then, oldest first, at most `limit` of the newest, and never in a
 * room. The quick request after a moment reads these (EQ43): whether they already said how it
 * went, and whether hard news came since. Read for that one request, and kept nowhere.
 */
export async function theirWordsSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userIds: readonly string[];
    readonly since: Date;
    readonly limit: number;
  }
): Promise<readonly string[]> {
  if (input.userIds.length === 0) return [];
  const rows = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        directConversationsOf(input.userIds),
        eq(conversationMessages.direction, "in"),
        gte(conversationMessages.createdAt, input.since)
      )
    )
    .orderBy(
      desc(conversationMessages.createdAt),
      desc(conversationMessages.id)
    )
    .limit(input.limit);
  return rows
    .map(({ body }) => body)
    .filter((body) => body.trim() !== "")
    .toReversed();
}

/** How many of their messages are read at a time where code, not the database, reads the words. */
const wordsPage = 200;

/**
 * Whether anything they wrote to us since then matches this pattern: a heart or a warm emoji,
 * for the heart on a follow-up above `internal` (EQ13). The words are sealed at rest (DAR3), so the
 * database cannot match them: what they wrote in the window is read a page at a time and matched
 * here, and kept nowhere.
 */
export async function wroteMatchingSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userIds: readonly string[];
    readonly since: Date;
    /** A regular expression, as JavaScript reads one with the `u` flag. */
    readonly pattern: string;
  }
) {
  if (input.userIds.length === 0) return false;
  const pattern = new RegExp(input.pattern, "u");
  /* oxlint-disable eslint/no-await-in-loop -- One page after another, until one matches. */
  for (let after = 0n; ;) {
    const page = await database
      .select({ id: conversationMessages.id, body: conversationMessages.body })
      .from(conversationMessages)
      .innerJoin(
        conversations,
        eq(conversations.id, conversationMessages.conversationId)
      )
      .where(
        and(
          directConversationsOf(input.userIds),
          eq(conversationMessages.direction, "in"),
          gte(conversationMessages.createdAt, input.since),
          gt(conversationMessages.id, after)
        )
      )
      .orderBy(asc(conversationMessages.id))
      .limit(wordsPage);
    if (page.some((row) => pattern.test(row.body))) return true;
    const last = page.at(-1);
    if (!last || page.length < wordsPage) return false;
    after = last.id;
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

// Schedules --------------------------------------------------------------------------

/** A schedule is owned by a principal, and that is an account with this in front of it. */
function ownerOf(userId: string) {
  return `better-auth:${userId}`;
}

/** They said stop, so nothing of theirs runs, and it stays that way until they say otherwise. */
export async function pauseSchedulesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userIds: readonly string[]) {
  if (userIds.length === 0) return 0;
  const paused = await database
    .update(scheduledAgentJobs)
    .set({ status: "paused", nextRunAt: null, updatedAt: new Date() })
    .where(
      and(
        inArray(scheduledAgentJobs.createdByUserId, userIds.map(ownerOf)),
        eq(scheduledAgentJobs.status, "active")
      )
    )
    .returning({ id: scheduledAgentJobs.id });
  // What was already due and waiting for a better moment goes no further: what they asked for
  // before a stop does not outrank it, and it should not go off when they bring these back.
  if (paused.length > 0) {
    await database
      .update(scheduledAgentRuns)
      .set({
        leaseExpiresAt: null,
        leaseToken: null,
        outcome: {
          kind: "nothing_to_report",
          reason: "Paused before it went.",
        },
        reportStatus: "not_needed",
        retryAt: null,
        status: "completed",
        updatedAt: new Date(),
      })
      .where(
        and(
          inArray(
            scheduledAgentRuns.jobId,
            paused.map(({ id }) => id)
          ),
          eq(scheduledAgentRuns.status, "queued")
        )
      );
  }
  return paused.length;
}

/** The ones a stop paused, for someone who has come back. Each works out its own next run. */
export async function pausedSchedulesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userIds: readonly string[]) {
  if (userIds.length === 0) return [];
  return database
    .select({
      id: scheduledAgentJobs.id,
      timing: scheduledAgentJobs.timing,
    })
    .from(scheduledAgentJobs)
    .where(
      and(
        inArray(scheduledAgentJobs.createdByUserId, userIds.map(ownerOf)),
        eq(scheduledAgentJobs.status, "paused")
      )
    );
}

export async function resumeSchedule<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly nextRunAt: Date | null }
) {
  await database
    .update(scheduledAgentJobs)
    .set({
      status: input.nextRunAt ? "active" : "completed",
      nextRunAt: input.nextRunAt,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(scheduledAgentJobs.id, input.id),
        eq(scheduledAgentJobs.status, "paused")
      )
    );
}

/** Schedules made before markets were stored with them, and whose accounts they are. */
export async function listSchedulesWithNoMarket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, limit: number) {
  const rows = await database
    .select({
      id: scheduledAgentJobs.id,
      createdByUserId: scheduledAgentJobs.createdByUserId,
    })
    .from(scheduledAgentJobs)
    .where(
      and(
        isNull(scheduledAgentJobs.market),
        eq(scheduledAgentJobs.status, "active")
      )
    )
    .limit(limit);
  return rows.map(({ id, createdByUserId }) => ({
    id,
    userId: createdByUserId.replace(/^better-auth:/u, ""),
  }));
}

export async function setScheduleMarket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly market: string }
) {
  await database
    .update(scheduledAgentJobs)
    .set({ market: input.market, updatedAt: new Date() })
    .where(eq(scheduledAgentJobs.id, input.id));
}

/** Nothing can say where this one is for, so it cannot run, and it says why. */
export async function pauseScheduleWithNoMarket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string) {
  await database
    .update(scheduledAgentJobs)
    .set({
      status: "paused",
      nextRunAt: null,
      lastError: "This schedule has no market it can be served from.",
      updatedAt: new Date(),
    })
    .where(eq(scheduledAgentJobs.id, id));
}

/** The key a follow-up after a moment goes under, after the prefix (EQ40). */
export const momentKeyPrefix = `${helpKeyPrefix}moment:`;

/**
 * What kind of thing we sent first, read from its key, so the next turn can say truly why it came
 * (plan section 2.3; the kinds are `core/turn/context.ts`'s). One a path adds later reads as
 * `other` until it is named here.
 */
export function sentFirstKindOf(key: string): SentFirstKind {
  // Another person's words that came through us (PX6): never ours, and never "on your own".
  if (isPersonLineKey(key)) return "person";
  // A reply to mail we sent, relayed with its words: the sender's, never ours (C3A3).
  if (isAgentMailReplyKey(key)) return "person";
  if (key.startsWith(momentKeyPrefix)) return "moment";
  if (key.startsWith(helpKeyPrefix)) return "help";
  // A nudge before a call went on help's yes, so the turn says so (PCN1).
  if (key.startsWith(precallKeyPrefix)) return "help";
  const rest = key.slice(proactiveKeyPrefix.length);
  if (rest.startsWith("nudge:")) return "nudge";
  if (/^(?:reminder|care|money:chaser):/u.test(rest)) return "reminder";
  if (
    /^(?:report|result|monitor|automation|recap|filed|trip|task|reconnect|outage):/u.test(
      rest
    )
  ) {
    return "report";
  }
  return "other";
}

/**
 * What went out first since they last wrote, oldest first, each with its kind, so their next turn
 * can be told what they saw and why it came (A, plan section 2.3), and whether a follow-up was the
 * last thing we sent (F's objection read). A contract: builders A and F read it.
 */
export async function sentFirstSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly limit: number;
    /** Where a market lets nothing older reach a model. */
    readonly notBefore?: Date | undefined;
  }
): Promise<readonly SentFirst[]> {
  const rows = await database
    .select({
      id: conversationMessages.id,
      direction: conversationMessages.direction,
      body: conversationMessages.body,
      idempotencyKey: conversationMessages.idempotencyKey,
      status: conversationMessages.status,
      claimKey: conversationMessages.claimKey,
      dispatchedAt: conversationMessages.dispatchedAt,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, input.conversationId))
    .orderBy(desc(conversationMessages.id))
    .limit(input.limit * 4);
  const lines: { readonly key: string; readonly line: SentFirst }[] = [];
  for (const row of rows) {
    // The turn before this one read everything up to here.
    if (row.direction === "in" && row.dispatchedAt !== null) break;
    if (
      row.direction === "out" &&
      row.status === "sent" &&
      row.idempotencyKey?.startsWith(proactiveKeyPrefix) &&
      (input.notBefore === undefined || row.createdAt >= input.notBefore)
    ) {
      const key = row.idempotencyKey;
      const kind = sentFirstKindOf(key);
      if (kind === "person") {
        // Another person's line: their words alone, who the frame says it is from, and whether
        // the screen held it back (G1). `sentFirstNote` frames it.
        const parts = relayedLineParts(row.body);
        lines.push({
          key,
          line: { text: parts.words, kind, from: parts.from },
        });
      } else {
        lines.push({ key, line: { text: row.body, kind } });
      }
    }
  }
  const kept = lines.toReversed().slice(-input.limit);
  const held = await personLinesHeld(
    database,
    kept.flatMap(({ key, line }) => (line.kind === "person" ? [key] : []))
  );
  return kept.map(({ key, line }): SentFirst =>
    line.kind === "person"
      ? {
          text: line.text,
          kind: line.kind,
          from: line.from,
          held: held.has(key),
        }
      : line
  );
}

/** What went out first since they last wrote, so their next turn can be told what they saw. */
export async function proactiveSinceLastInbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly limit: number;
    /** Where a market lets nothing older reach a model. */
    readonly notBefore?: Date | undefined;
  }
) {
  // Another person's line is never handed over bare (A2).
  return (await sentFirstSince(database, input)).map(
    ({ text, kind, from, held }) =>
      kind !== "person"
        ? text
        : held === true
          ? heldBackLineOf(from)
          : framedPersonLine(from, text)
  );
}
