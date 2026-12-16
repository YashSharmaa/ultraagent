/**
 * One person across channels (wave 8, 8F; decisions ID1 to ID7), on any replica. A pairing is made
 * in the home chat, presented by the chat that sends its code back, and settled by the home chat's
 * yes or no, each one atomic statement or one transaction, so two replicas never both act on it.
 * Linking moves the joining identity, and its chat, onto the home account, so memory, errands, the
 * board, connections and every rule about the person read one account from then on. Nothing here
 * merges two accounts that both hold things: a joiner that keeps anything of its own is refused.
 *
 * Handing an errand over moves the rows its work lives on to another of their chats, so whatever it
 * says next goes there. The urgent ladder's rows watch one message each for a sign it was seen.
 */
import { createHash, randomInt } from "node:crypto";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  notExists,
  notInArray,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { decideLink, pairingLimits } from "@core/identity/pairing";
import type { LinkDecision, LinkRefusal } from "@core/identity/pairing";
import { parseMemoryDocument } from "@core/rights/memory";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { user } from "../schema/auth";
import { markPersonMinor } from "./age";
import {
  channelPairingMisses,
  channelPairings,
  urgentClimbs,
} from "../schema/channel-links";
import { automations } from "../schema/automations";
import {
  chainJournal,
  chainSteps,
  chains,
  errandGrants,
} from "../schema/chains";
import { connectorAccounts } from "../schema/connectors";
import { errands } from "../schema/errands";
import { groupChats } from "../schema/groups";
import { livingMessages } from "../schema/living";
import { channelProfiles } from "../schema/portal";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
  memoryDocuments,
} from "../schema/messaging";
import { monitors } from "../schema/monitors";
import {
  scheduleConversationChannels,
  scheduledAgentJobs,
} from "../schema/schedules";
import { backgroundTasks } from "../schema/tasks";
import { vaultItems } from "../schema/vault";
import { recordTurnProgress } from "./messaging";
import type { MessagingDatabase } from "./messaging";

type Pairing = typeof channelPairings.$inferSelect;

/** Keyed to the channel, so the same six digits mean nothing on another. */
function pairCodeHash(forChannel: string, code: string) {
  return createHash("sha256")
    .update(`channel-pairing\u0000${forChannel}\u0000${code}`)
    .digest("hex");
}

function sixDigits() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** The closed key a moved-away chat keeps, so its old id is free and nothing reaches it again. */
function closedKey(providerConversationId: string, at: number) {
  return `closed:${String(at)}:${providerConversationId}`;
}

// Pairings --------------------------------------------------------------------------------------

/**
 * A new code for this home chat and that channel. Any open code it had for that channel goes, so
 * one chat has at most one code out per channel. A clash with another open code on the channel is
 * drawn again.
 */
export async function startPairing<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly homeUserId: string;
    readonly homeChannel: string;
    readonly homeExternalId: string;
    readonly homeConversationId: string;
    readonly market: string;
    readonly forChannel: string;
    readonly now: number;
  }
) {
  const now = new Date(input.now);
  await database
    .update(channelPairings)
    .set({ state: "expired", updatedAt: now })
    .where(
      and(
        eq(channelPairings.homeConversationId, input.homeConversationId),
        eq(channelPairings.forChannel, input.forChannel),
        inArray(channelPairings.state, ["waiting", "presented"])
      )
    );
  /* oxlint-disable eslint/no-await-in-loop -- A clash is one in a million, and is drawn again. */
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = sixDigits();
    const [row] = await database
      .insert(channelPairings)
      .values({
        homeUserId: input.homeUserId,
        homeChannel: input.homeChannel,
        homeExternalId: input.homeExternalId,
        homeConversationId: input.homeConversationId,
        market: input.market,
        forChannel: input.forChannel,
        codeHash: pairCodeHash(input.forChannel, code),
        expiresAt: new Date(input.now + pairingLimits.waitingMs),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: channelPairings.id });
    if (row) return { id: row.id, code };
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error("No pairing code could be drawn.");
}

/** The open pairing this code names on this channel, if it is still waiting. */
export async function waitingPairingFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly forChannel: string;
    readonly code: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .select()
    .from(channelPairings)
    .where(
      and(
        eq(channelPairings.forChannel, input.forChannel),
        eq(
          channelPairings.codeHash,
          pairCodeHash(input.forChannel, input.code)
        ),
        eq(channelPairings.state, "waiting"),
        gt(channelPairings.expiresAt, new Date(input.now))
      )
    )
    .limit(1);
  return row;
}

/**
 * The code came back from this chat. One replica wins: the row moves from waiting to presented, and
 * the home chat now has the time the yes can take. Undefined when someone else got there first.
 */
