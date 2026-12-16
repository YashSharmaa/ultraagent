/**
 * What the sweep for help the agent thinks of itself reads: who is connected, where to reach
 * them, what it has already said, and who joined and never asked for anything. Whether anything
 * may go is still `reachPerson`'s, which reads it all again fresh. See `agent/lib/proactive`.
 */
import { and, desc, eq, gte, inArray, like, lt, min, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { nudgeAfterMs } from "@core/proactive/nudge";
import { connectorAccounts } from "../schema/connectors";
import { groupChats } from "../schema/groups";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
  memoryDocuments,
} from "../schema/messaging";
import { workspaceMemberships } from "../schema/workspaces";
import type { MessagingDatabase } from "./messaging";
import {
  helpKeyPrefix,
  precallKeyPrefix,
  proactiveKeyPrefix,
} from "./proactive";

/** The keys the nudges go under, per person and stage, once each, ever: `<uid>:first` and `<uid>`. */
const nudgeKeyPrefix = `${proactiveKeyPrefix}nudge:`;

/**
 * A sweep's worth of connected accounts that still work, the ones looked at longest ago first, and
 * stamped as looked at now, so the next sweep takes the next ones and nobody is always last (cold
 * audit 136: with an order by age alone, past 100 people the same 100 came round every sweep).
 * `help_looked_at` is NULL on a row made before migration 0072 or never looked at since: such a
 * row sorts first, then by when it was connected, which is the order every sweep took before. The
 * stamp only orders the sweep; whether anything may go is still `reachPerson`'s, read fresh.
 */
export async function takeConnectedForHelp<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly provider: string;
    readonly limit: number;
    readonly now: number;
  }
) {
  const rows = await database
    .select({
      userId: connectorAccounts.userId,
      market: connectorAccounts.market,
    })
    .from(connectorAccounts)
    .where(
      and(
        eq(connectorAccounts.provider, input.provider),
        eq(connectorAccounts.status, "active")
      )
    )
    .orderBy(
      sql`${connectorAccounts.helpLookedAt} ASC NULLS FIRST`,
      connectorAccounts.createdAt,
      connectorAccounts.userId
    )
    .limit(input.limit);
  if (rows.length > 0) {
    await database
      .update(connectorAccounts)
      .set({ helpLookedAt: new Date(input.now) })
      .where(
        and(
          eq(connectorAccounts.provider, input.provider),
          inArray(
            connectorAccounts.userId,
            rows.map(({ userId }) => userId)
          )
        )
      );
  }
  return rows;
}

/**
 * The thread they wrote in last that is theirs alone, never a room: what we start about one person
 * is not for a room to read (GR4, EQ5).
 */
export async function latestDirectConversationOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  return (await latestDirectChatOf(database, userId))?.id;
}

/** The same chat, with the channel it is on, for work set in it from outside a turn (AGB-p3-4). */
export async function latestDirectChatOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({ id: conversations.id, channel: conversations.channel })
    .from(conversations)
    .where(
      and(
        eq(conversations.userId, userId),
        sql`NOT EXISTS (SELECT 1 FROM ${groupChats} g WHERE g.channel = ${conversations.channel} AND g.provider_conversation_id = ${conversations.providerConversationId})`
      )
    )
    // By their newest message in it (`last_inbound_at` is written only by the purge, A2B5), then
    // the newest chat where none has a message yet.
    .orderBy(
      sql`(SELECT max(m.id) FROM conversation_messages m WHERE m.conversation_id = ${conversations.id} AND m.direction = 'in') DESC NULLS LAST`,
      desc(conversations.createdAt)
    )
    .limit(1);
  return row;
}

/**
 * A moment entry that is not done, as the line in a memory document starts (D's tag, plan 4.1):
 * `12: [moment 2026-11-13T10:00 interview] ...`, `[moment 2026-11-14 other_event asked]` or, with the
 * day they mentioned it (F13), `[moment 2026-11-14 exam said 2026-11-10]`. Only the
 * tag is matched, in the database, so no words of theirs leave it for this.
 */
const openMomentLine =
  "(^|\n)[0-9]+: (\\[[^]\n]*\\] )*\\[moment [0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2})? [a-z_]+( asked)?( said [0-9]{4}-[0-9]{2}-[0-9]{2})?\\]";

/**
 * The population a follow-up after a moment reads (EQ40): people with a moment in their memory
 * that is not done, whoever is connected to what, with the market of the thread they wrote in
 * last. A page at a time. Whether anything may go is still `reachPerson`'s.
 */
