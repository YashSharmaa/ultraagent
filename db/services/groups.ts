/**
 * Group chats in the database (decisions GR1 to GR6). A group answers to the person who added
 * it. What others said there is kept until its time is up and never longer: every read leaves the
 * expired out, and the sweep deletes them. Forgetting a group takes its row, its context, the
 * conversation the agent had there and the sessions that heard it.
 *
 * What the owner carries there (GR7 to GR16): polls with counts only, splits with a member's claim
 * kept for the context hours, reminders, and the owner's own sealed pay details, each going with
 * the group or the owner, by their own clock, and with "forget X".
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Column } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { env } from "@shared/environment";
import { groupChats, groupContext, groupReminders } from "../schema/groups";
import { conversationMessages, conversations } from "../schema/messaging";
import { groupPolls } from "../schema/polls";
import { groupSplitMarks, groupSplits, payDetails } from "../schema/splits";
import { getInstallationSecrets } from "./installation-secrets";
import {
  deleteRunTrees,
  runTreesAnswering,
  runTreesStillOpen,
} from "./erasure";
import type { MessagingDatabase } from "./messaging";

export async function findGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  providerConversationId: string
) {
  const [row] = await database
    .select()
    .from(groupChats)
    .where(
      and(
        eq(groupChats.channel, channel),
        eq(groupChats.providerConversationId, providerConversationId)
      )
    )
    .limit(1);
  return row;
}

/**
 * The group, for this person. A group someone else already holds stays theirs: the agent works
 * for whoever added it first, and only a removal frees it. Undefined when it is someone else's.
 */
export async function claimGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly providerConversationId: string;
    readonly ownerUserId: string;
    readonly ownerSubjectHash: string;
    readonly market: string;
    readonly title?: string | undefined;
    readonly ownerName?: string | undefined;
  }
) {
  const [row] = await database
    .insert(groupChats)
    .values(input)
    .onConflictDoUpdate({
      target: [groupChats.channel, groupChats.providerConversationId],
      // Back in the group for the same person: what was paused there carries on (GR13).
      // A name left out is left as it is: an update skips what is undefined.
      set: {
        market: input.market,
        title: input.title,
        ownerName: input.ownerName,
      },
      setWhere: eq(groupChats.ownerUserId, input.ownerUserId),
    })
    .returning();
  return row;
}

/**
 * When the one caller that gets to say what this is claimed it, or undefined for any other. Said
 * once per group, and once again after the agent was taken out and added back (GR13), which is
 * why the claim's time goes into what makes the send one.
 */
export async function claimGroupIntro<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, groupId: string) {
  const [claimed] = await database
    .update(groupChats)
    .set({ introducedAt: sql`now()` })
    .where(and(eq(groupChats.id, groupId), isNull(groupChats.introducedAt)))
    .returning({ at: groupChats.introducedAt });
  return claimed?.at ?? undefined;
}

/** Nobody heard it, so it is still owed. */
export async function releaseGroupIntro<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, groupId: string) {
  await database
    .update(groupChats)
    .set({ introducedAt: null })
    .where(eq(groupChats.id, groupId));
}

/** Whether a conversation is a group's, which is what makes its turn a group turn. */
export async function groupOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ id: groupChats.id, market: groupChats.market })
    .from(groupChats)
    .innerJoin(
      conversations,
      and(
        eq(conversations.channel, groupChats.channel),
        eq(
          conversations.providerConversationId,
          groupChats.providerConversationId
        )
      )
    )
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return row;
}

/** One line of the room, kept until its time is up. Only the newest `keep` lines stay. */
export async function keepGroupLine<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly groupId: string;
    readonly providerMessageId: string;
    readonly senderLabel: string | undefined;
    readonly body: string;
    readonly expiresAt: Date;
    readonly keep: number;
  }
) {
  if (input.expiresAt.getTime() <= Date.now()) return;
  await database
    .insert(groupContext)
    .values({
      groupId: input.groupId,
      providerMessageId: input.providerMessageId,
      senderLabel: input.senderLabel ?? null,
      body: input.body,
      expiresAt: input.expiresAt,
    })
    .onConflictDoNothing();
  const newest = database
    .select({ id: groupContext.id })
    .from(groupContext)
    .where(eq(groupContext.groupId, input.groupId))
    .orderBy(desc(groupContext.id))
    .limit(input.keep);
  await database
    .delete(groupContext)
    .where(
      and(
        eq(groupContext.groupId, input.groupId),
        notInArray(groupContext.id, newest)
      )
    );
}

