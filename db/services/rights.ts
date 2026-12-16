/**
 * What someone has agreed to and what they have asked of us. Every function takes its database
 * handle, so `pnpm ctl` and a test can use them without the application's environment.
 * Consent rows and closed requests outlive the account they belong to, on purpose, and what
 * they keep is what the schedule says: a keyed hash, a code and a time.
 */
import { accessScopeForUser } from "@shared/identity/access-scope";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { subjectHash as hashOfSubject } from "@shared/identity/subject-hash";
import type {
  ConsentAction,
  ConsentScope,
  ConsentSource,
} from "@core/rights/consent";
import { addMonths } from "@core/rights/retention";
import { storePeriods } from "@core/rights/store-periods";
import type { ErasureReceipt } from "@core/rights/receipt";
import type { RightsTimer } from "@core/rights/timer";
import { user } from "../schema/auth";
import { browserTraces } from "../schema/browser";
import { chats } from "../schema/chats";
import { liveLocations } from "../schema/living";
import { browserRecipes } from "../schema/recipes";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  memoryDocuments,
} from "../schema/messaging";
import {
  breakGlassGrants,
  consentRecords,
  erasureReceipts,
  exportLinks,
  rightsRequests,
} from "../schema/rights";
import { scheduledAgentJobs } from "../schema/schedules";
import { backgroundTasks } from "../schema/tasks";
import { vaultItems } from "../schema/vault";
import { userProfiles } from "../schema/workspaces";
import { workstreams } from "../schema/workstreams";
import { openedOrNot } from "../sealing/columns";
import type { AuditDatabase } from "./audit/ledger";

const dayMs = 24 * 60 * 60 * 1000;
/** Research 6.2, and iso27701's request log. */
const requestLogMonths = 24;
/**
 * How long a closed deletion can still tell a stale webhook from someone new, which is longer
 * than any provider retries: Meta's window is the longest, at 7 days. The schedule's row prints
 * the same value (PT20).
 */
const replayWindowDays = storePeriods.erasedRequesterDays;

// Consent ---------------------------------------------------------------------------------

/**
 * One consent or withdrawal, as it was said. When a row like this may go depends on the newest
 * one for that scope, whichever path wrote it, so `settleConsentEnds` works that out on the job.
 */
export async function recordConsent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly subjectHash: string;
    readonly channel: string;
    readonly market?: string | undefined;
    readonly scope: ConsentScope;
    readonly action: ConsentAction;
    readonly source: ConsentSource;
    readonly template?: string | undefined;
    readonly at?: Date | undefined;
  }
) {
  await database.insert(consentRecords).values({
    subjectHash: input.subjectHash,
    channel: input.channel,
    market: input.market,
    scope: input.scope,
    action: input.action,
    source: input.source,
    template: input.template,
    at: input.at,
  });
}

/**
 * A consent lasts until it is withdrawn, and its record for a set time after. So a scope whose
 * newest row says withdrawn gets its end date, and one whose newest says given has none, however
 * many times it has gone back and forth. Per market, because the time differs.
 */
export async function settleConsentEnds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly market: string | null; readonly keptMonths: number }
) {
  const months = String(input.keptMonths);
  const inMarket =
    input.market === null
      ? sql`newest.market IS NULL`
      : sql`newest.market = ${input.market}`;
  await database.execute(sql`
    WITH newest AS (
      SELECT DISTINCT ON (subject_hash, scope) subject_hash, scope, action, at, market
      FROM consent_records
      ORDER BY subject_hash, scope, at DESC
    )
    UPDATE consent_records c
    SET keep_until = CASE WHEN newest.action = 'withdrawn'
      THEN newest.at + make_interval(months => ${months}::int) END
    FROM newest
    WHERE c.subject_hash = newest.subject_hash AND c.scope = newest.scope AND ${inMarket}
      AND c.keep_until IS DISTINCT FROM CASE WHEN newest.action = 'withdrawn'
        THEN newest.at + make_interval(months => ${months}::int) END
  `);
}

