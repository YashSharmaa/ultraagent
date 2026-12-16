/**
 * Circles and care on any replica (wave 9, 9A; decisions CR1 to CR14). Every move a tap can race on
 * (an invite's step, a scope's yes, a reminder's occurrence, an ask's answer, an ETA watch firing)
 * is one conditional statement, so of two taps or two replicas only one moves it. Nothing here
 * decides who may do what: the callers do, from the rows this returns.
 */
import { createHash } from "node:crypto";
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
  ne,
  notLike,
  or,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type {
  CircleRelation,
  CircleScope,
  InviteAsk,
} from "@core/circles/model";
import { uuidPrefixOf } from "@core/circles/keys";
import { relayRowPrefix } from "@core/circles/relay";
import type { RelayThing } from "@core/circles/relay";
import { mentionsTerms } from "@core/memory/edits";
import type { CareLanguage } from "@core/circles/copy";
import {
  careReminders,
  careSettings,
  circleAsks,
  circleEtaWatches,
  circleInvites,
  circleLines,
  circleLinks,
  circlePending,
  circleScopeRows,
} from "../schema/circles";
import type { circleAskStates, circleInviteStates } from "../schema/circles";
import { conversationMessages } from "../schema/messaging";
import { circleMessages } from "../schema/relays";
import type { MessagingDatabase } from "./messaging";

type Db<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

const dayMs = 24 * 60 * 60_000;
/** What a line about someone is kept for, to be found when they are forgotten. */
const linesKeptMs = 90 * dayMs;

function circleCodeHash(code: string) {
  return createHash("sha256").update(`circle:${code}`).digest("hex");
}

/** A row by the twelve hex digits a button carries. */
const byShort = (column: AnyPgColumn, short: string) =>
  sql`${column}::text like ${`${uuidPrefixOf(short)}%`}`;

// Invites ----------------------------------------------------------------------------------------

export type CircleInviteRow = typeof circleInvites.$inferSelect;
type InviteState = (typeof circleInviteStates)[number];

export async function openInvitesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string, now: number) {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(circleInvites)
    .where(
      and(
        eq(circleInvites.inviterUserId, userId),
        inArray(circleInvites.state, ["waiting", "presented", "confirming"]),
        gt(circleInvites.expiresAt, new Date(now))
      )
    );
  return row?.count ?? 0;
}

export async function createInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly code: string;
    readonly inviterUserId: string;
    readonly inviterConversationId: string;
    readonly market: string;
    readonly called: string;
    readonly inviterName: string;
    readonly relation: CircleRelation;
    readonly asks: readonly InviteAsk[];
    readonly grants: number;
    readonly expiresAt: number;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const [row] = await database
    .insert(circleInvites)
    .values({
      codeHash: circleCodeHash(input.code),
      inviterUserId: input.inviterUserId,
      inviterConversationId: input.inviterConversationId,
      market: input.market,
      called: input.called,
      inviterName: input.inviterName,
      relation: input.relation,
      asks: input.asks,
      kept: Array.from({ length: input.grants }, (_, index) => index),
      expiresAt: new Date(input.expiresAt),
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  if (!row) throw new Error("The invite was not saved.");
  return row;
}

/** An open invite by its code, whoever opened it so far. */
export async function inviteByCode<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, code: string, now: number) {
  const [row] = await database
    .select()
    .from(circleInvites)
    .where(
      and(
        eq(circleInvites.codeHash, circleCodeHash(code)),
        gt(circleInvites.expiresAt, new Date(now))
      )
    )
    .limit(1);
  return row;
}

export async function inviteByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, short: string) {
  const [row] = await database
    .select()
    .from(circleInvites)
    .where(byShort(circleInvites.id, short))
    .limit(2);
  return row;
}

/**
 * One step of an invite, only from the states given, in one statement: of two taps only one moves
 * it. Undefined when it was not in one of them.
 */
export async function moveInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly from: readonly InviteState[];
    readonly to: InviteState;
    readonly now: number;
    /** Only while it is this person's to move, when given. */
    readonly joinerUserId?: string | undefined;
    readonly set?: Partial<{
      joinerUserId: string;
      joinerConversationId: string;
      joinerShown: string;
      questionKey: string;
      linkId: string;
      kept: readonly number[];
      language: CareLanguage;
      cardProviderMessageId: string;
      expiresAt: Date;
    }>;
  }
) {
  const [row] = await database
    .update(circleInvites)
    .set({ ...input.set, state: input.to, updatedAt: new Date(input.now) })
    .where(
      and(
        eq(circleInvites.id, input.id),
        inArray(circleInvites.state, [...input.from]),
        gt(circleInvites.expiresAt, new Date(input.now)),
        input.joinerUserId === undefined
          ? undefined
          : eq(circleInvites.joinerUserId, input.joinerUserId)
      )
    )
    .returning();
  return row;
}

// Links and scopes -------------------------------------------------------------------------------

export type CircleScopeRow = typeof circleScopeRows.$inferSelect;