/** The room's last lines still in their time, oldest first. */
export async function readGroupLines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  groupId: string,
  limit: number
) {
  const rows = await database
    .select({
      name: groupContext.senderLabel,
      text: groupContext.body,
      providerMessageId: groupContext.providerMessageId,
    })
    .from(groupContext)
    .where(
      and(
        eq(groupContext.groupId, groupId),
        gt(groupContext.expiresAt, sql`now()`)
      )
    )
    .orderBy(desc(groupContext.id))
    .limit(limit);
  return rows.toReversed().map((row) => ({
    name: row.name ?? undefined,
    text: row.text,
    providerMessageId: row.providerMessageId,
  }));
}

/** What a turn heard goes once it has been heard, so it is not read to the next one too. */
export async function dropGroupLines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  groupId: string,
  providerMessageIds: readonly string[]
) {
  if (providerMessageIds.length === 0) return;
  await database
    .delete(groupContext)
    .where(
      and(
        eq(groupContext.groupId, groupId),
        inArray(groupContext.providerMessageId, [...providerMessageIds])
      )
    );
}

/** Everything past its time, in every group. The sweep calls this. */
export async function purgeExpiredGroupLines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>) {
  const gone = await database
    .delete(groupContext)
    .where(lte(groupContext.expiresAt, sql`now()`))
    .returning({ id: groupContext.id });
  return gone.length;
}

/**
 * The group, gone: its row and context, the agent's conversation there with its transcript and
 * files, and every session that answered there. Nothing of the person's direct chat is touched.
 */
export async function forgetGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  providerConversationId: string
) {
  const held = await database
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.channel, channel),
        eq(conversations.providerConversationId, providerConversationId)
      )
    )
    .orderBy(asc(conversations.createdAt));
  const trees = await runTreesAnswering(
    database,
    held.map(({ id }) => ({ id, channel }))
  );
  const runs = await deleteRunTrees(database, trees);
  const removed = await database
    .delete(groupChats)
    .where(
      and(
        eq(groupChats.channel, channel),
        eq(groupChats.providerConversationId, providerConversationId)
      )
    )
    .returning({ id: groupChats.id });
  if (held.length > 0) {
    await database.delete(conversations).where(
      inArray(
        conversations.id,
        held.map(({ id }) => id)
      )
    );
  }
  return {
    group: removed.length > 0,
    conversations: held.length,
    runs: runs.runs,
  };
}

/**
 * A group's conversation with the agent holds the room's words it heard, so it lasts no longer
 * than they may: once it is older than its market's hours, and nothing is running in it, it goes
 * with its sessions. The group stays, and its next turn starts a new conversation (decision GR3).
 */
export async function expireGroupConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  hoursOf: (market: string) => number
) {
  const rows = await database
    .select({
      conversationId: conversations.id,
      channel: conversations.channel,
      market: groupChats.market,
      createdAt: conversations.createdAt,
    })
    .from(conversations)
    .innerJoin(
      groupChats,
      and(
        eq(conversations.channel, groupChats.channel),
        eq(
          conversations.providerConversationId,
          groupChats.providerConversationId
        )
      )
    );
  const now = Date.now();
  let expired = 0;
  for (const row of rows) {
    if (row.createdAt.getTime() > now - hoursOf(row.market) * 60 * 60 * 1000) {
      continue;
    }
    /* oxlint-disable eslint/no-await-in-loop -- One group at a time, each its own small step. */
    const trees = await runTreesAnswering(database, [
      { id: row.conversationId, channel: row.channel },
    ]);
    if ((await runTreesStillOpen(database, trees)) > 0) continue;
    await deleteRunTrees(database, trees);
    await database
      .delete(conversations)
      .where(eq(conversations.id, row.conversationId));
    /* oxlint-enable eslint/no-await-in-loop */
    expired += 1;
  }
  return expired;
}

// What the owner carries in a group (decisions GR7 to GR16) -------------------------------------

export type GroupRow = typeof groupChats.$inferSelect;
export type GroupPollRow = typeof groupPolls.$inferSelect;
export type GroupSplitRow = typeof groupSplits.$inferSelect;

/** A short id (eight hex characters) as a pattern on a uuid's text. */
function shortMatch(column: Column, short: string) {
  return sql`replace(${column}::text, '-', '') LIKE ${`${short.replaceAll(/[^0-9a-f]/gu, "")}%`}`;
}

export async function groupById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(groupChats)
    .where(eq(groupChats.id, id))
    .limit(1);
  return row;
}

/** One of the owner's groups by the eight characters a button carries. Someone else's is none. */
export async function groupOfOwnerByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  ownerUserId: string,
  short: string
) {
  const [row] = await database
    .select()
    .from(groupChats)
    .where(
      and(
        eq(groupChats.ownerUserId, ownerUserId),
        shortMatch(groupChats.id, short)
      )
    )
    .limit(1);
  return row;
}