export async function presentPairing<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly joinerExternalId: string;
    readonly joinerUserId: string;
    readonly joinerConversationId: string;
    readonly replacesExternalId?: string | undefined;
    readonly now: number;
  }
) {
  const now = new Date(input.now);
  const [row] = await database
    .update(channelPairings)
    .set({
      state: "presented",
      joinerExternalId: input.joinerExternalId,
      joinerUserId: input.joinerUserId,
      joinerConversationId: input.joinerConversationId,
      replacesExternalId: input.replacesExternalId ?? null,
      expiresAt: new Date(input.now + pairingLimits.presentedMs),
      updatedAt: now,
    })
    .where(
      and(
        eq(channelPairings.id, input.id),
        eq(channelPairings.state, "waiting"),
        gt(channelPairings.expiresAt, now)
      )
    )
    .returning();
  return row;
}

/** Which message asked at home, so a typed yes answers that question and no other. */
export async function notePairingQuestion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly questionKey: string }
) {
  await database
    .update(channelPairings)
    .set({ questionKey: input.questionKey })
    .where(eq(channelPairings.id, input.id));
}

export async function readPairing<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(channelPairings)
    .where(eq(channelPairings.id, id))
    .limit(1);
  return row;
}

/** The question waiting on a yes in this home chat, if one is. */
export async function presentedPairingAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly homeConversationId: string; readonly now: number }
) {
  const [row] = await database
    .select()
    .from(channelPairings)
    .where(
      and(
        eq(channelPairings.homeConversationId, input.homeConversationId),
        eq(channelPairings.state, "presented"),
        gt(channelPairings.expiresAt, new Date(input.now))
      )
    )
    .orderBy(desc(channelPairings.updatedAt))
    .limit(1);
  return row;
}

/** A no, or a pairing that ran out. Only an open one moves, so a late tap changes nothing. */
export async function settlePairing<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly state: "declined" | "expired";
    readonly now: number;
  }
) {
  const [row] = await database
    .update(channelPairings)
    .set({ state: input.state, updatedAt: new Date(input.now) })
    .where(
      and(
        eq(channelPairings.id, input.id),
        inArray(channelPairings.state, ["waiting", "presented"])
      )
    )
    .returning();
  return row;
}

/** A wrong code from this sender. The count starts again once its hour is over. */
export async function noteMissedCode<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly subjectHash: string;
    readonly now: number;
  }
) {
  const now = new Date(input.now);
  const windowStart = new Date(input.now - pairingLimits.missWindowMs);
  const [row] = await database
    .insert(channelPairingMisses)
    .values({
      channel: input.channel,
      subjectHash: input.subjectHash,
      misses: 1,
      since: now,
    })
    .onConflictDoUpdate({
      target: [channelPairingMisses.channel, channelPairingMisses.subjectHash],
      set: {
        misses: sql`CASE WHEN ${channelPairingMisses.since} < ${windowStart} THEN 1 ELSE ${channelPairingMisses.misses} + 1 END`,
        since: sql`CASE WHEN ${channelPairingMisses.since} < ${windowStart} THEN ${now} ELSE ${channelPairingMisses.since} END`,
      },
    })
    .returning({ misses: channelPairingMisses.misses });
  return row?.misses ?? 1;
}

/** Whether this sender has used up its wrong codes for the hour. */
export async function missedTooOften<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly subjectHash: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .select({ misses: channelPairingMisses.misses })
    .from(channelPairingMisses)
    .where(
      and(
        eq(channelPairingMisses.channel, input.channel),
        eq(channelPairingMisses.subjectHash, input.subjectHash),
        gt(
          channelPairingMisses.since,
          new Date(input.now - pairingLimits.missWindowMs)
        )
      )
    )
    .limit(1);
  return (row?.misses ?? 0) >= pairingLimits.missesPerHour;
}

/**
 * Whether an account keeps anything of its own a link would have to merge: memory, errands, work
 * running, watches, routines, saved details or a connected account. A chat that only got through
 * the door and said a few things holds none of these, and can join.
 */
