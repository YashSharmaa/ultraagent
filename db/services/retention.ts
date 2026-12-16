/**
 * What the schedule says has had its time, class by class and market by market. Each function
 * does one batch and says how many it took, so the job can put one row on the ledger per batch
 * and a large backlog does not sit in one transaction. A legal hold on someone keeps theirs
 * back, and one on everything is the job's to honour before it calls any of this.
 */
import { nothingKept } from "@core/control-plane/registry/pieces";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  documentWithout,
  momentsRunOut,
  withoutEnded,
} from "@core/rights/memory";
import type { MemoryEntry } from "@core/rights/memory";
import type { RetentionFloor } from "@core/rights/retention";
import { subjectHash } from "@shared/identity/subject-hash";
import { auditLegalHolds, auditSubjects } from "../schema/audit";
import { verification } from "../schema/auth";
import { browserImageArtifacts, browserTraces } from "../schema/browser";
import { connectorAttempts } from "../schema/connectors";
import { chats } from "../schema/chats";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
  memoryDocuments,
} from "../schema/messaging";
import { statutoryHolds } from "../schema/rights";
import { scheduledAgentJobs, scheduledAgentRuns } from "../schema/schedules";
import { backgroundTasks } from "../schema/tasks";
import { agentSessions } from "../schema/sessions";
import { workspaceMemberships, userProfiles } from "../schema/workspaces";
import { workstreams } from "../schema/workstreams";
import { dealFlowRuns, portfolioChases } from "../schema/investors";
import { invoices, moneyItems } from "../schema/money";
import type { AuditKeyring } from "./audit/keys";
import type { AuditDatabase } from "./audit/ledger";
import { sweepMemoryVectors } from "./memory-vectors";
import { purgeEndedErrands } from "./errands";
import { ownerOfMemory } from "./memory-documents";
import { purgeAutomations } from "./automations";
import { purgeExpiredActionCards } from "./action-cards";
import { purgeEndedTrips } from "./trips";
import { heldUnderFloor } from "./erasure";

const betterAuthPrefix = "better-auth:";

/** The accounts a hold on a named person covers. Held subjects are few, so this is cheap. */
export async function heldAccounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const holds = await database
    .select({ subjectHash: auditSubjects.subjectHash })
    .from(auditLegalHolds)
    .innerJoin(
      auditSubjects,
      eq(auditSubjects.subjectId, auditLegalHolds.subjectId)
    )
    .where(isNull(auditLegalHolds.releasedAt));
  const held = new Set(holds.map((row) => row.subjectHash));
  if (held.size === 0) return [];
  const identities = await database
    .select({
      userId: channelIdentities.userId,
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
    })
    .from(channelIdentities);
  return identities
    .filter(({ channel, externalId }) =>
      held.has(subjectHash(channel, externalId))
    )
    .map((row) => row.userId);
}

/**
 * The holds still standing, read from the holds themselves (C3V8): how many, and whether one of
 * them has no subject, which holds everything. `heldAccounts` names accounts only, so a hold on
 * everything leaves it empty; a pass that deletes what a hold keeps reads this as well.
 */
export async function standingHolds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const rows = await database
    .select({ subjectId: auditLegalHolds.subjectId })
    .from(auditLegalHolds)
    .where(isNull(auditLegalHolds.releasedAt));
  return {
    count: rows.length,
    onEverything: rows.some((row) => row.subjectId === null),
  };
}