/** Every group the agent is in for them, newest first, for naming one from their own chat. */
export async function groupsOfOwner<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, ownerUserId: string) {
  return database
    .select()
    .from(groupChats)
    .where(eq(groupChats.ownerUserId, ownerUserId))
    .orderBy(desc(groupChats.createdAt));
}

/** The name the room shows, and the owner's first name there, kept current as they arrive. */
export async function noteGroupNames<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  groupId: string,
  names: {
    readonly title?: string | undefined;
    readonly ownerName?: string | undefined;
  }
) {
  if (names.title === undefined && names.ownerName === undefined) return;
  // What is undefined is left as it is: an update skips it.
  await database
    .update(groupChats)
    .set({ title: names.title, ownerName: names.ownerName })
    .where(eq(groupChats.id, groupId));
}

/** What the owner carries here is paused, for this reason. True when this call paused it. */
export async function pauseGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  groupId: string,
  reason: NonNullable<GroupRow["pauseReason"]>
) {
  const paused = await database
    .update(groupChats)
    .set({ pausedAt: sql`now()`, pauseReason: reason, pauseToldAt: null })
    .where(
      and(
        eq(groupChats.id, groupId),
        or(isNull(groupChats.pauseReason), ne(groupChats.pauseReason, reason))
      )
    )
    .returning({ id: groupChats.id });
  return paused.length > 0;
}

/** It carries on. True when it had been paused. */
export async function resumeGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, groupId: string) {
  const resumed = await database
    .update(groupChats)
    .set({ pausedAt: null, pauseReason: null, pauseToldAt: null })
    .where(and(eq(groupChats.id, groupId), isNotNull(groupChats.pausedAt)))
    .returning({ id: groupChats.id });
  return resumed.length > 0;
}

/**
 * Taken out of a group while the owner has something open there (GR13): what the room said, the
 * agent's conversation there and every session that answered there go, as on any removal (GR5),
 * and the row stays, paused, holding only the owner's own polls, splits and reminders. The intro
 * is owed again, for whoever is in the room if it is added back.
 */
export async function forgetRoomKeepingErrands<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, group: GroupRow) {
  const held = await database
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.channel, group.channel),
        eq(conversations.providerConversationId, group.providerConversationId)
      )
    );
  const trees = await runTreesAnswering(
    database,
    held.map(({ id }) => ({ id, channel: group.channel }))
  );
  await deleteRunTrees(database, trees);
  if (held.length > 0) {
    await database.delete(conversations).where(
      inArray(
        conversations.id,
        held.map(({ id }) => id)
      )
    );
  }
  await database.delete(groupContext).where(eq(groupContext.groupId, group.id));
  await database
    .update(groupChats)
    .set({
      pausedAt: sql`now()`,
      pauseReason: "removed",
      pauseToldAt: null,
      introducedAt: null,
    })
    .where(eq(groupChats.id, group.id));
  return { conversations: held.length };
}

/** The owner was told this group's pause, or asked about its room: once, then never again. */
export async function markOwnerTold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  groupId: string,
  what: "pause" | "room"
) {
  await database
    .update(groupChats)
    .set(
      what === "pause"
        ? { pauseToldAt: sql`now()` }
        : { roomAskedAt: sql`now()` }
    )
    .where(eq(groupChats.id, groupId));
}

/** Groups whose owner is still owed a line about a pause or the room, for the sweep to try again. */
export async function ownersStillOwed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>) {
  return database
    .select()
    .from(groupChats)
    .where(
      or(
        and(isNotNull(groupChats.pausedAt), isNull(groupChats.pauseToldAt)),
        and(isNotNull(groupChats.roomChangedAt), isNull(groupChats.roomAskedAt))
      )
    )
    .limit(50);
}

/**
 * The owner's own chat on the group's channel: their conversation there that is no group's. A
 * group's word to them goes here, never into the room (GR10).
 */
export async function directConversationOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  ownerUserId: string,
  channel: string
) {
  const [row] = await database
    .select({
      id: conversations.id,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.userId, ownerUserId),
        eq(conversations.channel, channel),
        sql`NOT EXISTS (SELECT 1 FROM ${groupChats} WHERE ${groupChats.channel} = ${conversations.channel} AND ${groupChats.providerConversationId} = ${conversations.providerConversationId})`
      )
    )
    .orderBy(asc(conversations.createdAt))
    .limit(1);
  return row;
}