export async function holdsAnythingOwn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
  const [errand, task, watch, routine, connected, saved, documents] =
    await Promise.all([
      database
        .select({ id: errands.id })
        .from(errands)
        .where(eq(errands.userId, userId))
        .limit(1),
      database
        .select({ id: backgroundTasks.id })
        .from(backgroundTasks)
        .where(eq(backgroundTasks.userId, userId))
        .limit(1),
      database
        .select({ id: monitors.id })
        .from(monitors)
        .where(eq(monitors.workspaceId, workspaceId))
        .limit(1),
      database
        .select({ id: scheduledAgentJobs.id })
        .from(scheduledAgentJobs)
        .where(eq(scheduledAgentJobs.workspaceId, workspaceId))
        .limit(1),
      database
        .select({ provider: connectorAccounts.provider })
        .from(connectorAccounts)
        .where(eq(connectorAccounts.userId, userId))
        .limit(1),
      database
        .select({ id: vaultItems.id })
        .from(vaultItems)
        .where(eq(vaultItems.workspaceId, workspaceId))
        .limit(1),
      database
        .select({ content: memoryDocuments.content })
        .from(memoryDocuments)
        .where(eq(memoryDocuments.workspaceId, workspaceId)),
    ]);
  return (
    errand.length > 0 ||
    task.length > 0 ||
    watch.length > 0 ||
    routine.length > 0 ||
    connected.length > 0 ||
    saved.length > 0 ||
    documents.some(
      ({ content }) => parseMemoryDocument(content).entries.length > 0
    )
  );
}

export type LinkResult =
  | {
      readonly outcome: "linked" | "moved";
      readonly pairing: Pairing;
      /** The chat the old account on that channel had, now closed, for a move. */
      readonly closedConversationId?: string | undefined;
    }
  | {
      readonly outcome: "refused";
      readonly reason: LinkRefusal | "not_open" | "moved_since";
    };

/**
 * The yes at home, done. In one transaction, under both identities' locks in one order: the pairing
 * is still presented and theirs, the decision still says yes, and then the joining identity and its
 * direct chats move onto the home account, the account it came from is left empty (and goes once
 * nothing runs in it), and for a move the old identity on that channel is closed: its errands come
 * to the new chat, its chat keeps its history under a closed key, and the identity goes.
 */