/** Whether a hold stops this one person's data going, or everything's. */
export async function legalHoldCovers<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, hash: string) {
  const rows = await database
    .select({ subjectHash: auditSubjects.subjectHash })
    .from(auditLegalHolds)
    .leftJoin(
      auditSubjects,
      eq(auditSubjects.subjectId, auditLegalHolds.subjectId)
    )
    .where(
      and(
        isNull(auditLegalHolds.releasedAt),
        or(
          isNull(auditLegalHolds.subjectId),
          eq(auditSubjects.subjectHash, hash)
        )
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Whether a hold stops this account's data going: one on everything, or one on any chat linked
 * to it, or on the number it left on the waitlist page. A person's hold follows the person, not
 * the chat they happen to ask from (finding 62).
 */
export async function accountHeld<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const holds = await database
    .select({
      subjectId: auditLegalHolds.subjectId,
      subjectHash: auditSubjects.subjectHash,
    })
    .from(auditLegalHolds)
    .leftJoin(
      auditSubjects,
      eq(auditSubjects.subjectId, auditLegalHolds.subjectId)
    )
    .where(isNull(auditLegalHolds.releasedAt));
  if (holds.length === 0) return false;
  // A hold with no subject holds everything, as `legalHoldCovers` reads it.
  if (holds.some((row) => row.subjectId === null)) return true;
  const held = new Set(holds.map((row) => row.subjectHash));
  const identities = await database
    .select({
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
      phone: channelIdentities.phoneE164,
    })
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, userId));
  return identities.some(
    ({ channel, externalId, phone }) =>
      held.has(subjectHash(channel, externalId)) ||
      (phone !== null && held.has(subjectHash("waitlist", phone)))
  );
}

/**
 * Whether a hold keeps this person's data, read for a chat and for the account (finding 62):
 * `held`, `free`, or `unread` when the hold could not be read (finding 120). An unread hold keeps
 * the data as a hold would, so nothing goes that one might keep, but it is never said as a hold:
 * the deletion is unfinished, and the sweep runs it once a read says no hold covers it.
 */
export async function holdOn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly subjectHash?: string | undefined;
    readonly userId?: string | undefined;
  }
): Promise<"held" | "free" | "unread"> {
  try {
    if (
      input.subjectHash !== undefined &&
      (await legalHoldCovers(database, input.subjectHash))
    ) {
      return "held";
    }
    if (
      input.userId !== undefined &&
      (await accountHeld(database, input.userId))
    ) {
      return "held";
    }
    return "free";
  } catch {
    return "unread";
  }
}

/**
 * A Link sign-in nobody finished, once it has expired: its row names who started it and where it
 * was going (finding 317). How many went.
 */
export async function purgeEndedLinkAttempts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const gone = await database
    .delete(verification)
    .where(
      and(
        like(verification.identifier, "link-eve:%"),
        lte(verification.expiresAt, now)
      )
    )
    .returning({ id: verification.id });
  return gone.length;
}

function outsideHeld(
  column: typeof conversations.userId,
  held: readonly string[]
) {
  return held.length === 0 ? undefined : notInArray(column, [...held]);
}

/**
 * The conversations and sessions of everyone a hold covers, for the files stored under their
 * names. Those names are hashes, so the layer that makes them turns these into prefixes.
 */
export async function heldAttachmentOwners<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const held = await heldAccounts(database);
  if (held.length === 0) return { conversations: [], sessions: [] };
  const [threads, sessions] = await Promise.all([
    database
      .select({ id: conversations.id })
      .from(conversations)
      .where(inArray(conversations.userId, held)),
    database
      .select({ id: agentSessions.sessionId })
      .from(agentSessions)
      .where(
        inArray(
          agentSessions.createdByUserId,
          held.map((userId) => `${betterAuthPrefix}${userId}`)
        )
      ),
  ]);
  return {
    conversations: threads.map((row) => row.id),
    sessions: sessions.map((row) => row.id),
  };
}

/**
 * The oldest messages of one market past their time. What a floor reaches is sealed as it
 * goes. The newest thing each person said is noted on their thread first, because idle time
 * has to outlive the words it is measured from. A send still owed stays. No words are read but
 * those a floor keeps (`heldUnderFloor`, DAR13): a message sealed under a key we no longer hold
 * goes on time like any other, and never holds the batch behind it.
 */