/** Someone new is in the room: what carries the owner's data waits for their yes (GR14). */
export async function markRoomChanged<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, groupId: string) {
  await database
    .update(groupChats)
    .set({ roomChangedAt: sql`now()`, roomAskedAt: null })
    .where(eq(groupChats.id, groupId));
}

/** The owner said yes to the room as it is now. */
export async function confirmRoom<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, groupId: string) {
  await database
    .update(groupChats)
    .set({
      roomChangedAt: null,
      roomAskedAt: null,
      roomConfirmedAt: sql`now()`,
    })
    .where(eq(groupChats.id, groupId));
}

/** The room's kept lines still in their time, oldest first, for the owner's own catch-up. */
export async function keptLinesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, groupId: string) {
  const rows = await database
    .select({
      name: groupContext.senderLabel,
      text: groupContext.body,
      at: groupContext.at,
    })
    .from(groupContext)
    .where(
      and(
        eq(groupContext.groupId, groupId),
        gt(groupContext.expiresAt, sql`now()`)
      )
    )
    .orderBy(asc(groupContext.id));
  return rows;
}

/** Everything open for the owner in a group: polls not closed, reminders waiting, splits open. */
export async function openErrandsOfGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, groupId: string) {
  const [polls, reminders, splits] = await Promise.all([
    database
      .select()
      .from(groupPolls)
      .where(and(eq(groupPolls.groupId, groupId), eq(groupPolls.state, "open")))
      .orderBy(asc(groupPolls.createdAt)),
    database
      .select()
      .from(groupReminders)
      .where(
        and(
          eq(groupReminders.groupId, groupId),
          eq(groupReminders.state, "waiting")
        )
      )
      .orderBy(asc(groupReminders.dueAt)),
    database
      .select()
      .from(groupSplits)
      .where(
        and(eq(groupSplits.groupId, groupId), eq(groupSplits.state, "open"))
      )
      .orderBy(asc(groupSplits.createdAt)),
  ]);
  return { polls, reminders, splits };
}

/** A paused group's own errands, dropped at the owner's word: the row goes with them. */
export async function dropGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, groupId: string) {
  const gone = await database
    .delete(groupChats)
    .where(eq(groupChats.id, groupId))
    .returning({ id: groupChats.id });
  return gone.length > 0;
}

// Polls (GR8, GR12) ------------------------------------------------------------------------------

export async function createGroupPoll<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: Pick<
    typeof groupPolls.$inferInsert,
    | "groupId"
    | "ownerUserId"
    | "kind"
    | "question"
    | "topic"
    | "options"
    | "anonymous"
    | "multiple"
    | "next"
    | "closesAt"
    | "expiresAt"
  >
) {
  const [row] = await database
    .insert(groupPolls)
    .values({ ...input, counts: input.options.map(() => 0) })
    .returning();
  if (!row) throw new Error("A poll was not kept.");
  return row;
}

export async function notePollSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  pollId: string,
  sent: { readonly providerMessageId: string; readonly providerPollId: string }
) {
  await database.update(groupPolls).set(sent).where(eq(groupPolls.id, pollId));
}

/** A poll that never reached the room is not one. */
export async function dropGroupPoll<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, pollId: string) {
  await database.delete(groupPolls).where(eq(groupPolls.id, pollId));
}

export async function pollByProviderId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, providerPollId: string) {
  const [row] = await database
    .select()
    .from(groupPolls)
    .where(eq(groupPolls.providerPollId, providerPollId))
    .limit(1);
  return row;
}

/** One of the owner's polls by the eight characters a button carries. */
export async function pollOfOwnerByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  ownerUserId: string,
  short: string
) {
  const [row] = await database
    .select()
    .from(groupPolls)
    .where(
      and(
        eq(groupPolls.ownerUserId, ownerUserId),
        shortMatch(groupPolls.id, short)
      )
    )
    .limit(1);
  return row;
}

/** A poll in this group by the eight characters a button there carries. */
export async function pollOfGroupByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  groupId: string,
  short: string
) {
  const [row] = await database
    .select()
    .from(groupPolls)
    .where(
      and(eq(groupPolls.groupId, groupId), shortMatch(groupPolls.id, short))
    )
    .limit(1);
  return row;
}

/** Counts as the channel last said, while the poll is open. Counts only. */
export async function notePollCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  pollId: string,
  tally: { readonly counts: readonly number[]; readonly voters: number }
) {
  await database
    .update(groupPolls)
    .set({ counts: [...tally.counts], voters: tally.voters })
    .where(and(eq(groupPolls.id, pollId), eq(groupPolls.state, "open")));
}

