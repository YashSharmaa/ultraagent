/**
 * The board, the undo and a topic per errand, on any replica (decisions BD1 to BD5): whether someone
 * took their board down and when its morning edition went, which conversations have a board to keep
 * up, the one send of theirs waiting out its undo window, and which topic holds which errand. Nothing
 * here holds words of theirs.
 */
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { mentionsTerms } from "@core/memory/edits";
import { boardStates, sendHolds } from "../schema/board";
import type { sendHoldKinds } from "../schema/board";
import { errands } from "../schema/errands";
import { madeFiles } from "../schema/files";
import { livingMessages } from "../schema/living";
import {
  conversationMessages,
  conversations,
  conversationTurns,
} from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/** The board's own living row: one a conversation (LM5's kind `board`). */
export const boardSubject = "now";

export async function boardStateOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select()
    .from(boardStates)
    .where(eq(boardStates.conversationId, conversationId))
    .limit(1);
  return row;
}

/** They took the board down, or asked for it back (BD1). */
export async function setBoardHidden<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly hidden: boolean;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  await database
    .insert(boardStates)
    .values({
      conversationId: input.conversationId,
      hidden: input.hidden,
      updatedAt: at,
    })
    .onConflictDoUpdate({
      target: boardStates.conversationId,
      set: { hidden: input.hidden, updatedAt: at },
    });
}

/**
 * Today's morning board, claimed once: true for the one caller that may draw it, on whichever replica
 * gets here first, and false once it has gone today where they are (BD2).
 */
export async function claimMorningBoard<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly day: string;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const [row] = await database
    .insert(boardStates)
    .values({
      conversationId: input.conversationId,
      morningOn: input.day,
      updatedAt: at,
    })
    .onConflictDoUpdate({
      target: boardStates.conversationId,
      set: { morningOn: input.day, updatedAt: at },
      setWhere: or(
        isNull(boardStates.morningOn),
        ne(boardStates.morningOn, input.day)
      ),
    })
    .returning({ conversationId: boardStates.conversationId });
  return row !== undefined;
}

/**
 * Conversations whose board may need drawing: one with a board already, or with an errand still open
 * or ended in the last day, and nobody who took theirs down. The caller reads each one's rows.
 */
export async function boardConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly limit: number }
) {
  const since = new Date(input.now - 24 * 60 * 60 * 1000);
  const withBoards = database
    .select({ id: livingMessages.conversationId })
    .from(livingMessages)
    .where(
      and(eq(livingMessages.kind, "board"), ne(livingMessages.status, "gone"))
    );
  const withErrands = database
    .select({ id: errands.conversationId })
    .from(errands)
    .where(or(isNull(errands.endedAt), gt(errands.endedAt, since)));
  const hidden = database
    .select({ id: boardStates.conversationId })
    .from(boardStates)
    .where(eq(boardStates.hidden, true));
  return database
    .select({ conversationId: conversations.id })
    .from(conversations)
    .where(
      and(
        or(
          inArray(conversations.id, withBoards),
          inArray(conversations.id, withErrands)
        ),
        sql`${conversations.id} NOT IN (${hidden})`
      )
    )
    .orderBy(conversations.id)
    .limit(input.limit);
}

/** Whether the board's message is pinned, as this deployment last left it. */
export async function setBoardPinned<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly pinned: boolean }
) {
  await database
    .update(livingMessages)
    .set({ pinned: input.pinned })
    .where(eq(livingMessages.id, input.id));
}

/**
 * The board is taken down: its row forgets the message it was on, and the next board it draws goes
 * under a key of its own (its `moves` counts up), so nothing mistakes it for the one taken back.
 */
export async function resetBoard<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly now: number }
) {
  await database
    .update(livingMessages)
    .set({
      status: "live",
      providerMessageId: null,
      outboundId: null,
      contentHash: null,
      renderHash: null,
      editsOnMessage: 0,
      moves: sql`${livingMessages.moves} + 1`,
      pinned: false,
      leaseUntil: null,
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        eq(livingMessages.conversationId, input.conversationId),
        eq(livingMessages.kind, "board")
      )
    );
}

/**
 * When a card of any job of theirs last went again at the bottom of the chat: the person's last new
 * progress message, which the cadence holds to one every 2 minutes (BD2).
 */
export async function lastMoveInConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ at: max(livingMessages.lastMovedAt) })
    .from(livingMessages)
    .where(
      and(
        eq(livingMessages.conversationId, conversationId),
        isNotNull(livingMessages.lastMovedAt)
      )
    );
  return row?.at ?? undefined;
}

// A message of theirs, for a reaction on it ---------------------------------------------------------