export async function purgeMessagesBatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly before: Date;
    readonly floor: RetentionFloor | undefined;
    readonly keyring: AuditKeyring | undefined;
    readonly heldUsers: readonly string[];
    readonly now: Date;
    readonly limit: number;
  }
) {
  const { market, before, floor, keyring, heldUsers, now, limit } = input;
  return database.transaction(async (transaction) => {
    const rows = await transaction
      .select({
        id: conversationMessages.id,
        conversationId: conversationMessages.conversationId,
        direction: conversationMessages.direction,
        channel: conversationMessages.channel,
        createdAt: conversationMessages.createdAt,
      })
      .from(conversationMessages)
      .innerJoin(
        conversations,
        eq(conversations.id, conversationMessages.conversationId)
      )
      .where(
        and(
          eq(conversations.market, market),
          lt(conversationMessages.createdAt, before),
          notInArray(conversationMessages.status, ["deferred", "sending"]),
          outsideHeld(conversations.userId, heldUsers)
        )
      )
      .orderBy(asc(conversationMessages.id))
      .limit(limit);
    if (rows.length === 0) return { taken: 0, sealed: 0 };

    const lastSaid = new Map<string, Date>();
    for (const row of rows) {
      const seen = lastSaid.get(row.conversationId);
      if (row.direction === "in" && (!seen || row.createdAt > seen)) {
        lastSaid.set(row.conversationId, row.createdAt);
      }
    }
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
    for (const [conversationId, at] of lastSaid) {
      await transaction
        .update(conversations)
        .set({
          lastInboundAt: sql`GREATEST(${conversations.lastInboundAt}, ${at.toISOString()}::timestamptz)`,
        })
        .where(eq(conversations.id, conversationId));
    }
    /* oxlint-enable eslint/no-await-in-loop */

    const holds = await heldUnderFloor(transaction, {
      messages: rows,
      floor,
      keyring,
      market,
      subjectHash: undefined,
      now,
    });
    if (holds.length > 0) {
      await transaction.insert(statutoryHolds).values([...holds]);
    }
    await transaction.delete(conversationMessages).where(
      inArray(
        conversationMessages.id,
        rows.map((row) => row.id)
      )
    );
    return { taken: rows.length, sealed: holds.length };
  });
}

/**
 * Turn timing goes with the words. It holds none, and the taint gate reads it for as long as a
 * session can hold what a turn read, which the session's own limit keeps to this same window.
 */
export async function purgeTurnsBatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly before: Date;
    readonly heldUsers: readonly string[];
    readonly limit: number;
  }
) {
  const doomed = await database
    .select({ key: conversationTurns.turnKey })
    .from(conversationTurns)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationTurns.conversationId)
    )
    .where(
      and(
        eq(conversations.market, input.market),
        lt(conversationTurns.createdAt, input.before),
        outsideHeld(conversations.userId, input.heldUsers)
      )
    )
    .limit(input.limit);
  if (doomed.length === 0) return 0;
  const rows = await database
    .delete(conversationTurns)
    .where(
      inArray(
        conversationTurns.turnKey,
        doomed.map((row) => row.key)
      )
    )
    .returning({ key: conversationTurns.turnKey });
  return rows.length;
}

/** The workspaces of everyone in a market, for the older tables that only know a workspace. */
function workspacesInMarket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, market: string) {
  return database
    .select({ workspaceId: workspaceMemberships.workspaceId })
    .from(workspaceMemberships)
    .innerJoin(
      conversations,
      sql`${workspaceMemberships.userId} = ${betterAuthPrefix} || ${conversations.userId}`
    )
    .where(eq(conversations.market, market));
}

/**
 * A deal flow run's and a portfolio chase's own clocks (8G, IV9), except where a legal hold keeps
 * them. Here and not in the investor desk's service, which reads the app's own database handle, so
 * the retention job and `pnpm ctl` load no application environment.
 */
async function purgeEndedInvestorDesk<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: Date; readonly heldUsers: readonly string[] }
) {
  const runs = await database
    .delete(dealFlowRuns)
    .where(
      and(
        lte(dealFlowRuns.expiresAt, input.now),
        input.heldUsers.length === 0
          ? undefined
          : notInArray(dealFlowRuns.userId, [...input.heldUsers])
      )
    )
    .returning({ id: dealFlowRuns.id });
  const chases = await database
    .delete(portfolioChases)
    .where(
      and(
        lte(portfolioChases.expiresAt, input.now),
        input.heldUsers.length === 0
          ? undefined
          : notInArray(portfolioChases.userId, [...input.heldUsers])
      )
    )
    .returning({ id: portfolioChases.id });
  return runs.length + chases.length;
}

/**
 * The money desk's rows and invoices at their own `expires_at` (9B, MO12): money that moved a
 * quarter after its day, a closed bill, payee or subscription a month after, an invoice 400 days
 * after it was made; except where a legal hold keeps them.
 */