function pairKeyOf(left: string, right: string) {
  return [left, right].toSorted().join("|");
}

export async function linkById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(circleLinks)
    .where(eq(circleLinks.id, id))
    .limit(1);
  return row;
}

/** Everyone in their circle: each link, with the other person and what each calls the other. */
export async function linksOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  const rows = await database
    .select()
    .from(circleLinks)
    .where(or(eq(circleLinks.aUserId, userId), eq(circleLinks.bUserId, userId)))
    .orderBy(asc(circleLinks.createdAt));
  return rows.map((row) => {
    const mine = row.aUserId === userId;
    return {
      link: row,
      otherUserId: mine ? row.bUserId : row.aUserId,
      /** What they call the other person. */
      called: mine ? row.aCallsB : row.bCallsA,
      /** What the other person calls them. */
      calledBy: mine ? row.bCallsA : row.aCallsB,
    };
  });
}

export async function scopesOfLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, linkId: string) {
  return database
    .select()
    .from(circleScopeRows)
    .where(eq(circleScopeRows.linkId, linkId))
    .orderBy(asc(circleScopeRows.createdAt));
}

export interface GrantRow {
  readonly scope: CircleScope;
  readonly subjectUserId: string;
  readonly viewerUserId: string;
  readonly capMinor?: number | undefined;
  readonly currency?: string | undefined;
  readonly windowMinutes?: number | undefined;
}

/**
 * The link and its scopes, each with both yeses, made in one transaction from an invite both sides
 * agreed to. A pair already linked keeps its link and gains the scopes.
 */
export async function joinCircle<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly inviterUserId: string;
    readonly joinerUserId: string;
    readonly inviterCallsJoiner: string;
    readonly joinerCallsInviter: string;
    readonly relation: CircleRelation;
    readonly grants: readonly GrantRow[];
    /** When each side said yes: the inviter on confirming, the joiner on agreeing. */
    readonly inviterYesAt: number;
    readonly joinerYesAt: number;
    readonly now: number;
  }
) {
  return database.transaction(async (transaction) => {
    const at = new Date(input.now);
    const pairKey = pairKeyOf(input.inviterUserId, input.joinerUserId);
    await transaction
      .insert(circleLinks)
      .values({
        pairKey,
        aUserId: input.inviterUserId,
        bUserId: input.joinerUserId,
        aCallsB: input.inviterCallsJoiner,
        bCallsA: input.joinerCallsInviter,
        relation: input.relation,
        createdAt: at,
      })
      .onConflictDoNothing({ target: circleLinks.pairKey });
    const [link] = await transaction
      .select()
      .from(circleLinks)
      .where(eq(circleLinks.pairKey, pairKey))
      .limit(1);
    if (!link) throw new Error("The circle was not saved.");
    for (const grant of input.grants) {
      const subjectYes = new Date(
        grant.subjectUserId === input.inviterUserId
          ? input.inviterYesAt
          : input.joinerYesAt
      );
      const viewerYes = new Date(
        grant.viewerUserId === input.inviterUserId
          ? input.inviterYesAt
          : input.joinerYesAt
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of rows in one transaction.
      await transaction
        .insert(circleScopeRows)
        .values({
          linkId: link.id,
          scope: grant.scope,
          subjectUserId: grant.subjectUserId,
          viewerUserId: grant.viewerUserId,
          subjectYesAt: subjectYes,
          viewerYesAt: viewerYes,
          capMinor: grant.capMinor ?? null,
          currency: grant.currency ?? null,
          windowMinutes: grant.windowMinutes ?? null,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: [
            circleScopeRows.linkId,
            circleScopeRows.scope,
            circleScopeRows.subjectUserId,
          ],
          set: {
            viewerUserId: grant.viewerUserId,
            subjectYesAt: subjectYes,
            viewerYesAt: viewerYes,
            capMinor: grant.capMinor ?? null,
            currency: grant.currency ?? null,
            windowMinutes: grant.windowMinutes ?? null,
            askedByUserId: null,
            askKey: null,
            updatedAt: at,
          },
        });
    }
    return link;
  });
}

const liveWhere = and(
  isNotNull(circleScopeRows.subjectYesAt),
  isNotNull(circleScopeRows.viewerYesAt)
);

/** A scope between two people, one way, only while both have said yes. */
export async function liveScope<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly scope: CircleScope;
    readonly subjectUserId: string;
    readonly viewerUserId: string;
  }
) {
  const [row] = await database
    .select()
    .from(circleScopeRows)
    .where(
      and(
        eq(circleScopeRows.scope, input.scope),
        eq(circleScopeRows.subjectUserId, input.subjectUserId),
        eq(circleScopeRows.viewerUserId, input.viewerUserId),
        liveWhere
      )
    )
    .limit(1);
  return row;
}

/** Every live scope of this kind that is theirs: who it serves, and on which link. */
export async function liveScopesOfSubject<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly scope: CircleScope; readonly subjectUserId: string }
) {
  return database
    .select()
    .from(circleScopeRows)
    .where(
      and(
        eq(circleScopeRows.scope, input.scope),
        eq(circleScopeRows.subjectUserId, input.subjectUserId),
        liveWhere
      )
    );
}