/** Closed, with its last counts, by exactly one caller: the one this returns the row to. */
export async function closeGroupPoll<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  pollId: string,
  input: {
    readonly counts?: readonly number[] | undefined;
    readonly voters?: number | undefined;
    readonly expiresAt: Date;
  }
) {
  const [row] = await database
    .update(groupPolls)
    .set({
      state: "closed",
      closedAt: sql`now()`,
      expiresAt: input.expiresAt,
      // Counts the channel did not give are left as last seen: an update skips what is undefined.
      counts: input.counts === undefined ? undefined : [...input.counts],
      voters: input.voters,
    })
    .where(and(eq(groupPolls.id, pollId), eq(groupPolls.state, "open")))
    .returning();
  return row;
}

export async function markPollReported<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, pollId: string) {
  await database
    .update(groupPolls)
    .set({ reportedAt: sql`now()` })
    .where(eq(groupPolls.id, pollId));
}

/** Open polls past their time, in groups that are not paused. */
export async function duePolls<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: Date) {
  return database
    .select({ poll: groupPolls, group: groupChats })
    .from(groupPolls)
    .innerJoin(groupChats, eq(groupChats.id, groupPolls.groupId))
    .where(
      and(
        eq(groupPolls.state, "open"),
        lte(groupPolls.closesAt, now),
        isNull(groupChats.pausedAt)
      )
    )
    .limit(50);
}

/** Closed polls whose result has not been said: a close the sweep finishes. */
export async function unreportedPolls<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>) {
  return database
    .select({ poll: groupPolls, group: groupChats })
    .from(groupPolls)
    .innerJoin(groupChats, eq(groupChats.id, groupPolls.groupId))
    .where(
      and(
        eq(groupPolls.state, "closed"),
        isNull(groupPolls.reportedAt),
        isNull(groupChats.pausedAt)
      )
    )
    .limit(50);
}

// Reminders (GR9) --------------------------------------------------------------------------------

export async function createGroupReminder<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: Pick<
    typeof groupReminders.$inferInsert,
    "groupId" | "ownerUserId" | "words" | "dueAt"
  >
) {
  const [row] = await database.insert(groupReminders).values(input).returning();
  if (!row) throw new Error("A reminder was not kept.");
  return row;
}

/** Reminders due now, in groups that are not paused. */
export async function dueGroupReminders<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: Date) {
  return database
    .select({ reminder: groupReminders, group: groupChats })
    .from(groupReminders)
    .innerJoin(groupChats, eq(groupChats.id, groupReminders.groupId))
    .where(
      and(
        eq(groupReminders.state, "waiting"),
        lte(groupReminders.dueAt, now),
        isNull(groupChats.pausedAt)
      )
    )
    .limit(50);
}

/** Taken to post by exactly one caller. */
export async function claimReminderPost<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, reminderId: string) {
  const claimed = await database
    .update(groupReminders)
    .set({ state: "posted", postedAt: sql`now()` })
    .where(
      and(
        eq(groupReminders.id, reminderId),
        eq(groupReminders.state, "waiting")
      )
    )
    .returning({ id: groupReminders.id });
  return claimed.length > 0;
}

/** Not posted after all: it waits for the next sweep. */
export async function releaseReminderPost<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, reminderId: string) {
  await database
    .update(groupReminders)
    .set({ state: "waiting", postedAt: null })
    .where(eq(groupReminders.id, reminderId));
}

/** The owner's word, by kind: everything open of it in the group stops. Returns how many. */
export async function cancelGroupErrands<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  groupId: string,
  kind: "reminder" | "split"
) {
  if (kind === "reminder") {
    const gone = await database
      .update(groupReminders)
      .set({ state: "cancelled" })
      .where(
        and(
          eq(groupReminders.groupId, groupId),
          eq(groupReminders.state, "waiting")
        )
      )
      .returning({ id: groupReminders.id });
    return gone.length;
  }
  const gone = await database
    .update(groupSplits)
    .set({ state: "cancelled", updatedAt: sql`now()` })
    .where(and(eq(groupSplits.groupId, groupId), eq(groupSplits.state, "open")))
    .returning({ id: groupSplits.id });
  return gone.length;
}

// Splits (GR11) ----------------------------------------------------------------------------------

/** A split is kept this long, settled or not: the owner's own record of who owes them. */
const splitKeptMs = 7 * 24 * 60 * 60 * 1000;

export async function createGroupSplit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: Pick<
    typeof groupSplits.$inferInsert,
    | "groupId"
    | "ownerUserId"
    | "label"
    | "currency"
    | "totalMinor"
    | "payer"
    | "shares"
    | "hadCharges"
    | "payKind"
  >
) {
  const [row] = await database
    .insert(groupSplits)
    .values({ ...input, expiresAt: new Date(Date.now() + splitKeptMs) })
    .returning();
  if (!row) throw new Error("A split was not kept.");
  return row;
}