export async function linkPairing<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    /** The joiner's keyed hash, which errands that move to it are kept under. */
    readonly joinerSubjectHash: string;
    readonly now: number;
  }
): Promise<LinkResult> {
  return database.transaction(async (transaction) => {
    const [pairing] = await transaction
      .select()
      .from(channelPairings)
      .where(eq(channelPairings.id, input.id))
      .for("update")
      .limit(1);
    if (
      pairing?.state !== "presented" ||
      pairing.expiresAt.getTime() <= input.now ||
      pairing.joinerExternalId === null ||
      pairing.joinerUserId === null
    ) {
      return { outcome: "refused", reason: "not_open" } as const;
    }
    const keys = [
      `${pairing.homeChannel}:${pairing.homeExternalId}`,
      `${pairing.forChannel}:${pairing.joinerExternalId}`,
    ].toSorted();
    for (const key of keys) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Taken in one order, so two links cannot deadlock.
      await transaction.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
      );
    }
    const [home, joiner] = await Promise.all([
      transaction
        .select()
        .from(channelIdentities)
        .where(
          and(
            eq(channelIdentities.channel, pairing.homeChannel),
            eq(channelIdentities.externalId, pairing.homeExternalId)
          )
        )
        .limit(1),
      transaction
        .select()
        .from(channelIdentities)
        .where(
          and(
            eq(channelIdentities.channel, pairing.forChannel),
            eq(channelIdentities.externalId, pairing.joinerExternalId)
          )
        )
        .limit(1),
    ]);
    const homeIdentity = home[0];
    const joinerIdentity = joiner[0];
    if (
      !homeIdentity ||
      !joinerIdentity ||
      homeIdentity.userId !== pairing.homeUserId ||
      joinerIdentity.userId !== pairing.joinerUserId
    ) {
      return { outcome: "refused", reason: "moved_since" } as const;
    }
    const homeIdentities = await transaction
      .select({
        channel: channelIdentities.channel,
        externalId: channelIdentities.externalId,
      })
      .from(channelIdentities)
      .where(eq(channelIdentities.userId, homeIdentity.userId));
    const decision: LinkDecision = decideLink({
      home: homeIdentity,
      joiner: joinerIdentity,
      forChannel: pairing.forChannel,
      homeIdentities,
      joinerHoldsOwn: await holdsAnythingOwn(
        transaction,
        joinerIdentity.userId
      ),
    });
    if (decision.outcome === "refuse") {
      return { outcome: "refused", reason: decision.reason } as const;
    }
    const folded = joinerIdentity.userId;
    let closedConversationId: string | undefined;
    if (decision.outcome === "move") {
      closedConversationId = await closeIdentity(transaction, {
        userId: homeIdentity.userId,
        channel: pairing.forChannel,
        externalId: decision.replaces.externalId,
        toConversationId: pairing.joinerConversationId ?? undefined,
        toSubjectHash: input.joinerSubjectHash,
        now: input.now,
      });
    }
    await transaction
      .update(channelIdentities)
      .set({ userId: homeIdentity.userId })
      .where(
        and(
          eq(channelIdentities.channel, joinerIdentity.channel),
          eq(channelIdentities.externalId, joinerIdentity.externalId)
        )
      );
    await transaction
      .update(conversations)
      .set({ userId: homeIdentity.userId })
      .where(
        and(
          eq(conversations.userId, folded),
          eq(conversations.channel, joinerIdentity.channel)
        )
      );
    // The account it came from keeps no number, and goes once nothing runs in it.
    await transaction
      .update(user)
      .set({ phoneNumber: null, phoneNumberVerified: null })
      .where(eq(user.id, folded));
    // The home account holds the verified number where it held none.
    if (joinerIdentity.phoneE164) {
      await transaction
        .update(user)
        .set({
          phoneNumber: joinerIdentity.phoneE164,
          phoneNumberVerified: true,
        })
        .where(and(eq(user.id, homeIdentity.userId), isNull(user.phoneNumber)));
    }
    // One person has one age: what one chat established, the other that knew nothing takes (ID4),
    // and under age on either side beats adult on the other, on every chat they now are (A2B1).
    if (
      joinerIdentity.ageStatus === "minor" ||
      homeIdentity.ageStatus === "minor"
    ) {
      const stopped =
        joinerIdentity.ageStatus === "minor" ? joinerIdentity : homeIdentity;
      await markPersonMinor(transaction, {
        userId: homeIdentity.userId,
        phoneE164: joinerIdentity.phoneE164 ?? homeIdentity.phoneE164,
        method: stopped.ageMethod ?? "linked",
      });
    } else if (
      joinerIdentity.ageStatus === "unknown" &&
      homeIdentity.ageStatus !== "unknown"
    ) {
      await transaction
        .update(channelIdentities)
        .set({
          ageStatus: homeIdentity.ageStatus,
          ageMethod: "linked",
          ageCheckedAt: homeIdentity.ageCheckedAt ?? new Date(input.now),
        })
        .where(
          and(
            eq(channelIdentities.channel, joinerIdentity.channel),
            eq(channelIdentities.externalId, joinerIdentity.externalId)
          )
        );
    } else if (
      homeIdentity.ageStatus === "unknown" &&
      joinerIdentity.ageStatus !== "unknown"
    ) {
      await transaction
        .update(channelIdentities)
        .set({
          ageStatus: joinerIdentity.ageStatus,
          ageMethod: "linked",
          ageCheckedAt: joinerIdentity.ageCheckedAt ?? new Date(input.now),
        })
        .where(
          and(
            eq(channelIdentities.channel, homeIdentity.channel),
            eq(channelIdentities.externalId, homeIdentity.externalId)
          )
        );
    }
    // Each is the other's second route now (the same column a number fills, V10's second channel).
    await transaction
      .update(channelIdentities)
      .set({ secondChannel: joinerIdentity.channel })
      .where(
        and(
          eq(channelIdentities.channel, homeIdentity.channel),
          eq(channelIdentities.externalId, homeIdentity.externalId)
        )
      );
    await transaction
      .update(channelIdentities)
      .set({ secondChannel: homeIdentity.channel })
      .where(
        and(
          eq(channelIdentities.channel, joinerIdentity.channel),
          eq(channelIdentities.externalId, joinerIdentity.externalId)
        )
      );
    const [linked] = await transaction
      .update(channelPairings)
      .set({
        state: "linked",
        foldedUserId: folded,
        updatedAt: new Date(input.now),
      })
      .where(eq(channelPairings.id, pairing.id))
      .returning();
    return {
      outcome: decision.outcome === "move" ? "moved" : "linked",
      pairing: linked ?? pairing,
      closedConversationId,
    } as const;
  });
}

/**
 * A moved-away identity on this channel: its open errands go to the new chat, its chat keeps its
 * history under a closed key (so the old account, if it ever writes again, is a stranger with no
 * memory), and the identity itself goes. The chat it had, by id.
 */