/** One scope asked of the other person on a link already made: the asker's yes is on it. */
export async function askScope<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly linkId: string;
    readonly scope: CircleScope;
    readonly subjectUserId: string;
    readonly viewerUserId: string;
    readonly askedByUserId: string;
    readonly askKey: string;
    readonly capMinor?: number | undefined;
    readonly currency?: string | undefined;
    readonly windowMinutes?: number | undefined;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const askerIsSubject = input.askedByUserId === input.subjectUserId;
  const [row] = await database
    .insert(circleScopeRows)
    .values({
      linkId: input.linkId,
      scope: input.scope,
      subjectUserId: input.subjectUserId,
      viewerUserId: input.viewerUserId,
      subjectYesAt: askerIsSubject ? at : null,
      viewerYesAt: askerIsSubject ? null : at,
      capMinor: input.capMinor ?? null,
      currency: input.currency ?? null,
      windowMinutes: input.windowMinutes ?? null,
      askedByUserId: input.askedByUserId,
      askKey: input.askKey,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoUpdate({
      target: [
        circleScopeRows.linkId,
        circleScopeRows.scope,
        circleScopeRows.subjectUserId,
      ],
      // A change asked of a live scope (a new cap) waits on the other's yes again.
      set: {
        viewerUserId: input.viewerUserId,
        subjectYesAt: askerIsSubject ? at : null,
        viewerYesAt: askerIsSubject ? null : at,
        capMinor: input.capMinor ?? null,
        currency: input.currency ?? null,
        windowMinutes: input.windowMinutes ?? null,
        askedByUserId: input.askedByUserId,
        askKey: input.askKey,
        updatedAt: at,
      },
    })
    .returning();
  if (!row) throw new Error("The scope was not saved.");
  return row;
}

export async function scopeByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, short: string) {
  const [row] = await database
    .select()
    .from(circleScopeRows)
    .where(byShort(circleScopeRows.id, short))
    .limit(1);
  return row;
}

/**
 * The other person's answer to a scope asked of them: their yes completes it, their no deletes it.
 * Only a scope still waiting on exactly them moves.
 */
export async function answerScope<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly answererUserId: string;
    readonly yes: boolean;
    readonly now: number;
  }
) {
  const waitingOnThem = and(
    eq(circleScopeRows.id, input.id),
    isNotNull(circleScopeRows.askedByUserId),
    ne(circleScopeRows.askedByUserId, input.answererUserId),
    or(
      and(
        eq(circleScopeRows.subjectUserId, input.answererUserId),
        isNull(circleScopeRows.subjectYesAt)
      ),
      and(
        eq(circleScopeRows.viewerUserId, input.answererUserId),
        isNull(circleScopeRows.viewerYesAt)
      )
    )
  );
  if (!input.yes) {
    const [gone] = await database
      .delete(circleScopeRows)
      .where(waitingOnThem)
      .returning();
    return gone && { row: gone, outcome: "declined" as const };
  }
  const at = new Date(input.now);
  const [row] = await database
    .update(circleScopeRows)
    .set({
      subjectYesAt: sql`coalesce(${circleScopeRows.subjectYesAt}, ${at})`,
      viewerYesAt: sql`coalesce(${circleScopeRows.viewerYesAt}, ${at})`,
      askedByUserId: null,
      askKey: null,
      updatedAt: at,
    })
    .where(waitingOnThem)
    .returning();
  return row && { row, outcome: "agreed" as const };
}

/** A scope taken back by either side: deleted, never marked. */
export async function endScope<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly id: string; readonly byUserId: string }
) {
  const [row] = await database
    .delete(circleScopeRows)
    .where(
      and(
        eq(circleScopeRows.id, input.id),
        or(
          eq(circleScopeRows.subjectUserId, input.byUserId),
          eq(circleScopeRows.viewerUserId, input.byUserId)
        )
      )
    )
    .returning();
  return row;
}

/** Leaving: the link and everything on it, by either of the two. */
export async function deleteLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly id: string; readonly byUserId: string }
) {
  const [row] = await database
    .delete(circleLinks)
    .where(
      and(
        eq(circleLinks.id, input.id),
        or(
          eq(circleLinks.aUserId, input.byUserId),
          eq(circleLinks.bUserId, input.byUserId)
        )
      )
    )
    .returning();
  return row;
}

// Simple mode ------------------------------------------------------------------------------------

export async function careSettingsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select()
    .from(careSettings)
    .where(eq(careSettings.userId, userId))
    .limit(1);
  return row;
}

export async function saveCareSettings<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly simpleMode: boolean;
    readonly language: CareLanguage;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  await database
    .insert(careSettings)
    .values({
      userId: input.userId,
      simpleMode: input.simpleMode,
      language: input.language,
      changedAt: at,
    })
    .onConflictDoUpdate({
      target: careSettings.userId,
      set: {
        simpleMode: input.simpleMode,
        language: input.language,
        changedAt: at,
      },
    });
}