export async function noteSplitCard<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  splitId: string,
  card: {
    readonly messageId?: string | undefined;
    readonly linksAt?: Date | undefined;
  }
) {
  await database
    .update(groupSplits)
    .set({
      // What is undefined is left as it is: an update skips it.
      cardMessageId: card.messageId,
      linksAt: card.linksAt,
      updatedAt: sql`now()`,
    })
    .where(eq(groupSplits.id, splitId));
}

/** A split in this group by the eight characters a button there carries. */
export async function splitOfGroupByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  groupId: string,
  short: string
) {
  const [row] = await database
    .select()
    .from(groupSplits)
    .where(
      and(eq(groupSplits.groupId, groupId), shortMatch(groupSplits.id, short))
    )
    .limit(1);
  return row;
}

/** One of the owner's splits by the eight characters a button carries, in their own chat. */
export async function splitOfOwnerByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  ownerUserId: string,
  short: string
) {
  const [row] = await database
    .select()
    .from(groupSplits)
    .where(
      and(
        eq(groupSplits.ownerUserId, ownerUserId),
        shortMatch(groupSplits.id, short)
      )
    )
    .limit(1);
  return row;
}

/** What happened to each share, with a member's claim only while it is kept. */
export async function marksOfSplit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, splitId: string, now: Date) {
  const rows = await database
    .select()
    .from(groupSplitMarks)
    .where(eq(groupSplitMarks.splitId, splitId));
  return rows.map((row) => ({
    share: row.share,
    claimedBy:
      row.claimedBy !== null &&
      row.claimExpiresAt !== null &&
      row.claimExpiresAt.getTime() > now.getTime()
        ? row.claimedBy
        : undefined,
    confirmed: row.confirmedAt !== null,
    nudged: row.nudgedAt !== null,
  }));
}

/** A member's "I've paid" on a share: kept as their claim, unless the owner already said so. */
export async function claimShare<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly splitId: string;
    readonly share: number;
    readonly by: string;
    readonly expiresAt: Date;
  }
) {
  const set = {
    claimedBy: input.by,
    claimedAt: sql`now()`,
    claimExpiresAt: input.expiresAt,
  };
  const rows = await database
    .insert(groupSplitMarks)
    .values({ splitId: input.splitId, share: input.share, ...set })
    .onConflictDoUpdate({
      target: [groupSplitMarks.splitId, groupSplitMarks.share],
      set,
      setWhere: isNull(groupSplitMarks.confirmedAt),
    })
    .returning({ share: groupSplitMarks.share });
  return rows.length > 0;
}

/** The owner says a share is paid. Theirs, so it stays with the split. */
export async function confirmShare<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  splitId: string,
  share: number
) {
  await database
    .insert(groupSplitMarks)
    .values({ splitId, share, confirmedAt: sql`now()` })
    .onConflictDoUpdate({
      target: [groupSplitMarks.splitId, groupSplitMarks.share],
      set: { confirmedAt: sql`now()` },
    });
}

/** One reminder to a share, ever, at the owner's word: true for the call that gets to send it. */
export async function claimNudge<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  splitId: string,
  share: number
) {
  const rows = await database
    .insert(groupSplitMarks)
    .values({ splitId, share, nudgedAt: sql`now()` })
    .onConflictDoUpdate({
      target: [groupSplitMarks.splitId, groupSplitMarks.share],
      set: { nudgedAt: sql`now()` },
      setWhere: isNull(groupSplitMarks.nudgedAt),
    })
    .returning({ share: groupSplitMarks.share });
  return rows.length > 0;
}

export async function setSplitState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  splitId: string,
  state: GroupSplitRow["state"]
) {
  const rows = await database
    .update(groupSplits)
    .set({ state, updatedAt: sql`now()` })
    .where(and(eq(groupSplits.id, splitId), ne(groupSplits.state, state)))
    .returning({ id: groupSplits.id });
  return rows.length > 0;
}

/** Open splits whose card carries pay links made before this, so they are made again in time. */
export async function splitsWithAgingLinks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, madeBefore: Date) {
  return database
    .select({ split: groupSplits, group: groupChats })
    .from(groupSplits)
    .innerJoin(groupChats, eq(groupChats.id, groupSplits.groupId))
    .where(
      and(
        eq(groupSplits.state, "open"),
        eq(groupSplits.payKind, "upi"),
        isNotNull(groupSplits.cardMessageId),
        lte(groupSplits.linksAt, madeBefore),
        isNull(groupChats.pausedAt)
      )
    )
    .limit(20);
}