export async function listConsent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHash: string) {
  return database
    .select({
      scope: consentRecords.scope,
      action: consentRecords.action,
      source: consentRecords.source,
      template: consentRecords.template,
      channel: consentRecords.channel,
      market: consentRecords.market,
      at: consentRecords.at,
      keepUntil: consentRecords.keepUntil,
    })
    .from(consentRecords)
    .where(eq(consentRecords.subjectHash, subjectHash))
    .orderBy(asc(consentRecords.at));
}

/**
 * Someone turned away. They hold a hash and where they got to and nothing about what they agreed
 * to, as section 13's table says, and a consent with no account to go with it has no reason to
 * be kept: nothing would come round to end one that was never withdrawn.
 */
export async function forgetConsent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHash: string) {
  await database
    .delete(consentRecords)
    .where(eq(consentRecords.subjectHash, subjectHash));
}

export async function purgeEndedConsent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(consentRecords)
    .where(
      and(
        isNotNull(consentRecords.keepUntil),
        lte(consentRecords.keepUntil, now)
      )
    )
    .returning({ id: consentRecords.id });
  return rows.length;
}

// Requests --------------------------------------------------------------------------------

export type RightsKind = (typeof rightsRequests.$inferInsert)["kind"];

/**
 * An operator has decided someone's data goes, which is the one way that happens without their
 * asking. It runs as their own request would, with a clock, a receipt and a legal hold above it.
 * Undefined when nobody with that channel and id is on record.
 */
export async function openOperatorErasure<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly subjectHash: string;
    readonly openedAt: Date;
    /** What runs on it, by where they are, as a request of their own would have. */
    readonly timerFor: (market: string) => RightsTimer;
  }
) {
  const [person] = await database
    .select({
      userId: channelIdentities.userId,
      market: channelIdentities.market,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
    })
    .from(channelIdentities)
    .leftJoin(
      conversations,
      and(
        eq(conversations.userId, channelIdentities.userId),
        eq(conversations.channel, channelIdentities.channel)
      )
    )
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId)
      )
    )
    .limit(1);
  if (!person) return undefined;
  return openRightsRequest(database, {
    kind: "erase",
    status: "approved",
    subjectHash: input.subjectHash,
    userId: person.userId,
    workspaceId: accessScopeForUser(`better-auth:${person.userId}`).workspaceId,
    channel: input.channel,
    market: person.market,
    providerConversationId: person.providerConversationId ?? "",
    deliveryHint: person.deliveryHint ?? undefined,
    timer: input.timerFor(person.market),
    openedAt: input.openedAt,
  });
}

export async function openRightsRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly kind: RightsKind;
    readonly status: "asked" | "approved" | "running";
    readonly subjectHash: string;
    readonly userId: string;
    readonly workspaceId: string;
    readonly channel: string;
    readonly market: string;
    readonly providerConversationId: string;
    readonly deliveryHint?: string | undefined;
    readonly timer: RightsTimer;
    readonly openedAt: Date;
  }
) {
  const { timer, openedAt } = input;
  const [row] = await database
    .insert(rightsRequests)
    .values({
      kind: input.kind,
      status: input.status,
      subjectHash: input.subjectHash,
      userId: input.userId,
      workspaceId: input.workspaceId,
      channel: input.channel,
      market: input.market,
      providerConversationId: input.providerConversationId,
      deliveryHint: input.deliveryHint,
      openedAt,
      dueAt: timer.dueAt === null ? null : new Date(timer.dueAt),
      dueWords: timer.words,
      dueSource: timer.source,
      targetAt: new Date(timer.targetAt),
      keepUntil: new Date(addMonths(openedAt.getTime(), requestLogMonths)),
    })
    .returning({ id: rightsRequests.id });
  if (!row) throw new Error("The request did not stick.");
  return row.id;
}

/** It is over, and what could reach them has no more use. */
export async function closeRightsRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  id: string,
  input: {
    readonly outcome: string;
    readonly at: Date;
    readonly receiptId?: string | undefined;
  }
) {
  await database
    .update(rightsRequests)
    .set({
      status: "closed",
      outcome: input.outcome,
      closedAt: input.at,
      receiptId: input.receiptId,
      providerConversationId: null,
      deliveryHint: null,
      leaseUntil: null,
      retryAt: null,
    })
    .where(eq(rightsRequests.id, id));
}