async function purgeExpiredMoney<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: Date; readonly heldUsers: readonly string[] }
) {
  const rows = await database
    .delete(moneyItems)
    .where(
      and(
        lte(moneyItems.expiresAt, input.now),
        input.heldUsers.length === 0
          ? undefined
          : notInArray(moneyItems.userId, [...input.heldUsers])
      )
    )
    .returning({ id: moneyItems.id });
  const bills = await database
    .delete(invoices)
    .where(
      and(
        lte(invoices.expiresAt, input.now),
        input.heldUsers.length === 0
          ? undefined
          : notInArray(invoices.userId, [...input.heldUsers])
      )
    )
    .returning({ id: invoices.id });
  return rows.length + bills.length;
}

/**
 * What the older tables keep of a person's words: a browser assignment and what came of it, a
 * chat's title, and what a scheduled run said. Each hangs off a workspace, and one that nobody
 * has a conversation in goes by the deployment's default.
 */
export async function purgeWorkBatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string | undefined;
    readonly before: Date;
    readonly heldUsers: readonly string[];
  }
) {
  const { market, before, heldUsers } = input;
  const inMarket = (column: AnyPgColumn) =>
    market === undefined
      ? notInArray(
          column,
          database
            .select({ workspaceId: workspaceMemberships.workspaceId })
            .from(workspaceMemberships)
            .innerJoin(
              conversations,
              sql`${workspaceMemberships.userId} = ${betterAuthPrefix} || ${conversations.userId}`
            )
        )
      : inArray(column, workspacesInMarket(database, market));
  const inScope = (column: AnyPgColumn) =>
    heldUsers.length === 0
      ? inMarket(column)
      : and(
          inMarket(column),
          notInArray(
            column,
            database
              .select({ workspaceId: workspaceMemberships.workspaceId })
              .from(workspaceMemberships)
              .where(
                inArray(
                  workspaceMemberships.userId,
                  heldUsers.map((userId) => `${betterAuthPrefix}${userId}`)
                )
              )
          )
        );
  const traces = await database
    .delete(browserTraces)
    .where(
      and(
        lt(browserTraces.startedAt, before),
        inScope(browserTraces.workspaceId)
      )
    )
    .returning({ id: browserTraces.sessionId });
  const titles = await database
    .delete(chats)
    .where(and(lt(chats.updatedAt, before), inScope(chats.workspaceId)))
    .returning({ id: chats.sessionId });
  const ended = await database
    .delete(scheduledAgentRuns)
    .where(
      and(
        lt(scheduledAgentRuns.updatedAt, before),
        inArray(scheduledAgentRuns.status, ["completed", "dead_letter"]),
        inArray(
          scheduledAgentRuns.jobId,
          database
            .select({ id: scheduledAgentJobs.id })
            .from(scheduledAgentJobs)
            .where(inScope(scheduledAgentJobs.workspaceId))
        )
      )
    )
    .returning({ id: scheduledAgentRuns.id });
  // A reminder that has run, been cancelled or sat paused this long, with nothing left owing on
  // it. A paused one was theirs to bring back until now, and past this it has had its time.
  const jobs = await database
    .delete(scheduledAgentJobs)
    .where(
      and(
        lt(scheduledAgentJobs.updatedAt, before),
        inArray(scheduledAgentJobs.status, ["completed", "deleted", "paused"]),
        inScope(scheduledAgentJobs.workspaceId),
        notExists(
          database
            .select({ id: scheduledAgentRuns.id })
            .from(scheduledAgentRuns)
            .where(
              and(
                eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id),
                openOrOwing()
              )
            )
        )
      )
    )
    .returning({ id: scheduledAgentJobs.id });
  // Who a session was, which says nothing once its runs have gone, and they have by now.
  const sessions = await database
    .delete(agentSessions)
    .where(
      and(
        lt(agentSessions.createdAt, before),
        inScope(agentSessions.workspaceId)
      )
    )
    .returning({ id: agentSessions.sessionId });
  // Background work that ended before this, what it was asked with it, and what it read.
  const work = await database
    .delete(backgroundTasks)
    .where(
      and(
        lt(backgroundTasks.createdAt, before),
        isNotNull(backgroundTasks.finishedAt),
        market === undefined ? undefined : eq(backgroundTasks.market, market),
        heldUsers.length === 0
          ? undefined
          : notInArray(backgroundTasks.userId, [...heldUsers])
      )
    )
    .returning({ id: backgroundTasks.id });
  // Errands that ended before this, with what they kept and offered (decision ER10).
  const errandRows = await purgeEndedErrands(database, {
    market,
    before,
    heldUsers,
    now: new Date(),
  });
  // Deal flow runs after 14 days and portfolio chases after 45, on their own clocks (IV9).
  const investorRows = await purgeEndedInvestorDesk(database, {
    now: new Date(),
    heldUsers,
  });
  // Cards of next steps and voice notes' lists, a day after their own time (decision AC9).
  const cardRows = await purgeExpiredActionCards(database, {
    now: new Date(),
    heldUsers,
  });
  // Automations' runs after 30 days, and an automation 30 days after it ended (decision AT13).
  const automationRows = await purgeAutomations(database, {
    now: Date.now(),
    heldUsers,
  });
  // Trips that ended before this, with their receipts; one offered and never taken once over (TR10).
  const tripRows = await purgeEndedTrips(database, {
    market,
    before,
    heldUsers,
  });
  // The money desk's rows and invoices at their own time (9B, MO12).
  const moneyRows = await purgeExpiredMoney(database, {
    now: new Date(),
    heldUsers,
  });
  return (
    traces.length +
    titles.length +
    ended.length +
    jobs.length +
    sessions.length +
    work.length +
    errandRows +
    investorRows +
    cardRows +
    automationRows +
    tripRows +
    moneyRows
  );
}