/** Their own message a reaction landed on, by the provider's ids (BD4). */
export async function inboundByProviderId<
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
    .select({
      id: conversationMessages.id,
      conversationId: conversationMessages.conversationId,
      body: conversationMessages.body,
      createdAt: conversationMessages.createdAt,
      userId: conversations.userId,
      market: conversations.market,
      deliveryHint: conversations.deliveryHint,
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
        eq(conversationMessages.direction, "in"),
        eq(conversationMessages.providerMessageId, input.providerMessageId)
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row;
}

/** A message of ours, by its row, for a shortcut's tap that names it. */
export async function messageById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly id: bigint }
) {
  const [row] = await database
    .select({
      id: conversationMessages.id,
      body: conversationMessages.body,
      direction: conversationMessages.direction,
      createdAt: conversationMessages.createdAt,
      providerMessageId: conversationMessages.providerMessageId,
      idempotencyKey: conversationMessages.idempotencyKey,
      turnKey: conversationMessages.turnKey,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.id, input.id)
      )
    )
    .limit(1);
  return row;
}

// The turn under way --------------------------------------------------------------------------------

/** The turn still running in this conversation, newest first, for a stop that ends it (BD6). */
export async function openTurnOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      turnKey: conversationTurns.turnKey,
      createdAt: conversationTurns.createdAt,
    })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, conversationId),
        isNull(conversationTurns.outcome)
      )
    )
    .orderBy(desc(conversationTurns.createdAt))
    .limit(1);
  return row;
}

// Sends that can still be taken back --------------------------------------------------------------

type SendHoldKind = (typeof sendHoldKinds)[number];

/** A send of theirs starts its window (BD3). */
export async function createSendHold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly kind: SendHoldKind;
    readonly until: number;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const [row] = await database
    .insert(sendHolds)
    .values({
      conversationId: input.conversationId,
      kind: input.kind,
      until: new Date(input.until),
      createdAt: at,
      updatedAt: at,
    })
    .returning({ id: sendHolds.id });
  if (!row) throw new Error("The send could not be held.");
  return row.id;
}

/** Where a held send stands now. */
export async function sendHoldOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(sendHolds)
    .where(eq(sendHolds.id, id))
    .limit(1);
  return row;
}

/**
 * Taken back, if it still can be: true only while it is held and inside its window, so a tap that
 * lands after it went says so, and never stops something already on its way.
 */
export async function undoSendHold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly conversationId: string;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const [row] = await database
    .update(sendHolds)
    .set({ status: "undone", updatedAt: at })
    .where(
      and(
        eq(sendHolds.id, input.id),
        eq(sendHolds.conversationId, input.conversationId),
        eq(sendHolds.status, "holding"),
        gt(sendHolds.until, at)
      )
    )
    .returning({ id: sendHolds.id });
  return row !== undefined;
}

/**
 * Out of its window: claimed for sending, once, unless it was undone first. False means an undo got
 * there first, or another try has it.
 */
export async function claimHeldSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly now: number }
) {
  const [row] = await database
    .update(sendHolds)
    .set({ status: "sending", updatedAt: new Date(input.now) })
    .where(and(eq(sendHolds.id, input.id), eq(sendHolds.status, "holding")))
    .returning({ id: sendHolds.id });
  return row !== undefined;
}

export async function finishHeldSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly status: "sent" | "failed";
    readonly now: number;
  }
) {
  await database
    .update(sendHolds)
    .set({ status: input.status, updatedAt: new Date(input.now) })
    .where(eq(sendHolds.id, input.id));
}

/** The newest send of theirs still inside its window, for an "undo" typed with no button. */
export async function openSendHoldOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly now: number }
) {
  const [row] = await database
    .select()
    .from(sendHolds)
    .where(
      and(
        eq(sendHolds.conversationId, input.conversationId),
        eq(sendHolds.status, "holding"),
        gt(sendHolds.until, new Date(input.now))
      )
    )
    .orderBy(desc(sendHolds.createdAt))
    .limit(1);
  return row;
}

/** Holds kept a day at most: what they were for has gone or been taken back by then. */
export async function deleteOldSendHolds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: number) {
  await database
    .delete(sendHolds)
    .where(lt(sendHolds.createdAt, new Date(now - 24 * 60 * 60 * 1000)));
}

// A topic per errand -------------------------------------------------------------------------------

/** The topic an errand's work goes to, by the row that holds its work (BD5), on 7A's errand. */
export async function threadOfSource<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly sourceId: string }
) {
  const [row] = await database
    .select({ id: errands.id, threadId: errands.threadId })
    .from(errands)
    .where(
      and(
        eq(errands.conversationId, input.conversationId),
        eq(errands.sourceId, input.sourceId),
        isNotNull(errands.threadId)
      )
    )
    .limit(1);
  return row?.threadId ?? undefined;
}