/**
 * A "delete everything" still waiting on their word, inside the window it counts for, with when
 * it was asked and whether a provider still holds its question back (LPL1).
 */
export async function findAskedErasure<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly subjectHash: string; readonly since: Date }
) {
  const [row] = await database
    .select({
      id: rightsRequests.id,
      openedAt: rightsRequests.openedAt,
      retryAt: rightsRequests.retryAt,
    })
    .from(rightsRequests)
    .where(
      and(
        eq(rightsRequests.kind, "erase"),
        eq(rightsRequests.status, "asked"),
        eq(rightsRequests.subjectHash, input.subjectHash),
        gt(rightsRequests.openedAt, input.since)
      )
    )
    .orderBy(desc(rightsRequests.openedAt))
    .limit(1);
  return row;
}

/**
 * Every "delete everything" still waiting on their word, however old. Read on each message from
 * someone with an account, by an index, because the question says that anything else they say
 * keeps it, so anything else has to find it.
 */
export async function listAskedErasures<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHash: string) {
  const rows = await database
    .select({ id: rightsRequests.id })
    .from(rightsRequests)
    .where(
      and(
        eq(rightsRequests.subjectHash, subjectHash),
        eq(rightsRequests.kind, "erase"),
        eq(rightsRequests.status, "asked")
      )
    );
  return rows.map((row) => row.id);
}

/** Their yes. One atomic step, so one tap cannot start two deletions. */
export async function approveAskedErasure<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  const rows = await database
    .update(rightsRequests)
    .set({ status: "approved" })
    .where(and(eq(rightsRequests.id, id), eq(rightsRequests.status, "asked")))
    .returning({ id: rightsRequests.id });
  return rows.length > 0;
}

/**
 * Nothing more of theirs should start while a deletion is on its way. Read once per burst,
 * beside whether they have stopped.
 */
export async function erasureUnderway<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({ id: rightsRequests.id })
    .from(rightsRequests)
    .where(
      and(
        eq(rightsRequests.userId, userId),
        eq(rightsRequests.kind, "erase"),
        inArray(rightsRequests.status, ["approved", "running"])
      )
    )
    .limit(1);
  return row !== undefined;
}

const erasureColumns = {
  id: rightsRequests.id,
  subjectHash: rightsRequests.subjectHash,
  userId: rightsRequests.userId,
  workspaceId: rightsRequests.workspaceId,
  channel: rightsRequests.channel,
  market: rightsRequests.market,
  providerConversationId: rightsRequests.providerConversationId,
  deliveryHint: rightsRequests.deliveryHint,
  openedAt: rightsRequests.openedAt,
  outcome: rightsRequests.outcome,
};

/**
 * Deletions someone said yes to. Each is taken by one caller, with a lease, because the process
 * doing one can die halfway. A half-done one is safe to start over: every step finds what is
 * left. One held by a legal hold comes round again until the hold ends.
 */
export async function claimDueErasures<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly now: Date;
    readonly leaseMs: number;
    readonly limit: number;
    /** Left alone for a moment, for the process that took the yes to do it itself. */
    readonly approvedBefore: Date;
    readonly onlyId?: string | undefined;
  }
) {
  const { now, leaseMs, limit, approvedBefore, onlyId } = input;
  const due = await database
    .select({ id: rightsRequests.id })
    .from(rightsRequests)
    .where(
      and(
        eq(rightsRequests.kind, "erase"),
        onlyId === undefined ? undefined : eq(rightsRequests.id, onlyId),
        or(
          and(
            eq(rightsRequests.status, "approved"),
            onlyId === undefined
              ? lt(rightsRequests.openedAt, approvedBefore)
              : undefined
          ),
          eq(rightsRequests.status, "held"),
          and(
            eq(rightsRequests.status, "running"),
            lt(rightsRequests.leaseUntil, now)
          )
        )
      )
    )
    .limit(limit);
  if (due.length === 0) return [];
  return database
    .update(rightsRequests)
    .set({
      status: "running",
      leaseUntil: new Date(now.getTime() + leaseMs),
    })
    .where(
      and(
        inArray(
          rightsRequests.id,
          due.map((row) => row.id)
        ),
        or(
          inArray(rightsRequests.status, ["approved", "held"]),
          lt(rightsRequests.leaseUntil, now)
        )
      )
    )
    .returning(erasureColumns);
}