/** A run still to happen, or one whose report has not gone: each reads the job's words. */
function openOrOwing() {
  return or(
    inArray(scheduledAgentRuns.status, [
      "queued",
      "running",
      "waiting_for_input",
    ]),
    inArray(scheduledAgentRuns.reportStatus, ["pending", "queued"])
  );
}

/**
 * The words of a reminder that has finished or been cancelled, as soon as nothing can still read
 * them. The row stays for a while, to say what happened, with nothing of theirs on it: what they
 * asked to be told is theirs only for as long as it is going to be told. Pass one job to clear it
 * at the moment it ends. With none, this catches whatever a process died before clearing.
 */
export async function clearWordsOfEndedJobs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, jobId?: string) {
  // A legal hold on someone keeps theirs, these words included, and one on everything keeps all.
  const [everything] = await database
    .select({ id: auditLegalHolds.id })
    .from(auditLegalHolds)
    .where(
      and(isNull(auditLegalHolds.releasedAt), isNull(auditLegalHolds.subjectId))
    )
    .limit(1);
  if (everything) return 0;
  const held = await heldAccounts(database);
  const rows = await database
    .update(scheduledAgentJobs)
    // A routine's kept state is its words too (decision NL10), and goes with them, as does its
    // task by its pieces (registry batch 7b, PRG238).
    .set({ prompt: "", task: nothingKept(), say: null, state: null })
    .where(
      and(
        jobId === undefined ? undefined : eq(scheduledAgentJobs.id, jobId),
        held.length === 0
          ? undefined
          : notInArray(
              scheduledAgentJobs.createdByUserId,
              held.map((userId) => `${betterAuthPrefix}${userId}`)
            ),
        inArray(scheduledAgentJobs.status, ["completed", "deleted"]),
        or(
          ne(scheduledAgentJobs.prompt, ""),
          sql`${scheduledAgentJobs.task} <> '[]'::jsonb`,
          isNotNull(scheduledAgentJobs.say),
          isNotNull(scheduledAgentJobs.state)
        ),
        notExists(
          database
            .select({ id: scheduledAgentRuns.id })
            .from(scheduledAgentRuns)
            .where(
              and(
                eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id),
                openOrOwing()
              )
            )
        )
      )
    )
    .returning({ id: scheduledAgentJobs.id });
  return rows.length;
}