/** The topic is the errand's from now on: every send about it goes there. */
export async function setErrandThread<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly sourceId: string;
    readonly threadId: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(errands)
    .set({ threadId: input.threadId, updatedAt: new Date(input.now) })
    .where(
      and(
        eq(errands.conversationId, input.conversationId),
        eq(errands.sourceId, input.sourceId),
        isNull(errands.threadId)
      )
    )
    .returning({ id: errands.id });
  return row !== undefined;
}

/** The errand a topic is, by the topic's id, for a message they sent inside it (BD5, XA7). */
export async function errandOfThread<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly threadId: string }
) {
  const [row] = await database
    .select({ id: errands.id })
    .from(errands)
    .where(
      and(
        eq(errands.conversationId, input.conversationId),
        eq(errands.threadId, input.threadId)
      )
    )
    .limit(1);
  return row?.id;
}

/** Whether a conversation has a topic of its own for any errand, so a send can skip the look-up. */
export async function hasErrandThreads<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ id: errands.id })
    .from(errands)
    .where(
      and(
        eq(errands.conversationId, conversationId),
        isNotNull(errands.threadId)
      )
    )
    .limit(1);
  return row !== undefined;
}

// Our own messages about something they asked us to forget ------------------------------------------

/**
 * What we sent them that might say any of these (BD10), split by whether the channel can still take
 * it back (Telegram: 48 hours): the provider's ids of the recent ones, every bubble and picture of
 * each, and how many older ones say it too, which stay on their screen. Read before the transcript
 * forgets the words, since after that nothing here could find them. The words are sealed at rest
 * (DAR3), so every message we sent in the conversation is read and `mentionsTerms` decides, as it
 * decided on what the database's `ILIKE` found before.
 */
export async function ourMessagesAbout<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly terms: readonly string[];
    readonly now: number;
    readonly windowMs: number;
  }
) {
  if (input.terms.length === 0) return { recent: [], recentRows: [], older: 0 };
  const found = await database
    .select({
      body: conversationMessages.body,
      providerMessageId: conversationMessages.providerMessageId,
      laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        eq(conversationMessages.status, "sent")
      )
    );
  // Only a message that says it as a word: "Sam" takes back nothing about a Samsung EMI.
  const rows = found.filter((row) => mentionsTerms(row.body, input.terms));
  const since = input.now - input.windowMs;
  const recent = new Set<string>();
  // Each row inside the window with its words and every message it went as, so a forget can tell
  // a message about it from one that names it in passing (BST6).
  const recentRows: { readonly body: string; readonly ids: string[] }[] = [];
  for (const row of rows) {
    if (row.createdAt.getTime() <= since) continue;
    const ids = [
      ...(row.providerMessageId === null ? [] : [row.providerMessageId]),
      ...(row.laterProviderMessageIds ?? []),
    ];
    for (const id of ids) recent.add(id);
    recentRows.push({ body: row.body, ids });
  }
  return {
    recent: [...recent],
    recentRows,
    older: rows.filter(({ createdAt }) => createdAt.getTime() <= since).length,
  };
}

/**
 * What we sent them in this conversation since a moment (B4's time window and conversation scopes),
 * split as `ourMessagesAbout` splits it. Read before the transcript goes, since it holds the ids.
 */
export async function ourMessagesSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly from: Date;
    readonly terms: readonly string[];
    readonly now: number;
    readonly windowMs: number;
  }
) {
  const found = await database
    .select({
      body: conversationMessages.body,
      providerMessageId: conversationMessages.providerMessageId,
      laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        eq(conversationMessages.status, "sent"),
        gte(conversationMessages.createdAt, input.from)
      )
    );
  const rows =
    input.terms.length === 0
      ? found
      : found.filter((row) => mentionsTerms(row.body, input.terms));
  const since = input.now - input.windowMs;
  const recent = new Set<string>();
  for (const row of rows) {
    if (row.createdAt.getTime() <= since) continue;
    if (row.providerMessageId !== null) recent.add(row.providerMessageId);
    for (const id of row.laterProviderMessageIds ?? []) recent.add(id);
  }
  return {
    recent: [...recent],
    older: rows.filter(({ createdAt }) => createdAt.getTime() <= since).length,
  };
}

// A group page's link, stopped from the owner's own chat -------------------------------------------

/**
 * Stops the share link of a page made in a group, for the person it was made for, from their own
 * chat (BD11, PR7's limit). Whether a link was out to stop.
 */
export async function unshareGroupPage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly userId: string }
) {
  const [row] = await database
    .update(madeFiles)
    .set({ shareTokenHash: null, shareExpiresAt: null })
    .where(
      and(
        eq(madeFiles.id, input.id),
        eq(madeFiles.userId, input.userId),
        eq(madeFiles.kind, "page"),
        isNotNull(madeFiles.shareTokenHash)
      )
    )
    .returning({ id: madeFiles.id });
  return row !== undefined;
}