export async function setErasureStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  id: string,
  status: "held" | "approved"
) {
  await database
    .update(rightsRequests)
    .set({
      status,
      leaseUntil: null,
      // The mark that they have been told, so a hold that lasts a year says so once.
      outcome: status === "held" ? "legal_hold" : null,
    })
    .where(eq(rightsRequests.id, id));
}

/** The data has gone and the receipt is signed. Only telling them is left. */
export async function markReceiptOwed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  id: string,
  input: { readonly receiptId: string }
) {
  await database
    .update(rightsRequests)
    .set({
      status: "receipt_owed",
      receiptId: input.receiptId,
      leaseUntil: null,
    })
    .where(eq(rightsRequests.id, id));
}

/**
 * Receipts still to be told, each taken by one caller for a moment, so two replicas never say
 * one twice. Whichever has waited longest goes first, so one nobody can deliver goes to the
 * back and cannot hold up the others.
 */
export async function claimReceiptsOwed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly now: Date;
    readonly leaseMs: number;
    readonly limit: number;
  }
) {
  const { now, leaseMs, limit } = input;
  const free = or(
    isNull(rightsRequests.leaseUntil),
    lt(rightsRequests.leaseUntil, now)
  );
  const owed = eq(rightsRequests.status, "receipt_owed");
  return database
    .update(rightsRequests)
    .set({ leaseUntil: new Date(now.getTime() + leaseMs) })
    .where(
      and(
        owed,
        free,
        inArray(
          rightsRequests.id,
          database
            .select({ id: rightsRequests.id })
            .from(rightsRequests)
            .where(and(owed, free))
            .orderBy(sql`${rightsRequests.leaseUntil} ASC NULLS FIRST`)
            .limit(limit)
        )
      )
    )
    .returning({ ...erasureColumns, receiptId: rightsRequests.receiptId });
}

/** How many of each kind are open, and how long the oldest has waited, for an operator's gauge. */
export async function countOpenRightsRequests<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return database
    .select({
      kind: rightsRequests.kind,
      market: rightsRequests.market,
      open: sql<string>`count(*)`,
      oldest: sql<string>`min(${rightsRequests.openedAt})`,
    })
    .from(rightsRequests)
    .where(ne(rightsRequests.status, "closed"))
    .groupBy(rightsRequests.kind, rightsRequests.market);
}

/** A provider said to wait. This says when to try telling them again, and what to work out. */
export async function holdRightsAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  id: string,
  input: { readonly retryAt: Date; readonly askedAs: string }
) {
  await database
    .update(rightsRequests)
    .set({ retryAt: input.retryAt, askedAs: input.askedAs })
    .where(eq(rightsRequests.id, id));
}

/** It went, or it never will, so nothing comes back for it. */
export async function settleRightsAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  await database
    .update(rightsRequests)
    .set({ retryAt: null })
    .where(eq(rightsRequests.id, id));
}

/**
 * Answers a provider held up, each taken by one caller for a moment, on any replica. Past the
 * lease whoever took it has gone, so it comes round again, and a fixed line can stand being said
 * twice better than not being said.
 */
export async function claimRightsAnswersDue<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly now: Date;
    readonly leaseMs: number;
    readonly limit: number;
  }
) {
  const { now, leaseMs, limit } = input;
  const due = and(
    lte(rightsRequests.retryAt, now),
    ne(rightsRequests.status, "closed")
  );
  return database
    .update(rightsRequests)
    .set({ retryAt: new Date(now.getTime() + leaseMs) })
    .where(
      and(
        due,
        inArray(
          rightsRequests.id,
          database
            .select({ id: rightsRequests.id })
            .from(rightsRequests)
            .where(due)
            .orderBy(asc(rightsRequests.retryAt))
            .limit(limit)
        )
      )
    )
    .returning({ ...erasureColumns, askedAs: rightsRequests.askedAs });
}