export async function listWithMoments<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly limit: number }
) {
  const rows = await database
    .select({
      userId: conversations.userId,
      market: conversations.market,
    })
    .from(memoryDocuments)
    .innerJoin(
      workspaceMemberships,
      eq(workspaceMemberships.workspaceId, memoryDocuments.workspaceId)
    )
    .innerJoin(
      conversations,
      sql`'better-auth:' || ${conversations.userId} = ${workspaceMemberships.userId}`
    )
    .where(sql`${memoryDocuments.content} ~ ${openMomentLine}`)
    .orderBy(
      desc(
        sql`coalesce(${conversations.lastInboundAt}, ${conversations.createdAt})`
      )
    )
    .limit(input.limit * 4);
  const seen = new Set<string>();
  return rows
    .filter(({ userId }) => {
      if (seen.has(userId)) return false;
      seen.add(userId);
      return true;
    })
    .slice(0, input.limit);
}

/** Every piece of help said to this person since then, by its key after the prefix. */
export async function helpSaidTo<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly since: Date }
) {
  const rows = await database
    .select({ key: conversationMessages.idempotencyKey })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversations.userId, input.userId),
        eq(conversationMessages.direction, "out"),
        like(conversationMessages.idempotencyKey, `${helpKeyPrefix}%`),
        inArray(conversationMessages.status, ["sending", "sent", "deferred"]),
        gte(conversationMessages.createdAt, input.since)
      )
    );
  // A follow-up's key ends in the number of the wording it used (EQ46), and the moment it was
  // about is said once whichever wording went, so it is found by both.
  return new Set(
    rows.flatMap(({ key }) => {
      if (!key) return [];
      const said = key.slice(helpKeyPrefix.length);
      const moment = /^(moment:[^:]+):v\d+$/u.exec(said)?.[1];
      return moment === undefined ? [said] : [said, moment];
    })
  );
}

/**
 * The nudges before a call that went to them since then, newest first, by key after the prefix
 * (PCN4, PCN7): which calls had one, and which warm line went last.
 */
export async function precallSaidTo<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly since: Date }
) {
  const rows = await database
    .select({ key: conversationMessages.idempotencyKey })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversations.userId, input.userId),
        eq(conversationMessages.direction, "out"),
        like(conversationMessages.idempotencyKey, `${precallKeyPrefix}%`),
        inArray(conversationMessages.status, ["sending", "sent", "deferred"]),
        gte(conversationMessages.createdAt, input.since)
      )
    )
    .orderBy(desc(conversationMessages.createdAt));
  return rows.flatMap(({ key }) =>
    key ? [key.slice(proactiveKeyPrefix.length)] : []
  );
}

/**
 * People who first got in inside this window, on whom no model has run a turn and who still have
 * a nudge due: never one who got the day's, and one who got the same day's only once a day has
 * passed since they joined, so nobody the sweep would skip fills the page (F16, C3B4; cold audit
 * 327). `hadFirst` says the same day's went. A ready answer to the first questions runs no turn,
 * so it is not a task.
 */
export async function listNudgeCandidates<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly joinedAfter: Date;
    /** The sweep's now: nobody who joins after it is looked at. */
    readonly joinedBefore: Date;
    readonly limit: number;
  }
) {
  const joined = min(channelIdentities.createdAt);
  const dayDueJoinedBefore = new Date(
    input.joinedBefore.getTime() - nudgeAfterMs
  );
  const sentUnder = (suffix: string) =>
    sql`EXISTS (SELECT 1 FROM ${conversationMessages} m JOIN ${conversations} c ON c.id = m.conversation_id WHERE c.user_id = ${channelIdentities.userId} AND m.idempotency_key = ${nudgeKeyPrefix} || ${channelIdentities.userId} || ${suffix})`;
  const hadFirst = sentUnder(":first");
  return (
    database
      .select({
        userId: channelIdentities.userId,
        joinedAt: joined,
        hadFirst: sql<boolean>`${hadFirst}`.mapWith(Boolean),
      })
      .from(channelIdentities)
      .where(
        and(
          sql`NOT EXISTS (SELECT 1 FROM ${conversationTurns} t JOIN ${conversations} c ON c.id = t.conversation_id WHERE c.user_id = ${channelIdentities.userId})`,
          // The day's went, so nothing more ever goes (ID10).
          sql`NOT ${sentUnder("")}`
        )
      )
      .groupBy(channelIdentities.userId)
      .having(
        and(
          gte(joined, input.joinedAfter),
          lt(joined, input.joinedBefore),
          // The same day's went, and the day's is not due until the day is up.
          sql`NOT (${hadFirst} AND ${joined} >= ${dayDueJoinedBefore.toISOString()}::timestamptz)`
        )
      )
      // The earliest first: those nearest the window's end are read before they age out of it,
      // however many who joined later the sweep passes over (cold audit 327).
      .orderBy(joined, channelIdentities.userId)
      .limit(input.limit)
  );
}