// The owner's pay details, sealed (GR11) ---------------------------------------------------------

function payDetailAad(userId: string, kind: string) {
  return Buffer.from(`${userId}\u0000pay_details\u0000${kind}`);
}

function sealPayDetail(
  userId: string,
  kind: string,
  value: string,
  key: string
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  cipher.setAAD(payDetailAad(userId, kind));
  const sealed = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    sealed.toString("base64url"),
  ].join(".");
}

function openPayDetail(
  userId: string,
  kind: string,
  sealed: string,
  key: string
) {
  const [version, iv, tag, body] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !body) {
    throw new Error("A pay detail is sealed in a format this cannot read.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(key, "base64"),
    Buffer.from(iv, "base64url"),
    // Only a whole 16-byte tag opens it: a cut one would make the seal cheaper to forge (EV13).
    { authTagLength: 16 }
  );
  decipher.setAAD(payDetailAad(userId, kind));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(body, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export async function savePayDetail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly kind: (typeof payDetails.$inferSelect)["kind"];
    readonly value: string;
    readonly shown: string;
  }
) {
  const { secretEncryptionKey } = await getInstallationSecrets();
  const sealed = sealPayDetail(
    input.userId,
    input.kind,
    input.value,
    secretEncryptionKey
  );
  await database
    .insert(payDetails)
    .values({
      userId: input.userId,
      kind: input.kind,
      sealed,
      shown: input.shown,
    })
    .onConflictDoUpdate({
      target: [payDetails.userId, payDetails.kind],
      set: { sealed, shown: input.shown, updatedAt: sql`now()` },
    });
}

/** Their pay detail of this kind, opened, or undefined when they gave none. */
export async function readPayDetail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  userId: string,
  kind: (typeof payDetails.$inferSelect)["kind"]
) {
  const [row] = await database
    .select()
    .from(payDetails)
    .where(and(eq(payDetails.userId, userId), eq(payDetails.kind, kind)))
    .limit(1);
  if (!row) return undefined;
  const { secretEncryptionKey } = await getInstallationSecrets();
  const keys = [secretEncryptionKey, env.SECRET_ENCRYPTION_KEY_PREVIOUS].filter(
    (key): key is string => key !== undefined
  );
  for (const key of keys) {
    try {
      return {
        value: openPayDetail(userId, kind, row.sealed, key),
        shown: row.shown,
      };
    } catch {
      // The key before this one, while a rotation is under way.
    }
  }
  return undefined;
}

/** "Forget my UPI ID": the kind named, or both. */
export async function forgetPayDetails<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  userId: string,
  kind?: (typeof payDetails.$inferSelect)["kind"]
) {
  const gone = await database
    .delete(payDetails)
    .where(
      kind === undefined
        ? eq(payDetails.userId, userId)
        : and(eq(payDetails.userId, userId), eq(payDetails.kind, kind))
    )
    .returning({ kind: payDetails.kind });
  return gone.length;
}

/**
 * Rotating the installation key: every sealed pay detail opened under the old key, if it must be,
 * and sealed again under the new one. Values are never returned.
 */
export async function resealPayDetails<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  keys: { readonly current: string; readonly previous?: string | undefined }
) {
  const rows = await database.select().from(payDetails);
  let resealed = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One row at a time, each its own small write. */
  for (const row of rows) {
    let value: string | undefined;
    for (const key of [keys.current, keys.previous]) {
      if (key === undefined || value !== undefined) continue;
      try {
        value = openPayDetail(row.userId, row.kind, row.sealed, key);
      } catch {
        // Not this key.
      }
    }
    if (value === undefined) continue;
    await database
      .update(payDetails)
      .set({ sealed: sealPayDetail(row.userId, row.kind, value, keys.current) })
      .where(
        and(eq(payDetails.userId, row.userId), eq(payDetails.kind, row.kind))
      );
    resealed += 1;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return resealed;
}

// Rights: retention, export and "forget X" (GR16) -----------------------------------------------

/**
 * The retention run for what owners carry in groups: a poll a while after it closed, a split a
 * week after it was made, a reminder once posted or cancelled, and a member's claim on a share
 * once the group's context hours have passed (the claim goes; the owner's own word stays).
 */
export async function purgeExpiredGroupErrands<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: Date) {
  const polls = await database
    .delete(groupPolls)
    .where(lte(groupPolls.expiresAt, now))
    .returning({ id: groupPolls.id });
  const splits = await database
    .delete(groupSplits)
    .where(lte(groupSplits.expiresAt, now))
    .returning({ id: groupSplits.id });
  const reminders = await database
    .delete(groupReminders)
    .where(
      or(
        ne(groupReminders.state, "waiting"),
        lte(groupReminders.dueAt, new Date(now.getTime() - splitKeptMs))
      )
    )
    .returning({ id: groupReminders.id });
  const claims = await database
    .update(groupSplitMarks)
    .set({ claimedBy: null, claimedAt: null, claimExpiresAt: null })
    .where(
      and(
        isNotNull(groupSplitMarks.claimedBy),
        lte(groupSplitMarks.claimExpiresAt, now)
      )
    )
    .returning({ share: groupSplitMarks.share });
  return {
    polls: polls.length,
    splits: splits.length,
    reminders: reminders.length,
    claims: claims.length,
  };
}