/** What a question nobody answered comes to. They are told if they ever answer it. */
export async function expireAskedErasures<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, input: { readonly before: Date }) {
  const rows = await database
    .update(rightsRequests)
    .set({
      status: "closed",
      outcome: "expired",
      closedAt: sql`now()`,
      providerConversationId: null,
      deliveryHint: null,
    })
    .where(
      and(
        eq(rightsRequests.kind, "erase"),
        eq(rightsRequests.status, "asked"),
        lt(rightsRequests.openedAt, input.before)
      )
    )
    .returning({ id: rightsRequests.id });
  return rows.length;
}

/**
 * A deletion finished a moment ago, so a message from before it is a provider repeating itself
 * and not someone new. Read only for someone with no account, which is the case that matters.
 */
export async function lastErasedAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHash: string) {
  const [row] = await database
    .select({ at: rightsRequests.closedAt })
    .from(rightsRequests)
    .where(
      and(
        eq(rightsRequests.subjectHash, subjectHash),
        eq(rightsRequests.kind, "erase"),
        eq(rightsRequests.status, "closed"),
        eq(rightsRequests.outcome, "completed")
      )
    )
    .orderBy(desc(rightsRequests.closedAt))
    .limit(1);
  return row?.at ?? undefined;
}

/**
 * The last link from a closed deletion to the person who asked goes, once no provider could
 * still be retrying. What is left is two random ids that point at nothing, kept so the deletion
 * can be run again after a restore from a backup.
 */
export async function forgetErasedSubjects<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .update(rightsRequests)
    // The second pass's hashes and person ref go with it (finding 132).
    .set({ subjectHash: null, lateSubjects: null, latePersonRef: null })
    .where(
      and(
        eq(rightsRequests.kind, "erase"),
        eq(rightsRequests.status, "closed"),
        or(
          isNotNull(rightsRequests.subjectHash),
          isNotNull(rightsRequests.lateSubjects),
          isNotNull(rightsRequests.latePersonRef)
        ),
        lt(
          rightsRequests.closedAt,
          new Date(now.getTime() - replayWindowDays * dayMs)
        )
      )
    )
    .returning({ id: rightsRequests.id });
  return rows.length;
}

export async function purgeEndedRequests<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(rightsRequests)
    .where(
      and(
        eq(rightsRequests.status, "closed"),
        lte(rightsRequests.keepUntil, now)
      )
    )
    .returning({ id: rightsRequests.id });
  return rows.length;
}

/** Every request, the open ones with a clock on them first, for an operator. */
export async function listRightsRequests<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly openOnly: boolean; readonly limit: number }
) {
  return database
    .select({
      id: rightsRequests.id,
      kind: rightsRequests.kind,
      status: rightsRequests.status,
      outcome: rightsRequests.outcome,
      channel: rightsRequests.channel,
      market: rightsRequests.market,
      openedAt: rightsRequests.openedAt,
      dueAt: rightsRequests.dueAt,
      dueWords: rightsRequests.dueWords,
      dueSource: rightsRequests.dueSource,
      targetAt: rightsRequests.targetAt,
      closedAt: rightsRequests.closedAt,
      receiptId: rightsRequests.receiptId,
    })
    .from(rightsRequests)
    .where(input.openOnly ? ne(rightsRequests.status, "closed") : undefined)
    .orderBy(
      sql`${rightsRequests.closedAt} IS NOT NULL`,
      asc(rightsRequests.dueAt),
      desc(rightsRequests.openedAt)
    )
    .limit(input.limit);
}

/** Every deletion that has finished, for running them again after a restore. */
export async function listCompletedErasures<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return database
    .select({
      id: rightsRequests.id,
      userId: rightsRequests.userId,
      workspaceId: rightsRequests.workspaceId,
      subjectHash: rightsRequests.subjectHash,
      market: rightsRequests.market,
    })
    .from(rightsRequests)
    .where(
      and(
        eq(rightsRequests.kind, "erase"),
        eq(rightsRequests.status, "closed"),
        eq(rightsRequests.outcome, "completed"),
        isNotNull(rightsRequests.userId)
      )
    );
}

/** Whether this account has come back with a restore. */
export async function accountExists<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row !== undefined;
}

// A link to their data --------------------------------------------------------------------