// Care reminders ---------------------------------------------------------------------------------

export type CareReminderRow = typeof careReminders.$inferSelect;

export async function careRemindersFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  return database
    .select()
    .from(careReminders)
    .where(
      and(
        or(
          eq(careReminders.userId, userId),
          eq(careReminders.setByUserId, userId)
        ),
        eq(careReminders.status, "active")
      )
    )
    .orderBy(asc(careReminders.at));
}

export async function createCareReminder<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly setByUserId: string;
    readonly linkId: string | undefined;
    readonly words: string;
    readonly at: string;
    readonly days: readonly number[];
    readonly zone: string;
    readonly nextDueAt: number;
    readonly most: number;
    readonly now: number;
  }
) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`care:${input.userId}`}))`
    );
    const [held] = await transaction
      .select({ count: sql<number>`count(*)::int` })
      .from(careReminders)
      .where(
        and(
          eq(careReminders.userId, input.userId),
          eq(careReminders.status, "active")
        )
      );
    if ((held?.count ?? 0) >= input.most) return { outcome: "full" as const };
    const at = new Date(input.now);
    const [row] = await transaction
      .insert(careReminders)
      .values({
        userId: input.userId,
        setByUserId: input.setByUserId,
        linkId: input.linkId ?? null,
        words: input.words,
        at: input.at,
        days: input.days,
        zone: input.zone,
        nextDueAt: new Date(input.nextDueAt),
        createdAt: at,
        updatedAt: at,
      })
      .returning();
    if (!row) throw new Error("The reminder was not saved.");
    return { outcome: "created" as const, row };
  });
}

export async function careReminderByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, short: string) {
  const [row] = await database
    .select()
    .from(careReminders)
    .where(byShort(careReminders.id, short))
    .limit(1);
  return row;
}

export async function careReminderById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(careReminders)
    .where(eq(careReminders.id, id))
    .limit(1);
  return row;
}

/**
 * Reminders whose time came, or whose snooze ran out, leased for a minute so one replica sends
 * each. A reminder stopped since is not among them.
 */
export async function claimDueCare<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number, most = 50) {
  const at = new Date(now);
  return database
    .update(careReminders)
    .set({ leaseUntil: new Date(now + 60_000) })
    .where(
      and(
        inArray(
          careReminders.id,
          database
            .select({ id: careReminders.id })
            .from(careReminders)
            .where(
              and(
                eq(careReminders.status, "active"),
                or(
                  lte(careReminders.nextDueAt, at),
                  lte(careReminders.snoozedUntil, at)
                ),
                or(
                  isNull(careReminders.leaseUntil),
                  lt(careReminders.leaseUntil, at)
                )
              )
            )
            .orderBy(asc(careReminders.nextDueAt))
            .limit(most)
        ),
        or(isNull(careReminders.leaseUntil), lt(careReminders.leaseUntil, at))
      )
    )
    .returning();
}

/** An occurrence opened and sent: the next one set, and the lease let go. */
export async function noteCareSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly dueAt: number;
    readonly sentAt: number;
    readonly nextDueAt: number;
    readonly providerMessageId: string | undefined;
    /** A snooze's repeat keeps the occurrence and its first send; a new one starts both. */
    readonly repeat: boolean;
  }
) {
  await database
    .update(careReminders)
    .set(
      input.repeat
        ? {
            snoozedUntil: null,
            occurrenceProviderMessageId: input.providerMessageId ?? null,
            leaseUntil: null,
            updatedAt: new Date(input.sentAt),
          }
        : {
            occurrenceDueAt: new Date(input.dueAt),
            occurrenceSentAt: new Date(input.sentAt),
            occurrenceDoneAt: null,
            occurrenceEscalatedAt: null,
            snoozedUntil: null,
            snoozes: 0,
            occurrenceProviderMessageId: input.providerMessageId ?? null,
            nextDueAt: new Date(input.nextDueAt),
            leaseUntil: null,
            updatedAt: new Date(input.sentAt),
          }
    )
    .where(eq(careReminders.id, input.id));
}

/** The lease let go without a send, to look again at this time. */
export async function releaseCare<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly nextDueAt?: number | undefined;
    /** A snooze's repeat held back: it goes again at this time, the schedule as it was. */
    readonly snoozedUntil?: number | undefined;
  }
) {
  const changes: Partial<typeof careReminders.$inferInsert> = {
    leaseUntil: null,
  };
  if (input.nextDueAt !== undefined) {
    changes.nextDueAt = new Date(input.nextDueAt);
    changes.snoozedUntil = null;
  }
  if (input.snoozedUntil !== undefined) {
    changes.snoozedUntil = new Date(input.snoozedUntil);
  }
  await database
    .update(careReminders)
    .set(changes)
    .where(eq(careReminders.id, input.id));
}

/** [Done] on the open occurrence, once. */
export async function markCareDone<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly id: string; readonly dueAt: number; readonly now: number }
) {
  const [row] = await database
    .update(careReminders)
    .set({
      occurrenceDoneAt: new Date(input.now),
      snoozedUntil: null,
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        eq(careReminders.id, input.id),
        eq(careReminders.occurrenceDueAt, new Date(input.dueAt)),
        isNull(careReminders.occurrenceDoneAt)
      )
    )
    .returning();
  return row;
}

/** [In 10 minutes] on the open occurrence, while it may still be snoozed. */
export async function snoozeCare<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly dueAt: number;
    readonly until: number;
    readonly most: number;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(careReminders)
    .set({
      snoozedUntil: new Date(input.until),
      snoozes: sql`${careReminders.snoozes} + 1`,
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        eq(careReminders.id, input.id),
        eq(careReminders.occurrenceDueAt, new Date(input.dueAt)),
        isNull(careReminders.occurrenceDoneAt),
        lt(careReminders.snoozes, input.most)
      )
    )
    .returning();
  return row;
}

/** Someone was told this occurrence had no tap. */
export async function noteCareEscalated<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly id: string; readonly dueAt: number; readonly now: number }
) {
  await database
    .update(careReminders)
    .set({ occurrenceEscalatedAt: new Date(input.now) })
    .where(
      and(
        eq(careReminders.id, input.id),
        eq(careReminders.occurrenceDueAt, new Date(input.dueAt)),
        isNull(careReminders.occurrenceEscalatedAt)
      )
    );
}

/** Stopped by whoever it goes to, or whoever set it. */
export async function stopCareReminder<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly id: string; readonly byUserId: string }
) {
  const [row] = await database
    .delete(careReminders)
    .where(
      and(
        eq(careReminders.id, input.id),
        or(
          eq(careReminders.userId, input.byUserId),
          eq(careReminders.setByUserId, input.byUserId)
        )
      )
    )
    .returning();
  return row;
}

/** Reminders someone else set for them on a link: they go when that link or its scope goes. */
export async function stopCareSetOnLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly linkId: string; readonly forUserId: string }
) {
  return database
    .delete(careReminders)
    .where(
      and(
        eq(careReminders.linkId, input.linkId),
        eq(careReminders.userId, input.forUserId),
        ne(careReminders.setByUserId, input.forUserId)
      )
    )
    .returning();
}

/**
 * "Forget X" in circles and care (ON-FORGET-STORES), on the asker's own rows only: a reminder that
 * goes to them and names it stops and goes, as a group's reminder does, and an ask they made that
 * names it in its payee, what or title goes. A reminder they set for someone else, and the other
 * person's own rows, follow the circle's rules, because the reminder is that person's care.
 */
export async function forgetInCircleRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly userId: string; readonly terms: readonly string[] }
) {
  if (input.terms.length === 0) return { careReminders: 0, circleAsks: 0 };
  const names = (...texts: (string | null)[]) =>
    texts.some((text) => text !== null && mentionsTerms(text, input.terms));
  const [reminders, asks] = await Promise.all([
    database
      .select({ id: careReminders.id, words: careReminders.words })
      .from(careReminders)
      .where(eq(careReminders.userId, input.userId)),
    database
      .select({
        id: circleAsks.id,
        payee: circleAsks.payee,
        what: circleAsks.what,
        title: circleAsks.title,
      })
      .from(circleAsks)
      .where(eq(circleAsks.askerUserId, input.userId)),
  ]);
  const remindersGone = reminders
    .filter((row) => names(row.words))
    .map((row) => row.id);
  const asksGone = asks
    .filter((row) => names(row.payee, row.what, row.title))
    .map((row) => row.id);
  if (remindersGone.length > 0) {
    await database
      .delete(careReminders)
      .where(
        and(
          eq(careReminders.userId, input.userId),
          inArray(careReminders.id, remindersGone)
        )
      );
  }
  if (asksGone.length > 0) {
    await database
      .delete(circleAsks)
      .where(
        and(
          eq(circleAsks.askerUserId, input.userId),
          inArray(circleAsks.id, asksGone)
        )
      );
  }
  return {
    careReminders: remindersGone.length,
    circleAsks: asksGone.length,
  };
}

// Asks: spends and times -------------------------------------------------------------------------

export type CircleAskRow = typeof circleAsks.$inferSelect;
type AskState = (typeof circleAskStates)[number];

export async function createAsk<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: Omit<
    typeof circleAsks.$inferInsert,
    "id" | "state" | "createdAt" | "answeredAt" | "usedAt"
  > & { readonly now: number }
) {
  const { now, ...values } = input;
  const [row] = await database
    .insert(circleAsks)
    .values({ ...values, createdAt: new Date(now) })
    .returning();
  if (!row) throw new Error("The ask was not saved.");
  return row;
}

export async function askByShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, short: string) {
  const [row] = await database
    .select()
    .from(circleAsks)
    .where(byShort(circleAsks.id, short))
    .limit(1);
  return row;
}

/** One step of an ask, from the states given, in one statement. */
export async function moveAsk<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly from: readonly AskState[];
    readonly to: AskState;
    readonly now: number;
    readonly byUserId?: string | undefined;
    readonly eventId?: string | undefined;
    /** A new end, such as an approval's day from when it was given. */
    readonly expiresAt?: number | undefined;
  }
) {
  const at = new Date(input.now);
  const changes: Partial<typeof circleAsks.$inferInsert> = { state: input.to };
  if (input.to === "used" || input.to === "booked") changes.usedAt = at;
  else changes.answeredAt = at;
  if (input.expiresAt !== undefined) {
    changes.expiresAt = new Date(input.expiresAt);
  }
  if (input.eventId !== undefined) changes.eventId = input.eventId;
  const [row] = await database
    .update(circleAsks)
    .set(changes)
    .where(
      and(
        eq(circleAsks.id, input.id),
        inArray(circleAsks.state, [...input.from]),
        input.byUserId === undefined
          ? undefined
          : eq(circleAsks.answererUserId, input.byUserId)
      )
    )
    .returning();
  return row;
}

/** A spend ask of theirs for exactly this, still open or approved and unspent. */
export async function spendAskFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly askerUserId: string;
    readonly binding: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .select()
    .from(circleAsks)
    .where(
      and(
        eq(circleAsks.kind, "spend"),
        eq(circleAsks.askerUserId, input.askerUserId),
        eq(circleAsks.binding, input.binding),
        or(
          and(
            inArray(circleAsks.state, ["asked", "approved"]),
            gt(circleAsks.expiresAt, new Date(input.now))
          ),
          // A decline stands for that spend for a day, so asking again is no way round it.
          and(
            eq(circleAsks.state, "declined"),
            gt(circleAsks.answeredAt, new Date(input.now - dayMs))
          )
        )
      )
    )
    .orderBy(sql`${circleAsks.createdAt} desc`)
    .limit(1);
  return row;
}

/**
 * Asks whose time ran out: the unanswered ones are returned, closed once, to tell whoever asked;
 * an approval nobody spent closes quietly.
 */
export async function expireAsks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number) {
  await database
    .update(circleAsks)
    .set({ state: "expired", answeredAt: new Date(now) })
    .where(
      and(
        eq(circleAsks.state, "approved"),
        lte(circleAsks.expiresAt, new Date(now))
      )
    );
  return database
    .update(circleAsks)
    .set({ state: "expired", answeredAt: new Date(now) })
    .where(
      and(
        eq(circleAsks.state, "asked"),
        lte(circleAsks.expiresAt, new Date(now))
      )
    )
    .returning();
}

// ETA watches ------------------------------------------------------------------------------------

export type EtaWatchRow = typeof circleEtaWatches.$inferSelect;

export async function createEtaWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: Omit<
    typeof circleEtaWatches.$inferInsert,
    "id" | "createdAt" | "firedAt"
  > & {
    readonly now: number;
  }
) {
  const { now, ...values } = input;
  // One watch a person per viewer: a new ask replaces the one before.
  await database
    .delete(circleEtaWatches)
    .where(
      and(
        eq(circleEtaWatches.userId, values.userId),
        eq(circleEtaWatches.viewerUserId, values.viewerUserId)
      )
    );
  const [row] = await database
    .insert(circleEtaWatches)
    .values({ ...values, createdAt: new Date(now) })
    .returning();
  if (!row) throw new Error("The ETA watch was not saved.");
  return row;
}

export async function openEtaWatchesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string, now: number) {
  return database
    .select()
    .from(circleEtaWatches)
    .where(
      and(
        eq(circleEtaWatches.userId, userId),
        isNull(circleEtaWatches.firedAt),
        gt(circleEtaWatches.expiresAt, new Date(now))
      )
    );
}

/** Fired, once: of two moves at the same moment only one says it. */
export async function fireEtaWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, id: string, now: number) {
  const [row] = await database
    .update(circleEtaWatches)
    .set({ firedAt: new Date(now) })
    .where(and(eq(circleEtaWatches.id, id), isNull(circleEtaWatches.firedAt)))
    .returning();
  return row;
}

// Lines about someone in someone else's chat ----------------------------------------------------

export async function noteCircleLine<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly subjectUserId: string;
    readonly conversationId: string;
    readonly messageKey: string;
    readonly now: number;
  }
) {
  await database.insert(circleLines).values({
    subjectUserId: input.subjectUserId,
    conversationId: input.conversationId,
    messageKey: input.messageKey,
    sentAt: new Date(input.now),
  });
}

/**
 * Every copy of a line about this person in anyone else's chat: the message rows go, and what the
 * channel may still take back is returned for the caller to unsend.
 */
export async function takeCircleLinesAbout<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, subjectUserId: string) {
  const lines = await database
    .select()
    .from(circleLines)
    .where(eq(circleLines.subjectUserId, subjectUserId));
  if (lines.length === 0) return [];
  const taken = await database
    .delete(conversationMessages)
    .where(
      or(
        ...lines.map((line) =>
          and(
            eq(conversationMessages.conversationId, line.conversationId),
            eq(conversationMessages.idempotencyKey, line.messageKey)
          )
        )
      )
    )
    .returning({
      conversationId: conversationMessages.conversationId,
      providerMessageId: conversationMessages.providerMessageId,
      laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
      createdAt: conversationMessages.createdAt,
    });
  await database
    .delete(circleLines)
    .where(eq(circleLines.subjectUserId, subjectUserId));
  return taken;
}

// Export and the sweep ---------------------------------------------------------------------------

/** What an export carries of their circles: who, what each sees, their reminders and asks. */
export async function circlesForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  const links = await linksOf(database, userId);
  const scopes = await database
    .select()
    .from(circleScopeRows)
    .where(
      or(
        eq(circleScopeRows.subjectUserId, userId),
        eq(circleScopeRows.viewerUserId, userId)
      )
    );
  const reminders = await careRemindersFor(database, userId);
  const asks = await database
    .select()
    .from(circleAsks)
    .where(
      or(
        eq(circleAsks.askerUserId, userId),
        eq(circleAsks.answererUserId, userId)
      )
    );
  const settings = await careSettingsOf(database, userId);
  // What they sent and received through people messaging, as metadata only: the words are in each
  // side's own transcript export (PX10, plan 2.2).
  const relays = await database
    .select({
      senderUserId: circleMessages.senderUserId,
      receiverUserId: circleMessages.receiverUserId,
      listId: circleMessages.listId,
      kind: circleMessages.kind,
      sentAt: circleMessages.sentAt,
      createdAt: circleMessages.createdAt,
    })
    .from(circleMessages)
    .where(
      or(
        eq(circleMessages.senderUserId, userId),
        eq(circleMessages.receiverUserId, userId)
      )
    );
  const nameOf = (otherUserId: string) =>
    links.find((link) => link.otherUserId === otherUserId)?.called ?? "someone";
  return {
    people: links.map((link) => ({
      calledByYou: link.called,
      callsYou: link.calledBy,
      relation: link.link.relation,
      since: link.link.createdAt,
    })),
    scopes: scopes.map((scope) => ({
      scope: scope.scope,
      whose:
        scope.subjectUserId === userId ? "yours" : nameOf(scope.subjectUserId),
      serves:
        scope.viewerUserId === userId ? "you" : nameOf(scope.viewerUserId),
      youSaidYes:
        (scope.subjectUserId === userId
          ? scope.subjectYesAt
          : scope.viewerYesAt) ?? null,
      theySaidYes:
        (scope.subjectUserId === userId
          ? scope.viewerYesAt
          : scope.subjectYesAt) ?? null,
      cap:
        scope.capMinor === null
          ? null
          : { minor: scope.capMinor, currency: scope.currency },
      windowMinutes: scope.windowMinutes,
    })),
    careReminders: reminders.map((row) => ({
      forYou: row.userId === userId,
      words: row.words,
      at: row.at,
      days: row.days,
      lastDone: row.occurrenceDoneAt,
    })),
    asks: asks.map((row) => ({
      kind: row.kind,
      yours: row.askerUserId === userId,
      state: row.state,
      payee: row.payee,
      what: row.what,
      amountMinor: row.amountMinor,
      currency: row.currency,
      startsAt: row.startsAt,
      minutes: row.minutes,
      at: row.createdAt,
    })),
    simpleMode: settings
      ? { on: settings.simpleMode, language: settings.language }
      : null,
    messages: relays.map((row) => {
      const yours = row.senderUserId === userId;
      return {
        yours,
        with: nameOf(yours ? row.receiverUserId : row.senderUserId),
        toAGroup: row.listId !== null,
        kind: row.kind,
        at: row.sentAt ?? row.createdAt,
        went: row.sentAt !== null,
      };
    }),
  };
}

/**
 * What has run out: invites past their week (and a day after any close), asks closed for a day,
 * ETA watches past their time, and lines about someone kept past 90 days.
 */
export async function purgeCircles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number) {
  const dayAgo = new Date(now - dayMs);
  await database
    .delete(circleInvites)
    .where(
      or(
        lte(circleInvites.expiresAt, new Date(now)),
        and(
          inArray(circleInvites.state, ["joined", "declined", "expired"]),
          lte(circleInvites.updatedAt, dayAgo)
        )
      )
    );
  await database
    .delete(circleAsks)
    .where(
      and(
        inArray(circleAsks.state, [
          "declined",
          "other",
          "expired",
          "used",
          "booked",
        ]),
        or(lte(circleAsks.answeredAt, dayAgo), lte(circleAsks.usedAt, dayAgo))
      )
    );
  await database
    .delete(circleEtaWatches)
    .where(lte(circleEtaWatches.expiresAt, new Date(now)));
  await database
    .delete(circleLines)
    .where(lte(circleLines.sentAt, new Date(now - linesKeptMs)));
}

/** Their newest messages in, newest last, as stored: for the language they write in, and a forward. */
export async function recentInbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, conversationId: string, most = 6) {
  const rows = await database
    .select({
      body: conversationMessages.body,
      at: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(sql`${conversationMessages.id} desc`)
    .limit(most);
  return rows.toReversed();
}

/**
 * Our own latest lines in a chat, oldest first (PX23): what we said there, for the handles we
 * showed. A person's relayed line (`proactive:px:`) is someone else's words and never one of them.
 */
export async function recentOwnLines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, conversationId: string, most = 20) {
  const rows = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "out"),
        or(
          isNull(conversationMessages.idempotencyKey),
          notLike(conversationMessages.idempotencyKey, `${relayRowPrefix}%`)
        )
      )
    )
    .orderBy(sql`${conversationMessages.id} desc`)
    .limit(most);
  return rows.toReversed().map((row) => row.body);
}

/** An open invite a new chat opened before it was through the door, by its hash alone. */
export async function inviteHeldBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, subjectHash: string, now: number) {
  const [row] = await database
    .select()
    .from(circleInvites)
    .where(
      and(
        eq(circleInvites.heldBySubject, subjectHash),
        eq(circleInvites.state, "waiting"),
        gt(circleInvites.expiresAt, new Date(now))
      )
    )
    .limit(1);
  return row;
}

/** A code opened before its chat was through the door: only its hash goes on the invite. */
export async function holdInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly code: string;
    readonly subjectHash: string;
    readonly now: number;
  }
) {
  await database
    .update(circleInvites)
    .set({ heldBySubject: input.subjectHash, updatedAt: new Date(input.now) })
    .where(
      and(
        eq(circleInvites.codeHash, circleCodeHash(input.code)),
        eq(circleInvites.state, "waiting"),
        gt(circleInvites.expiresAt, new Date(input.now))
      )
    );
}

/** Whoever has an ETA watch open, for the sweep to look at between moves of their share. */
export async function etaWatchersOpen<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number) {
  const rows = await database
    .selectDistinct({ userId: circleEtaWatches.userId })
    .from(circleEtaWatches)
    .where(
      and(
        isNull(circleEtaWatches.firedAt),
        gt(circleEtaWatches.expiresAt, new Date(now))
      )
    )
    .limit(500);
  return rows.map((row) => row.userId);
}

/** A line its person's gate held, kept to try again at the time it gave. Once a key. */
export async function holdCircleLine<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly key: string;
    readonly userId: string;
    readonly aboutUserId: string | undefined;
    readonly text: string;
    readonly buttons: readonly (readonly {
      readonly label: string;
      readonly value: string;
    }[])[];
    readonly dueAt: number;
    /** A person's held line: what it carries, by id, and whether it goes quietly (PX4). */
    readonly things?: readonly RelayThing[] | undefined;
    readonly quiet?: boolean | undefined;
  }
) {
  await database
    .insert(circlePending)
    .values({
      key: input.key,
      userId: input.userId,
      aboutUserId: input.aboutUserId ?? null,
      text: input.text,
      buttons: input.buttons,
      dueAt: new Date(input.dueAt),
      things: input.things ?? [],
      quiet: input.quiet ?? false,
    })
    .onConflictDoUpdate({
      target: circlePending.key,
      set: { dueAt: new Date(input.dueAt) },
    });
}

/**
 * The latest time a line one person relayed to another, held before `before`, is due (PXY5): a
 * newer line of theirs to the same person waits behind it, so their lines arrive in the order they
 * were sent. Undefined when none is held.
 */
export async function heldRelayDueBefore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly aboutUserId: string;
    readonly before: Date;
    readonly exceptKey: string;
  }
) {
  const [row] = await database
    .select({ dueAt: circlePending.dueAt })
    .from(circlePending)
    .where(
      and(
        eq(circlePending.userId, input.userId),
        eq(circlePending.aboutUserId, input.aboutUserId),
        like(circlePending.key, "px:%"),
        ne(circlePending.key, input.exceptKey),
        lt(circlePending.createdAt, input.before)
      )
    )
    .orderBy(desc(circlePending.dueAt))
    .limit(1);
  return row?.dueAt.getTime();
}

/**
 * Held lines whose time came, each moved an hour on so one sweep at a time tries it. Two servers
 * sweeping at once never both take a line (PX22): rows another sweep has locked are skipped, and
 * the time is read again on the row itself, so a row a sweep took a moment ago (its time now an
 * hour on) is not taken again from a list read before that sweep wrote.
 */
export async function claimDueCircleLines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number, most = 50) {
  const due = new Date(now);
  return database
    .update(circlePending)
    .set({ dueAt: new Date(now + 60 * 60_000) })
    .where(
      and(
        lte(circlePending.dueAt, due),
        inArray(
          circlePending.key,
          database
            .select({ key: circlePending.key })
            .from(circlePending)
            .where(lte(circlePending.dueAt, due))
            .orderBy(asc(circlePending.dueAt))
            .limit(most)
            .for("update", { skipLocked: true })
        )
      )
    )
    .returning();
}

export async function dropCircleLine<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, key: string) {
  await database.delete(circlePending).where(eq(circlePending.key, key));
}