async function closeIdentity<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly channel: string;
    readonly externalId: string;
    readonly toConversationId: string | undefined;
    readonly toSubjectHash: string | undefined;
    readonly now: number;
  }
) {
  const [old] = await database
    .select({
      id: conversations.id,
      providerConversationId: conversations.providerConversationId,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.userId, input.userId),
        eq(conversations.channel, input.channel),
        eq(conversations.providerConversationId, input.externalId)
      )
    )
    .limit(1);
  if (old && input.toConversationId) {
    const open = await database
      .select({ id: errands.id })
      .from(errands)
      .where(and(eq(errands.conversationId, old.id), isNull(errands.endedAt)));
    for (const errand of open) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each its own few rows, in one transaction.
      await moveErrandRows(database, {
        errandId: errand.id,
        toConversationId: input.toConversationId,
        toChannel: input.channel,
        toSubjectHash: input.toSubjectHash,
      });
    }
  }
  if (old) {
    await database
      .update(conversations)
      .set({
        providerConversationId: closedKey(
          old.providerConversationId,
          input.now
        ),
      })
      .where(eq(conversations.id, old.id));
  }
  await database
    .delete(channelIdentities)
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        eq(channelIdentities.userId, input.userId)
      )
    );
  return old?.id;
}

/** Pairings that settled or ran out a day ago, gone, and open ones past their time marked so. */
export async function purgeSettledPairings<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: number) {
  const nowDate = new Date(now);
  await database
    .update(channelPairings)
    .set({ state: "expired", updatedAt: nowDate })
    .where(
      and(
        inArray(channelPairings.state, ["waiting", "presented"]),
        lte(channelPairings.expiresAt, nowDate)
      )
    );
  await database.delete(channelPairings).where(
    and(
      notInArray(channelPairings.state, ["waiting", "presented"]),
      lt(channelPairings.updatedAt, new Date(now - 24 * 60 * 60 * 1000)),
      // An emptied account still to delete keeps its row until it has gone.
      isNull(channelPairings.foldedUserId)
    )
  );
  await database
    .delete(channelPairingMisses)
    .where(
      lt(channelPairingMisses.since, new Date(now - pairingLimits.missWindowMs))
    );
}

/**
 * Accounts a link emptied, once nothing runs in them any more: no identity, no chat, and an hour
 * since, so a session that was mid-turn has ended. The row that named it goes with it.
 */
export async function foldedAccountsDue<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: number) {
  return database
    .select({
      pairingId: channelPairings.id,
      userId: channelPairings.foldedUserId,
    })
    .from(channelPairings)
    .where(
      and(
        eq(channelPairings.state, "linked"),
        sql`${channelPairings.foldedUserId} IS NOT NULL`,
        lt(channelPairings.updatedAt, new Date(now - 60 * 60 * 1000)),
        notExists(
          database
            .select({ one: sql`1` })
            .from(channelIdentities)
            .where(eq(channelIdentities.userId, channelPairings.foldedUserId))
        ),
        notExists(
          database
            .select({ one: sql`1` })
            .from(conversations)
            .where(eq(conversations.userId, channelPairings.foldedUserId))
        )
      )
    )
    .limit(20);
}

/** The emptied account goes, with whatever its keys take with it, and the pairing row after it. */
export async function deleteFoldedAccount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly pairingId: string; readonly userId: string }
) {
  await database.transaction(async (transaction) => {
    const [still] = await transaction
      .select({ one: sql`1` })
      .from(channelIdentities)
      .where(eq(channelIdentities.userId, input.userId))
      .limit(1);
    if (still) return;
    await transaction.delete(user).where(eq(user.id, input.userId));
    await transaction
      .update(channelPairings)
      .set({ foldedUserId: null })
      .where(eq(channelPairings.id, input.pairingId));
  });
}

// One person's chats -----------------------------------------------------------------------------

/**
 * Every direct chat of this account on every channel: not a group, and not one a move closed. With
 * `lastInbound`, the newest message they sent in each, for the ladder's order.
 */
export async function directChatsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  userId: string,
  options: { readonly lastInbound?: boolean } = {}
) {
  const rows = await database
    .select({
      id: conversations.id,
      channel: conversations.channel,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
      market: conversations.market,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.userId, userId),
        sql`${conversations.providerConversationId} NOT LIKE 'closed:%'`,
        notExists(
          database
            .select({ one: sql`1` })
            .from(groupChats)
            .where(
              and(
                eq(groupChats.channel, conversations.channel),
                eq(
                  groupChats.providerConversationId,
                  conversations.providerConversationId
                )
              )
            )
        )
      )
    );
  if (options.lastInbound !== true || rows.length < 2) {
    return rows.map((row) => Object.assign(row, { lastInboundAt: undefined }));
  }
  const latest = await database
    .select({
      conversationId: conversationMessages.conversationId,
      at: sql<Date | string | null>`max(${conversationMessages.createdAt})`,
    })
    .from(conversationMessages)
    .where(
      and(
        inArray(
          conversationMessages.conversationId,
          rows.map(({ id }) => id)
        ),
        eq(conversationMessages.direction, "in")
      )
    )
    .groupBy(conversationMessages.conversationId);
  return rows.map((row) => {
    const at = latest.find((entry) => entry.conversationId === row.id)?.at;
    return Object.assign(row, {
      lastInboundAt: at === null || at === undefined ? undefined : new Date(at),
    });
  });
}