/** Images a browser worker captured, past their time. Bytes go first, so these say where. */
export async function listOldBrowserImages<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly before: Date;
    readonly heldUsers: readonly string[];
    readonly limit: number;
  }
) {
  const { market, before, heldUsers, limit } = input;
  return database
    .select({
      id: browserImageArtifacts.id,
      path: browserImageArtifacts.storagePathname,
    })
    .from(browserImageArtifacts)
    .where(
      and(
        lt(browserImageArtifacts.createdAt, before),
        inArray(
          browserImageArtifacts.workspaceId,
          workspacesInMarket(database, market)
        ),
        heldUsers.length === 0
          ? undefined
          : notInArray(
              browserImageArtifacts.createdByUserId,
              heldUsers.map((userId) => `${betterAuthPrefix}${userId}`)
            )
      )
    )
    .limit(limit);
}

export async function deleteBrowserImageRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, ids: readonly string[]) {
  if (ids.length === 0) return 0;
  const rows = await database
    .delete(browserImageArtifacts)
    .where(inArray(browserImageArtifacts.id, [...ids]))
    .returning({ id: browserImageArtifacts.id });
  return rows.length;
}

/** A sealed row at the end of its floor. Nothing else ever comes to read it. */
export async function purgeEndedHolds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(statutoryHolds)
    .where(lte(statutoryHolds.heldUntil, now))
    .returning({ id: statutoryHolds.id });
  return rows.length;
}

/**
 * Facts past their end date come out of the document for good. A read has hidden them since
 * that day, and this is what makes it true of the table. Whoever else wrote in the meantime
 * wins, and the next run takes it.
 */