export async function createExportLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly tokenHash: string;
    readonly requestId: string;
    readonly userId: string;
    readonly expiresAt: Date;
  }
) {
  await database.insert(exportLinks).values(input);
}

/** Good once, inside its time. Of two clicks, one gets the file and the other gets nothing. */
export async function claimExportLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, tokenHash: string, now: Date) {
  const [row] = await database
    .update(exportLinks)
    .set({ usedAt: now })
    .where(
      and(
        eq(exportLinks.tokenHash, tokenHash),
        isNull(exportLinks.usedAt),
        gt(exportLinks.expiresAt, now)
      )
    )
    .returning({
      requestId: exportLinks.requestId,
      userId: exportLinks.userId,
    });
  return row;
}

/** A link nobody used is a request that came to nothing. */
export async function closeUnusedExports<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .update(rightsRequests)
    .set({
      status: "closed",
      outcome: "link_expired",
      closedAt: now,
      providerConversationId: null,
      deliveryHint: null,
    })
    .where(
      and(
        ne(rightsRequests.status, "closed"),
        inArray(
          rightsRequests.id,
          database
            .select({ id: exportLinks.requestId })
            .from(exportLinks)
            .where(
              and(lte(exportLinks.expiresAt, now), isNull(exportLinks.usedAt))
            )
        )
      )
    )
    .returning({ id: rightsRequests.id });
  return rows.length;
}

/** What an export link needs to know about the request it answers. */
export async function readExportRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select({
      subjectHash: rightsRequests.subjectHash,
      workspaceId: rightsRequests.workspaceId,
      market: rightsRequests.market,
      channel: rightsRequests.channel,
    })
    .from(rightsRequests)
    .where(eq(rightsRequests.id, id))
    .limit(1);
  return row;
}

/** The file could not be made, so the link still has its one use. */
export async function releaseExportLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, tokenHash: string) {
  await database
    .update(exportLinks)
    .set({ usedAt: null })
    .where(eq(exportLinks.tokenHash, tokenHash));
}

export async function purgeEndedExportLinks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(exportLinks)
    .where(lte(exportLinks.expiresAt, now))
    .returning({ id: exportLinks.tokenHash });
  return rows.length;
}

// Receipts --------------------------------------------------------------------------------

export async function saveErasureReceipt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly body: ErasureReceipt;
    readonly keyId: string;
    readonly signature: string;
    readonly keepUntil: Date;
  }
) {
  await database
    .insert(erasureReceipts)
    .values({
      id: input.id,
      body: input.body,
      keyId: input.keyId,
      signature: input.signature,
      keepUntil: input.keepUntil,
    })
    .onConflictDoNothing({ target: erasureReceipts.id });
}

export async function readErasureReceipt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(erasureReceipts)
    .where(eq(erasureReceipts.id, id))
    .limit(1);
  return row;
}

export async function purgeEndedReceipts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(erasureReceipts)
    .where(lte(erasureReceipts.keepUntil, now))
    .returning({ id: erasureReceipts.id });
  return rows.length;
}

// What we hold ----------------------------------------------------------------------------