/** Every identity of this account, one a channel at most. */
export async function identitiesOfAccount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  return database
    .select({
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
    })
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, userId));
}

/** The identity this account has on a channel, now that it can have one on each. */
export async function identityOn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly channel: string }
) {
  const [row] = await database
    .select()
    .from(channelIdentities)
    .where(
      and(
        eq(channelIdentities.userId, input.userId),
        eq(channelIdentities.channel, input.channel)
      )
    )
    .limit(1);
  return row;
}

// Handing an errand over -------------------------------------------------------------------------

/**
 * The rows an errand's work lives on, pointed at another chat: the errand itself, a job's whole task
 * tree, a watch's monitor or a routine's or reminder's schedule. Its topic and the message it
 * answered stay behind, since neither exists in the other chat, and its card there is settled, so
 * nothing edits it again; the new chat gets its own card at the next change.
 */
async function moveErrandRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly errandId: string;
    readonly toConversationId: string;
    readonly toChannel: string;
    readonly toSubjectHash: string | undefined;
  }
) {
  const [errand] = await database
    .select()
    .from(errands)
    .where(eq(errands.id, input.errandId))
    .limit(1);
  if (!errand) return undefined;
  const subject = input.toSubjectHash ?? errand.subjectHash;
  await database
    .update(errands)
    .set({
      conversationId: input.toConversationId,
      channel: input.toChannel,
      subjectHash: subject,
      threadId: null,
      originMessageId: null,
      updatedAt: new Date(),
    })
    .where(eq(errands.id, errand.id));
  if (errand.kind === "job") {
    await database
      .update(backgroundTasks)
      .set({
        conversationId: input.toConversationId,
        channel: input.toChannel,
        subjectHash: subject,
        originMessageId: null,
      })
      .where(eq(backgroundTasks.rootId, errand.sourceId));
    await database
      .update(livingMessages)
      .set({ status: "settled", updatedAt: new Date() })
      .where(
        and(
          eq(livingMessages.conversationId, errand.conversationId),
          eq(livingMessages.subjectId, errand.sourceId),
          eq(livingMessages.status, "live")
        )
      );
  } else if (errand.kind === "watch") {
    await database
      .update(monitors)
      .set({
        conversationChannel: input.toChannel,
        conversationId: input.toConversationId,
      })
      .where(eq(monitors.id, errand.sourceId));
  } else if (errand.kind === "routine" || errand.kind === "reminder") {
    const channel = scheduleConversationChannels.find(
      (known) => known === input.toChannel
    );
    if (channel) {
      await database
        .update(scheduledAgentJobs)
        .set({
          conversationChannel: channel,
          conversationId: input.toConversationId,
        })
        .where(eq(scheduledAgentJobs.id, errand.sourceId));
    }
  } else if (errand.kind === "chain") {
    await moveChainRows(database, {
      chainId: errand.sourceId,
      fromConversationId: errand.conversationId,
      toConversationId: input.toConversationId,
      toChannel: input.toChannel,
      toSubjectHash: subject,
    });
  } else if (errand.kind === "automation") {
    await database
      .update(automations)
      .set({
        conversationId: input.toConversationId,
        channel: input.toChannel,
        subjectHash: subject,
        updatedAt: new Date(),
      })
      .where(eq(automations.id, errand.sourceId));
    // Its card in the chat it left is settled; the hand-over draws it again where it went.
    await settleLiving(database, errand.conversationId, [errand.sourceId]);
  }
  return { ...errand, fromConversationId: errand.conversationId };
}

/** A card kept up to date in a chat an errand has left, settled there: nothing redraws it. */
async function settleLiving<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  ids: readonly string[]
) {
  if (ids.length === 0) return;
  await database
    .update(livingMessages)
    .set({ status: "settled", updatedAt: new Date() })
    .where(
      and(
        eq(livingMessages.conversationId, conversationId),
        inArray(livingMessages.subjectId, [...ids]),
        eq(livingMessages.status, "live")
      )
    );
}

/**
 * A chain handed to another chat, with everything it speaks through: its own row (so its next
 * question, line and owed line go there), its journal and grants, the legs it has running and the
 * watches it armed (decisions ID6 and XD2). A question it already asked stays answerable where it was asked,
 * by a tap or in words, since the conductor reads that answer from the offer's row by its id; what it
 * says after that goes to the chat it was handed to. Nothing it finished is done again.
 */