export async function purgeEndedMemory<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly today: string; readonly heldUsers: readonly string[] }
) {
  const { today, heldUsers } = input;
  const rows = await database
    .select({
      key: memoryDocuments.key,
      workspaceId: memoryDocuments.workspaceId,
      content: memoryDocuments.content,
      version: memoryDocuments.version,
    })
    .from(memoryDocuments)
    .where(
      and(
        like(memoryDocuments.content, "%[until %"),
        heldUsers.length === 0
          ? undefined
          : or(
              isNull(memoryDocuments.workspaceId),
              notInArray(
                memoryDocuments.workspaceId,
                database
                  .select({ workspaceId: workspaceMemberships.workspaceId })
                  .from(workspaceMemberships)
                  .where(
                    inArray(
                      workspaceMemberships.userId,
                      heldUsers.map((userId) => `${betterAuthPrefix}${userId}`)
                    )
                  )
              )
            )
      )
    );
  let removed = 0;
  // Moments that ran out with no line and no turn, per market of the person, for the `eq.moment`
  // point (EQ62): a count of what we did, with the market and nothing else (EQ70).
  const momentsExpired = new Map<string, number>();
  /* oxlint-disable eslint/no-await-in-loop -- One document at a time, each its own write. */
  for (const row of rows) {
    const next = withoutEnded(row.content, today);
    if (next.removed > 0) {
      const written = await database
        .update(memoryDocuments)
        .set({
          content: next.document,
          version: sql`${memoryDocuments.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(memoryDocuments.key, row.key),
            eq(memoryDocuments.version, row.version)
          )
        )
        .returning({ key: memoryDocuments.key });
      if (written.length > 0) {
        // The lines that ran out take their search copies with them (R3BY2).
        await sweepMemoryVectors(database, {
          key: row.key,
          content: next.document,
        });
        removed += next.removed;
        const ranOut = momentsRunOut(row.content, today);
        const owner =
          ranOut > 0 && row.workspaceId !== null
            ? await ownerOfMemory(database, row.workspaceId)
            : undefined;
        if (owner) {
          momentsExpired.set(
            owner.market,
            (momentsExpired.get(owner.market) ?? 0) + ranOut
          );
        }
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { removed, momentsExpired };
}

/** Take entries out of one person's memory, on a say-so such as a withdrawn consent. */
export async function removeMemoryEntries<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly workspaceId: string;
    readonly drop: (entry: MemoryEntry) => boolean;
  }
) {
  const rows = await database
    .select({
      key: memoryDocuments.key,
      content: memoryDocuments.content,
      version: memoryDocuments.version,
    })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.workspaceId, input.workspaceId));
  let removed = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One document at a time, each its own write. */
  for (const row of rows) {
    const next = documentWithout(row.content, input.drop);
    if (next.removed > 0) {
      const written = await database
        .update(memoryDocuments)
        .set({
          content: next.document,
          version: sql`${memoryDocuments.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(memoryDocuments.key, row.key),
            eq(memoryDocuments.version, row.version)
          )
        )
        .returning({ key: memoryDocuments.key });
      if (written.length > 0) {
        // A withdrawn consent takes the entries' search copies too (R3BY2).
        await sweepMemoryVectors(database, {
          key: row.key,
          content: next.document,
        });
        removed += next.removed;
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return removed;
}

/**
 * Whoever has been silent past their market's limit loses what is kept about them, but not the
 * account itself, which holds only how to reach them and what they agreed to. Idle is measured
 * from the newest thing they said, which is in their messages or noted on their thread once
 * those have gone. **Limit:** research asks for a notice first, and nothing here sends one.
 */
export async function purgeIdleMemory<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly idleSince: Date;
    readonly heldUsers: readonly string[];
    readonly limit: number;
  }
) {
  const { market, idleSince, heldUsers, limit } = input;
  const since = idleSince.toISOString();
  // What they said on any thread, here or anywhere. A workspace is what goes, so idle is the
  // whole of it: an old thread beside a new one on the same number is not someone who left.
  const lastSaid = sql`coalesce(
    (SELECT max(m.created_at) FROM conversation_messages m
     WHERE m.conversation_id = ${conversations.id} AND m.direction = 'in'),
    ${conversations.lastInboundAt},
    ${conversations.createdAt}
  )`;
  const idle = await database
    .select({ workspaceId: workspaceMemberships.workspaceId })
    .from(workspaceMemberships)
    .innerJoin(
      conversations,
      sql`${workspaceMemberships.userId} = ${betterAuthPrefix} || ${conversations.userId}`
    )
    .where(outsideHeld(conversations.userId, heldUsers))
    .groupBy(workspaceMemberships.workspaceId)
    .having(
      sql`max(${lastSaid}) < ${since}::timestamptz AND bool_or(${conversations.market} = ${market})`
    )
    .limit(limit);
  const ids = [...new Set(idle.map((row) => row.workspaceId))];
  if (ids.length === 0) return 0;
  const [documents, profiles, work] = await Promise.all([
    database
      .delete(memoryDocuments)
      .where(inArray(memoryDocuments.workspaceId, ids))
      .returning({ id: memoryDocuments.key }),
    database
      .delete(userProfiles)
      .where(inArray(userProfiles.workspaceId, ids))
      .returning({ id: userProfiles.workspaceId }),
    database
      .delete(workstreams)
      .where(inArray(workstreams.workspaceId, ids))
      .returning({ id: workstreams.id }),
  ]);
  return documents.length + profiles.length + work.length;
}

/**
 * A memory document with no owner on it, from before they were written down, and past any
 * limit. A digest is all that says whose it is, so age is all that can end it.
 */
export async function purgeUnownedMemory<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, before: Date) {
  const rows = await database
    .delete(memoryDocuments)
    .where(
      and(
        isNull(memoryDocuments.workspaceId),
        lt(memoryDocuments.updatedAt, before)
      )
    )
    .returning({ key: memoryDocuments.key });
  return rows.length;
}

/** The newest turn left at a thread, for saying its session has been retired on schedule. */
export async function markSessionRetired<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, conversationId: string) {
  await database.execute(sql`
    UPDATE conversation_turns SET tags = tags || '{"session_retired":"1"}'::jsonb
    WHERE turn_key = (SELECT turn_key FROM conversation_turns
                      WHERE conversation_id = ${conversationId}
                      ORDER BY created_at DESC LIMIT 1)
  `);
}

/** The markets anyone is actually in. Most of the 249 never hold a row. */
export async function marketsWithConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const rows = await database
    .selectDistinct({ market: conversations.market })
    .from(conversations);
  return rows.map((row) => row.market);
}

/** Attempts past their time, for the retention job. They hold no token, only hashes. */
export async function purgeEndedConnectAttempts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(connectorAttempts)
    .where(lte(connectorAttempts.expiresAt, now))
    .returning({ id: connectorAttempts.linkHash });
  return rows.length;
}