/** What "what do you know about me" and an export read. All of it, and from where it lives. */
export async function readWhatWeHold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly workspaceId: string;
    readonly subjectHash: string;
  }
) {
  const { userId, workspaceId, subjectHash } = input;
  const [identities, threads, memory, profile, work, recipes] =
    await Promise.all([
      database
        .select()
        .from(channelIdentities)
        .where(eq(channelIdentities.userId, userId)),
      database
        .select({
          id: conversations.id,
          channel: conversations.channel,
          market: conversations.market,
          createdAt: conversations.createdAt,
        })
        .from(conversations)
        .where(eq(conversations.userId, userId)),
      database
        .select({ content: memoryDocuments.content })
        .from(memoryDocuments)
        .where(eq(memoryDocuments.workspaceId, workspaceId)),
      database
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.workspaceId, workspaceId))
        .limit(1),
      database
        .select({
          id: workstreams.id,
          content: workstreams.content,
          updatedAt: workstreams.updatedAt,
        })
        .from(workstreams)
        .where(
          and(
            eq(workstreams.workspaceId, workspaceId),
            isNotNull(workstreams.content)
          )
        ),
      // The routes they keep on sites (REC1), by host and flow, never a value: what "what do
      // you know about me" names in one line (F42).
      database
        .selectDistinct({
          site: browserRecipes.site,
          flow: browserRecipes.flow,
        })
        .from(browserRecipes)
        .where(
          and(
            eq(browserRecipes.workspaceId, workspaceId),
            eq(browserRecipes.createdByUserId, userId)
          )
        )
        .orderBy(asc(browserRecipes.site), asc(browserRecipes.flow)),
    ]);
  // What they agreed to under any chat of theirs, oldest first (finding 65).
  const consent = (
    await Promise.all(
      [
        ...new Set([
          subjectHash,
          ...identities.map((identity) =>
            hashOfSubject(identity.channel, identity.externalId)
          ),
        ]),
      ].map((hash) => listConsent(database, hash))
    )
  )
    .flat()
    .toSorted((one, other) => one.at.getTime() - other.at.getTime());
  const threadIds = threads.map((row) => row.id);
  const [messages] =
    threadIds.length === 0
      ? []
      : await database
          .select({
            count: sql<string>`count(*)`,
            oldest: sql<Date | null>`min(${conversationMessages.createdAt})`,
          })
          .from(conversationMessages)
          .where(inArray(conversationMessages.conversationId, threadIds));
  return {
    identities,
    threads,
    memoryDocuments: memory.map((row) => row.content),
    profile: profile[0],
    work,
    consent,
    siteRecipes: recipes,
    messageCount: Number(messages?.count ?? 0),
    oldestMessageAt: messages?.oldest ? new Date(messages.oldest) : undefined,
  };
}

/** Everything else an export carries, which nothing says aloud in a chat. */
export async function readExportRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly workspaceId: string; readonly threadIds: readonly string[] }
) {
  const { workspaceId, threadIds } = input;
  const [
    messages,
    schedules,
    browserWork,
    savedChats,
    vault,
    requests,
    work,
    liveLocation,
  ] = await Promise.all([
    threadIds.length === 0
      ? []
      : database
          .select({
            conversation: conversationMessages.conversationId,
            channel: conversationMessages.channel,
            direction: conversationMessages.direction,
            body: openedOrNot(conversationMessages.body),
            status: conversationMessages.status,
            at: conversationMessages.createdAt,
            attachments: conversationMessages.attachments,
          })
          .from(conversationMessages)
          .where(inArray(conversationMessages.conversationId, threadIds))
          .orderBy(asc(conversationMessages.id)),
    database
      .select({
        prompt: scheduledAgentJobs.prompt,
        say: scheduledAgentJobs.say,
        status: scheduledAgentJobs.status,
        timing: scheduledAgentJobs.timing,
        // What a routine kept from its last run to compare the next against (NL10).
        kept: scheduledAgentJobs.state,
        createdAt: scheduledAgentJobs.createdAt,
      })
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.workspaceId, workspaceId)),
    database
      .select({
        task: browserTraces.task,
        status: browserTraces.status,
        result: browserTraces.resultMessage,
        startedAt: browserTraces.startedAt,
      })
      .from(browserTraces)
      .where(eq(browserTraces.workspaceId, workspaceId)),
    database
      .select({ title: chats.title, createdAt: chats.createdAt })
      .from(chats)
      .where(eq(chats.workspaceId, workspaceId)),
    // Labels only. What is in a vault entry is never written anywhere else, this included.
    database
      .select({
        kind: vaultItems.kind,
        label: vaultItems.label,
        createdAt: vaultItems.createdAt,
      })
      .from(vaultItems)
      .where(eq(vaultItems.workspaceId, workspaceId)),
    database
      .select({
        kind: rightsRequests.kind,
        status: rightsRequests.status,
        outcome: rightsRequests.outcome,
        openedAt: rightsRequests.openedAt,
        closedAt: rightsRequests.closedAt,
      })
      .from(rightsRequests)
      .where(eq(rightsRequests.workspaceId, workspaceId)),
    // What is kept of work done for them: its label and how it went, and its words while it runs.
    threadIds.length === 0
      ? []
      : database
          .select({
            label: backgroundTasks.label,
            request: backgroundTasks.request,
            status: backgroundTasks.status,
            verdict: backgroundTasks.verdict,
            createdAt: backgroundTasks.createdAt,
            finishedAt: backgroundTasks.finishedAt,
          })
          .from(backgroundTasks)
          .where(inArray(backgroundTasks.conversationId, threadIds)),
    // A location they are sharing live right now: its newest point only, kept until the share
    // ends and at most a day (LM8). Nothing older is kept, so nothing older can be here.
    threadIds.length === 0
      ? []
      : database
          .select({
            latitude: liveLocations.latitude,
            longitude: liveLocations.longitude,
            sharedUntil: liveLocations.liveUntil,
            at: liveLocations.updatedAt,
          })
          .from(liveLocations)
          .where(inArray(liveLocations.conversationId, threadIds)),
  ]);
  return {
    // A message whose words no key we hold opens is listed with when, where and which way it went,
    // its words null and marked so (DAR13): an export is never refused for one.
    messages: messages.map(({ body, ...message }) =>
      Object.assign(
        message,
        body.opened ? { body: body.words } : { body: null, unreadable: true }
      )
    ),
    schedules,
    browserWork,
    savedChats,
    vault,
    requests,
    work,
    liveLocation,
  };
}