async function moveChainRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly chainId: string;
    readonly fromConversationId: string;
    readonly toConversationId: string;
    readonly toChannel: string;
    readonly toSubjectHash: string;
  }
) {
  const moved = await database
    .update(chains)
    .set({
      conversationId: input.toConversationId,
      channel: input.toChannel,
      subjectHash: input.toSubjectHash,
      updatedAt: new Date(),
    })
    .where(eq(chains.id, input.chainId))
    .returning({ id: chains.id });
  if (moved.length === 0) return;
  await database
    .update(chainJournal)
    .set({ conversationId: input.toConversationId })
    .where(eq(chainJournal.chainId, input.chainId));
  await database
    .update(errandGrants)
    .set({ conversationId: input.toConversationId })
    .where(eq(errandGrants.chainId, input.chainId));
  const held = await database
    .select({ taskId: chainSteps.taskId, monitorId: chainSteps.monitorId })
    .from(chainSteps)
    .where(eq(chainSteps.chainId, input.chainId));
  const legs = held.flatMap(({ taskId }) => (taskId === null ? [] : [taskId]));
  const watches = held.flatMap(({ monitorId }) =>
    monitorId === null ? [] : [monitorId]
  );
  if (legs.length > 0) {
    await database
      .update(backgroundTasks)
      .set({
        conversationId: input.toConversationId,
        channel: input.toChannel,
        subjectHash: input.toSubjectHash,
        originMessageId: null,
      })
      .where(inArray(backgroundTasks.rootId, legs));
    await settleLiving(database, input.fromConversationId, legs);
  }
  if (watches.length > 0) {
    await database
      .update(monitors)
      .set({
        conversationChannel: input.toChannel,
        conversationId: input.toConversationId,
      })
      .where(inArray(monitors.id, watches));
  }
}

/**
 * "move #2 to iMessage": the errand by its number, still open and theirs, moved to their chat on that
 * channel. What it was, and which chat it left, come back so both chats can be told.
 */
export async function handOverErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly handle: number;
    readonly toConversationId: string;
    readonly toChannel: string;
    readonly toSubjectHash: string;
  }
) {
  return database.transaction(async (transaction) => {
    const [errand] = await transaction
      .select()
      .from(errands)
      .where(
        and(eq(errands.userId, input.userId), eq(errands.handle, input.handle))
      )
      .for("update")
      .limit(1);
    if (errand?.endedAt !== null) {
      return { outcome: "none" } as const;
    }
    if (errand.conversationId === input.toConversationId) {
      return { outcome: "already_there", errand } as const;
    }
    const moved = await moveErrandRows(transaction, {
      errandId: errand.id,
      toConversationId: input.toConversationId,
      toChannel: input.toChannel,
      toSubjectHash: input.toSubjectHash,
    });
    return moved
      ? ({ outcome: "moved", errand: moved } as const)
      : ({ outcome: "none" } as const);
  });
}

// The urgent ladder ------------------------------------------------------------------------------

/** An urgent message landed. Watched from now; the same message twice is one row. */
export async function watchUrgentSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly messageKey: string;
    readonly channel: string;
    readonly market: string;
    readonly kind: string;
    readonly sentAt: number;
  }
) {
  await database
    .insert(urgentClimbs)
    .values({
      userId: input.userId,
      conversationId: input.conversationId,
      messageKey: input.messageKey,
      channel: input.channel,
      market: input.market,
      kind: input.kind,
      sentAt: new Date(input.sentAt),
    })
    .onConflictDoNothing();
}

export async function waitingClimbs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly dueBefore: number; readonly limit: number }
) {
  return database
    .select()
    .from(urgentClimbs)
    .where(
      and(
        eq(urgentClimbs.state, "waiting"),
        lte(urgentClimbs.sentAt, new Date(input.dueBefore))
      )
    )
    .orderBy(urgentClimbs.sentAt)
    .limit(input.limit);
}

/** One replica takes it from waiting, and only that one climbs or settles it. */
export async function settleClimb<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly state: "climbed" | "settled";
    readonly reason: string;
    readonly climbedTo?: string | undefined;
  }
) {
  const [row] = await database
    .update(urgentClimbs)
    .set({
      state: input.state,
      reason: input.reason,
      climbedTo: input.climbedTo ?? null,
      updatedAt: new Date(),
    })
    .where(
      and(eq(urgentClimbs.id, input.id), eq(urgentClimbs.state, "waiting"))
    )
    .returning({ id: urgentClimbs.id });
  return row !== undefined;
}

/** Anything they sent on any of their chats after this, a tap and a reaction included. */
export async function heardFromSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly since: Date }
) {
  const [row] = await database
    .select({ one: sql`1` })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversations.userId, input.userId),
        eq(conversationMessages.direction, "in"),
        gt(conversationMessages.createdAt, input.since)
      )
    )
    .limit(1);
  return row !== undefined;
}