/** What the owner carries in groups, for their export: its own words, counts and shares. */
export async function groupsForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const [groups, polls, splits, reminders, details] = await Promise.all([
    database
      .select({
        title: groupChats.title,
        channel: groupChats.channel,
        since: groupChats.createdAt,
        pausedAt: groupChats.pausedAt,
      })
      .from(groupChats)
      .where(eq(groupChats.ownerUserId, userId)),
    database
      .select({
        question: groupPolls.topic,
        options: groupPolls.options,
        counts: groupPolls.counts,
        voters: groupPolls.voters,
        state: groupPolls.state,
        closesAt: groupPolls.closesAt,
        expiresAt: groupPolls.expiresAt,
      })
      .from(groupPolls)
      .where(eq(groupPolls.ownerUserId, userId)),
    database
      .select({
        label: groupSplits.label,
        currency: groupSplits.currency,
        totalMinor: groupSplits.totalMinor,
        shares: groupSplits.shares,
        state: groupSplits.state,
        expiresAt: groupSplits.expiresAt,
      })
      .from(groupSplits)
      .where(eq(groupSplits.ownerUserId, userId)),
    database
      .select({
        words: groupReminders.words,
        dueAt: groupReminders.dueAt,
        state: groupReminders.state,
      })
      .from(groupReminders)
      .where(eq(groupReminders.ownerUserId, userId)),
    database
      .select({ kind: payDetails.kind, shown: payDetails.shown })
      .from(payDetails)
      .where(eq(payDetails.userId, userId)),
  ]);
  return { groups, polls, splits, reminders, payDetails: details };
}

/**
 * "Forget X" in what the owner carries in groups: a poll, a split or a reminder whose words hold
 * X goes whole, since what is left of it would still say it. The posts already in the room are
 * the room's: Telegram keeps them, as `/trust` says.
 */
export async function forgetInGroupRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly mentions: (text: string) => boolean;
  }
) {
  const [polls, splits, reminders] = await Promise.all([
    database
      .select({
        id: groupPolls.id,
        question: groupPolls.question,
        topic: groupPolls.topic,
        options: groupPolls.options,
        next: groupPolls.next,
      })
      .from(groupPolls)
      .where(eq(groupPolls.ownerUserId, input.userId)),
    database
      .select({
        id: groupSplits.id,
        label: groupSplits.label,
        shares: groupSplits.shares,
      })
      .from(groupSplits)
      .where(eq(groupSplits.ownerUserId, input.userId)),
    database
      .select({ id: groupReminders.id, words: groupReminders.words })
      .from(groupReminders)
      .where(eq(groupReminders.ownerUserId, input.userId)),
  ]);
  const pollIds = polls
    .filter((poll) =>
      input.mentions(
        [poll.question, poll.topic, ...poll.options, poll.next ?? ""].join("\n")
      )
    )
    .map(({ id }) => id);
  const splitIds = splits
    .filter((split) =>
      input.mentions(
        [split.label, ...split.shares.map(({ name }) => name)].join("\n")
      )
    )
    .map(({ id }) => id);
  const reminderIds = reminders
    .filter((reminder) => input.mentions(reminder.words))
    .map(({ id }) => id);
  if (pollIds.length > 0) {
    await database.delete(groupPolls).where(inArray(groupPolls.id, pollIds));
  }
  if (splitIds.length > 0) {
    await database.delete(groupSplits).where(inArray(groupSplits.id, splitIds));
  }
  if (reminderIds.length > 0) {
    await database
      .delete(groupReminders)
      .where(inArray(groupReminders.id, reminderIds));
  }
  return pollIds.length + splitIds.length + reminderIds.length;
}

/**
 * Whether the person's message this turn carried a file: in a group only the owner's own reach a
 * turn, so this is the bill they posted (GR11).
 */
export async function turnCarriedFile<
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
    row.attachments.some(({ kind }) => kind === "image" || kind === "document")
  );
}