// Break glass -----------------------------------------------------------------------------

export async function openBreakGlass<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly subjectHash: string;
    readonly openedBy: string;
    readonly reasonCode: string;
    readonly expiresAt: Date;
  }
) {
  const [row] = await database
    .insert(breakGlassGrants)
    .values(input)
    .returning({ id: breakGlassGrants.id });
  if (!row) throw new Error("The grant did not stick.");
  return row.id;
}

export async function closeBreakGlass<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly closedBy: string; readonly at: Date }
) {
  const [row] = await database
    .update(breakGlassGrants)
    .set({ closedAt: input.at, closedBy: input.closedBy })
    .where(
      and(eq(breakGlassGrants.id, input.id), isNull(breakGlassGrants.closedAt))
    )
    .returning({
      subjectHash: breakGlassGrants.subjectHash,
      conversationId: breakGlassGrants.conversationId,
    });
  return row;
}

/** A grant that still counts: not closed, and not past its time. */
export async function readLiveBreakGlass<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, now: Date) {
  const [row] = await database
    .select()
    .from(breakGlassGrants)
    .where(
      and(
        eq(breakGlassGrants.id, id),
        isNull(breakGlassGrants.closedAt),
        gt(breakGlassGrants.expiresAt, now)
      )
    )
    .limit(1);
  return row;
}

export async function listBreakGlass<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return database
    .select()
    .from(breakGlassGrants)
    .orderBy(desc(breakGlassGrants.openedAt));
}

/** Grants past their time get closed, so a list of what is open tells the truth. */
export async function closeLapsedBreakGlass<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  return database
    .update(breakGlassGrants)
    .set({ closedAt: now, closedBy: "expired" })
    .where(
      and(
        isNull(breakGlassGrants.closedAt),
        lte(breakGlassGrants.expiresAt, now)
      )
    )
    .returning({
      id: breakGlassGrants.id,
      subjectHash: breakGlassGrants.subjectHash,
    });
}

/** The words of one conversation, for an open grant. The one reader of content there is. */
export async function readConversationForGrant<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, conversationId: string) {
  return database
    .select({
      direction: conversationMessages.direction,
      body: conversationMessages.body,
      at: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId))
    .orderBy(asc(conversationMessages.id));
}

/**
 * The newest receipt of a deletion this subject asked for. The request keeps who asked, and the
 * receipt names nobody, so this is the one way back to it from a chat.
 */
export async function latestReceiptOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHash: string) {
  const [row] = await database
    .select({ receiptId: rightsRequests.receiptId })
    .from(rightsRequests)
    .where(
      and(
        eq(rightsRequests.kind, "erase"),
        eq(rightsRequests.subjectHash, subjectHash),
        isNotNull(rightsRequests.receiptId)
      )
    )
    .orderBy(desc(rightsRequests.closedAt))
    .limit(1);
  return row?.receiptId ?? undefined;
}