/** The message a climb watches, by its key: its words, as they went, and when. */
export async function climbedMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly messageKey: string }
) {
  const [row] = await database
    .select({
      body: conversationMessages.body,
      status: conversationMessages.status,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.idempotencyKey, input.messageKey)
      )
    )
    .limit(1);
  return row;
}

/** Settled climbs a day old, gone. */
export async function purgeSettledClimbs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: number) {
  await database
    .delete(urgentClimbs)
    .where(
      and(
        notInArray(urgentClimbs.state, ["waiting"]),
        lt(urgentClimbs.updatedAt, new Date(now - 24 * 60 * 60 * 1000))
      )
    );
}

/**
 * The next message in this chat starts a new session, under whichever account it now belongs to:
 * its newest turn that reached a session says the session is retired (`lastTurnEndedTheSession`).
 */
export async function retireSessionOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly reason: string }
) {
  const [row] = await database
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns)
    .where(
      and(
        eq(conversationTurns.conversationId, input.conversationId),
        sql`${conversationTurns.outcome} IS DISTINCT FROM 'quiet'`
      )
    )
    .orderBy(desc(conversationTurns.createdAt))
    .limit(1);
  if (!row) return false;
  await recordTurnProgress(database, row.turnKey, {
    tags: { session_retired: input.reason },
  });
  return true;
}

/**
 * The language their app is set to, as the channel says it (Telegram's `language_code`, ID9): kept
 * on their profile as the channel's, and never over one they stated or their device's from the page.
 */
export async function noteChannelLanguage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly language: string;
  }
) {
  await database
    .insert(channelProfiles)
    .values({
      channel: input.channel,
      externalId: input.externalId,
      language: input.language,
      languageSource: "channel",
      signup: "channel",
    })
    .onConflictDoUpdate({
      target: [channelProfiles.channel, channelProfiles.externalId],
      set: { language: input.language, languageSource: "channel" },
      setWhere: sql`${channelProfiles.languageSource} IS NULL OR ${channelProfiles.languageSource} = 'channel'`,
    });
}

// The one offer of a linked chat (decisions IMO1 to IMO10) ----------------------------------------

/**
 * What the one offer of another chat reads about the person behind a conversation, in one query:
 * their identity on this channel, what is known of their age, whether they were offered a second
 * chat before, and the kind of device their sign-up came from (IMO2). Undefined where the
 * conversation has no identity on the channel.
 */
export async function linkOfferFactsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly channel: string }
) {
  const [row] = await database
    .select({
      userId: channelIdentities.userId,
      externalId: channelIdentities.externalId,
      ageStatus: channelIdentities.ageStatus,
      ageAskedAt: channelIdentities.ageAskedAt,
      ageAskedAgainAt: channelIdentities.ageAskedAgainAt,
      offeredAt: channelIdentities.secondChannelOfferedAt,
      device: channelProfiles.device,
    })
    .from(conversations)
    .innerJoin(
      channelIdentities,
      and(
        eq(channelIdentities.userId, conversations.userId),
        eq(channelIdentities.channel, input.channel)
      )
    )
    .leftJoin(
      channelProfiles,
      and(
        eq(channelProfiles.channel, channelIdentities.channel),
        eq(channelProfiles.externalId, channelIdentities.externalId)
      )
    )
    .where(eq(conversations.id, input.conversationId))
    .limit(1);
  return row;
}

/**
 * The time of the claim, for whichever caller gets to offer them another chat of theirs, once an
 * identity (IMO4); undefined for every other caller. Unlike `claimSecondChannelOffer`, a route
 * written down by their number does not stop it: a route is no link, and it is what a Telegram
 * identity with a proved number always has.
 */
export async function claimLinkOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly channel: string; readonly externalId: string }
) {
  const [claimed] = await database
    .update(channelIdentities)
    .set({ secondChannelOfferedAt: sql`now()` })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        isNull(channelIdentities.secondChannelOfferedAt)
      )
    )
    .returning({ at: channelIdentities.secondChannelOfferedAt });
  return claimed?.at ?? undefined;
}

/**
 * The claim given back where the reply that was to carry the offer never went (IMO7), so the one
 * offer they get is one that reached them. Only the claim this caller made, by its time.
 */
export async function releaseLinkOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly claimedAt: Date;
  }
) {
  await database
    .update(channelIdentities)
    .set({ secondChannelOfferedAt: null })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        eq(channelIdentities.secondChannelOfferedAt, input.claimedAt)
      )
    );
}
