/**
 * Every copy of what came from one connected account, deleted when it is disconnected (MC-06, W-45,
 * decision RR12): what was filed from it, the cards, watches, runs and chases built on it, a trip
 * offered from its mail and never taken up, the background work that held one of its tools with
 * what that work read and found, and a routine's runs that read it with what each kept (F49). The grant's own rows (its keys, its consent dates, our copies of
 * drafts and its style note) go with `connector_accounts` by their keys, which `connectors.ts`
 * deletes; a code project goes through `agent/lib/compute/snapshot.ts`; sessions end through the
 * sweep, from the deletion's own row here. Counts by store, never a word. It takes its handle, as
 * the other rights services do, so a test runs it on a real SQL engine.
 */
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { AnyColumn, SQL } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { openTaskStatuses } from "@core/orchestration/task";
import type { DisconnectStore } from "@core/rights/disconnect";
import { filedItems } from "../schema/agent-mail";
import { appDeletions } from "../schema/app";
import { linkConfirmations } from "../schema/confirmations";
import { dealFlowRuns, portfolioChases } from "../schema/investors";
import { conversations } from "../schema/messaging";
import { monitors } from "../schema/monitors";
import { scheduledAgentJobs, scheduledAgentRuns } from "../schema/schedules";
import { backgroundTasks, taskEvidence } from "../schema/tasks";
import { stoodClaimsKind } from "./tasks";
import { dropLinesOfWatchesWhere } from "./monitors";
import { trips } from "../schema/trips";
import { followedOrders } from "../schema/after-sale";
import { fileDestinations } from "../schema/destinations";
import { teamItems, teams } from "../schema/teams";
import { workCards, workDrafts, workStyleNotes } from "../schema/work";
import type { AuditDatabase } from "./audit/ledger";

/** What a disconnect deletes in this transaction, by store. */
export type CopyCounts = Readonly<Partial<Record<DisconnectStore, number>>> & {
  /** The worker sessions of finished work that read it, whose framework rows go next. */
  readonly workerSessions: readonly string[];
};

/** Their filed mail from the inbox look, by the key it is filed under (`agent/lib/monitors/inbox.ts`). */
const inboxFiledPrefix = "gmail:";

/** A key at this provider: the provider alone, or one of its further accounts (`<provider>#<name>`). */
function atProvider(column: AnyColumn, provider: string) {
  return or(eq(column, provider), like(column, `${provider}#%`));
}

/**
 * Our copies of drafts and the style note held under their grant at this provider, which go with
 * the grant's own row. Read before and after it goes, so the receipt says what the cascade took.
 */
export async function grantCopiesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly provider: string }
) {
  const [drafts] = await database
    .select({ n: sql<number>`count(*)::int` })
    .from(workDrafts)
    .where(
      and(
        eq(workDrafts.userId, input.userId),
        atProvider(workDrafts.provider, input.provider)
      )
    );
  const [notes] = await database
    .select({ n: sql<number>`count(*)::int` })
    .from(workStyleNotes)
    .where(
      and(
        eq(workStyleNotes.userId, input.userId),
        atProvider(workStyleNotes.provider, input.provider),
        isNotNull(workStyleNotes.note)
      )
    );
  return { drafts: drafts?.n ?? 0, styleNotes: notes?.n ?? 0 };
}

/**
 * Everything that came from this provider for this person, in one transaction. `toolPattern` is
 * the provider's own tool names as a pattern (`providerTools` in `connect.ts`), so a job that held
 * one of them is found by what it was given. Under a legal hold nobody calls this: the copies stay.
 *
 * `madeBy` bounds it to rows made at or before that time, by each table's own creation time: a
 * hold's release passes the request's time, so it takes what the deletion would have taken on the
 * day it was asked, and never what a connection made since (S2). Every table here has a creation
 * time but `file_destinations`, whose setting is put back only where it was last changed by then;
 * one changed since is the connection's now, and stays. Left out, everything of theirs goes, as a
 * deletion run when it is asked takes it.
 */
export async function deleteConnectorCopies<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    /** The provider alone, such as `google`: what a copy's own row names. */
    readonly provider: string;
    readonly toolPattern: string;
    /**
     * The account stays connected ("delete what I kept from it", CX30, finding 30): the grant and
     * a held grant stay, and so do the store's own files a team lists and where files go there.
     * Our copies of its drafts, which otherwise go with the grant's row, go here instead.
     */
    readonly keepGrant?: boolean | undefined;
    /** Only rows made at or before this time (a hold's release: the request's, S2). */
    readonly madeBy?: Date | undefined;
  }
): Promise<CopyCounts> {
  const { userId, provider, madeBy } = input;
  const keepGrant = input.keepGrant === true;
  const owner = `better-auth:${userId}`;
  /** Made at or before the bound, by this column; no bound, every row. */
  const by = (column: AnyColumn): SQL | undefined =>
    madeBy === undefined ? undefined : lte(column, madeBy);
  return database.transaction(async (transaction) => {
    const held = keepGrant
      ? []
      : await transaction
          .delete(linkConfirmations)
          .where(
            and(
              eq(linkConfirmations.userId, userId),
              eq(linkConfirmations.kind, "connector"),
              eq(linkConfirmations.provider, provider),
              by(linkConfirmations.createdAt)
            )
          )
          .returning({ id: linkConfirmations.id });
    const drafts = keepGrant
      ? await transaction
          .delete(workDrafts)
          .where(
            and(
              eq(workDrafts.userId, userId),
              atProvider(workDrafts.provider, provider),
              by(workDrafts.createdAt)
            )
          )
          .returning({ id: workDrafts.id })
      : [];
    const cards = await transaction
      .delete(workCards)
      .where(
        and(
          eq(workCards.userId, userId),
          eq(workCards.provider, provider),
          by(workCards.createdAt)
        )
      )
      .returning({ id: workCards.id });
    // Only Gmail is looked through for these (WT8), and each is filed under a key of its own.
    const filed =
      provider === "google"
        ? await transaction
            .delete(filedItems)
            .where(
              and(
                eq(filedItems.userId, userId),
                like(filedItems.sourceId, `${inboxFiledPrefix}%`),
                by(filedItems.createdAt)
              )
            )
            .returning({ id: filedItems.id })
        : [];
    const filedIds = filed.map((row) => row.id);
    const readsIt = [
      // A watch on a reply in their mailbox: Gmail's unless it names Outlook (WA13).
      sql`(${monitors.kind} = 'reply' AND coalesce(${monitors.target}->>'mailbox', 'google') = ${provider})`,
      // A watch on a calendar event is on their Google calendar.
      ...(provider === "google" ? [sql`${monitors.kind} = 'calendar'`] : []),
      // A filed item's follow-up, for what was just deleted.
      ...(filedIds.length > 0
        ? [
            and(
              eq(monitors.kind, "filed"),
              inArray(sql<string>`${monitors.target}->>'itemId'`, filedIds)
            ),
          ]
        : []),
    ];
    const theirWatches = and(
      eq(monitors.createdByUserId, owner),
      or(...readsIt),
      by(monitors.createdAt)
    );
    // Their lines not yet gone go first, as a stop drops them (core-build, AE140, I5).
    await dropLinesOfWatchesWhere(transaction, theirWatches);
    const watches = await transaction
      .delete(monitors)
      .where(theirWatches)
      .returning({ id: monitors.id });
    const runs = await transaction
      .delete(dealFlowRuns)
      .where(
        and(
          eq(dealFlowRuns.userId, userId),
          eq(dealFlowRuns.provider, provider),
          by(dealFlowRuns.createdAt)
        )
      )
      .returning({ id: dealFlowRuns.id });
    const chases = await transaction
      .delete(portfolioChases)
      .where(
        and(
          eq(portfolioChases.userId, userId),
          eq(portfolioChases.provider, provider),
          by(portfolioChases.createdAt)
        )
      )
      .returning({ id: portfolioChases.id });
    // A trip offered from their mail that they never took up; one they took up is theirs (TR2).
    const offered =
      provider === "google"
        ? await transaction
            .delete(trips)
            .where(
              and(
                eq(trips.userId, userId),
                eq(trips.source, "mail"),
                eq(trips.status, "offered"),
                by(trips.createdAt)
              )
            )
            .returning({ id: trips.id })
        : [];
    // Field round 2. A store that is also a mailbox or a drive: the orders followed from its mail
    // (C3, PU-8; any whose mailbox was not recorded too, failing toward deleting), what they added
    // to a team from it (B9, TMK9), and where their files went in it (B5, DFO1), which falls back
    // to the default so nothing is sent to a store that no longer lets us in.
    const mailbox =
      provider === "google" || provider === "microsoft" ? provider : undefined;
    // Its own files a team lists, and where files go there, belong to a store still connected.
    const store = keepGrant ? undefined : mailbox;
    const followed = mailbox
      ? await transaction
          .delete(followedOrders)
          .where(
            and(
              eq(followedOrders.userId, userId),
              or(
                eq(followedOrders.mailProvider, mailbox),
                isNull(followedOrders.mailProvider)
              ),
              by(followedOrders.createdAt)
            )
          )
          .returning({ id: followedOrders.id })
      : [];
    const teamFiles = store
      ? await transaction
          .delete(teamItems)
          .where(
            and(
              eq(teamItems.userId, userId),
              eq(teamItems.store, store),
              by(teamItems.createdAt)
            )
          )
          .returning({ id: teamItems.id })
      : [];
    if (store) {
      await transaction
        .update(fileDestinations)
        .set({ store: "auto", folderId: null, updatedAt: new Date() })
        .where(
          and(
            eq(fileDestinations.userId, userId),
            eq(
              fileDestinations.store,
              store === "google" ? "google-drive" : "microsoft"
            ),
            // No creation time: last changed by the bound, so the setting was the old account's.
            by(fileDestinations.updatedAt)
          )
        );
    }
    // Work that held one of its tools: what it read goes, and finished work goes whole.
    const { work, finished } = await deleteWorkIn(transaction, {
      userId,
      toolPattern: input.toolPattern,
      madeBy,
    });
    // A routine's runs that read it (F49): what each kept goes now, not when its schedule would
    // end it. A run still going loses only what it read so far, and ends on its own; its routine
    // keeps nothing of it for the next run either. `*` is a read that could not say its tool.
    const readIt = sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${scheduledAgentRuns.readTools}) AS read(tool) WHERE read.tool ~ ${input.toolPattern} OR read.tool = '*')`;
    const theirRoutines = transaction
      .select({ id: scheduledAgentJobs.id })
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.createdByUserId, owner));
    const routineRuns = await transaction
      .select({
        id: scheduledAgentRuns.id,
        jobId: scheduledAgentRuns.jobId,
        status: scheduledAgentRuns.status,
        sessionId: scheduledAgentRuns.workerSessionId,
      })
      .from(scheduledAgentRuns)
      .where(
        and(
          inArray(scheduledAgentRuns.jobId, theirRoutines),
          readIt,
          by(scheduledAgentRuns.createdAt)
        )
      );
    const runOver: ReadonlySet<string> = new Set(["completed", "dead_letter"]);
    const overRuns = routineRuns.filter((run) => runOver.has(run.status));
    const goingRuns = routineRuns.filter((run) => !runOver.has(run.status));
    if (overRuns.length > 0) {
      await transaction.delete(scheduledAgentRuns).where(
        inArray(
          scheduledAgentRuns.id,
          overRuns.map((run) => run.id)
        )
      );
    }
    if (goingRuns.length > 0) {
      await transaction
        .update(scheduledAgentRuns)
        .set({ outcome: null, readableAddresses: [], updatedAt: new Date() })
        .where(
          inArray(
            scheduledAgentRuns.id,
            goingRuns.map((run) => run.id)
          )
        );
    }
    // Under `madeBy`, a routine that read it by then loses its kept state whole: what it kept then
    // cannot be told from what it kept since. One whose only reads came after keeps its state.
    const routinesThatRead = [...new Set(routineRuns.map((run) => run.jobId))];
    if (routinesThatRead.length > 0) {
      await transaction
        .update(scheduledAgentJobs)
        .set({ state: null, stateTainted: false })
        .where(inArray(scheduledAgentJobs.id, routinesThatRead));
    }
    return {
      grant: held.length,
      // Our copies of its drafts, taken here only while the grant stays (none otherwise).
      drafts: drafts.length,
      inbox_cards: cards.length,
      filed_mail: filed.length,
      watches: watches.length,
      deal_flow: runs.length,
      portfolio_chases: chases.length,
      offered_trips: offered.length,
      followed_orders: followed.length,
      team_items: teamFiles.length,
      work: work.length,
      routine_runs: routineRuns.length,
      // A finished run's worker session read it too, as a finished job's did.
      workerSessions: [
        ...finished.flatMap((task) => (task.sessionId ? [task.sessionId] : [])),
        ...overRuns.flatMap((run) => (run.sessionId ? [run.sessionId] : [])),
      ],
    };
  });
}

/**
 * Their call digests and tracker rows that live in one connected store, with the team's market:
 * what a disconnect trashes there while its grant still opens it (finding 130). Refs and kinds,
 * never a word.
 */
export async function callItemsInStore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly store: string }
) {
  const rows = await database
    .select({
      teamId: teamItems.teamId,
      kind: teamItems.kind,
      ref: teamItems.ref,
      market: teams.market,
    })
    .from(teamItems)
    .innerJoin(teams, eq(teams.id, teamItems.teamId))
    .where(
      and(
        eq(teamItems.userId, input.userId),
        eq(teamItems.store, input.store),
        inArray(teamItems.kind, ["call-digest", "tracker-row"])
      )
    );
  return rows.flatMap((row) =>
    row.kind === "call-digest" || row.kind === "tracker-row"
      ? [{ ...row, kind: row.kind }]
      : []
  );
}

/** One transaction of a disconnect, as `deleteConnectorCopies` holds it. */
type DisconnectTransaction<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = Parameters<Parameters<AuditDatabase<TQuery, TSchema>["transaction"]>[0]>[0];

/**
 * Work that held one of an account's tools, in a disconnect's transaction: what it read goes, and
 * finished work goes whole, with what it found. Open work was stopped a moment ago and ends on its
 * own; its reads go here, and so do the words drawn from them: what stood on a first pass (R8),
 * the hand-back on the row (decision SX13) and what `records` counted (OWN2). Ending with no
 * hand-back, it says nothing it found.
 */
async function deleteWorkIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: DisconnectTransaction<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly toolPattern: string;
    readonly madeBy?: Date | undefined;
  }
) {
  const by = (column: AnyColumn): SQL | undefined =>
    input.madeBy === undefined ? undefined : lte(column, input.madeBy);
  const heldItsTools = sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${backgroundTasks.grantedTools}) AS granted(tool) WHERE granted.tool ~ ${input.toolPattern})`;
  const work = await transaction
    .select({
      id: backgroundTasks.id,
      status: backgroundTasks.status,
      sessionId: backgroundTasks.sessionId,
    })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.userId, input.userId),
        heldItsTools,
        by(backgroundTasks.createdAt)
      )
    );
  const open: ReadonlySet<string> = new Set(openTaskStatuses);
  const stillOpen = work.filter((task) => open.has(task.status));
  const finished = work.filter((task) => !open.has(task.status));
  if (stillOpen.length > 0) {
    await transaction.delete(taskEvidence).where(
      and(
        inArray(
          taskEvidence.taskId,
          stillOpen.map((task) => task.id)
        ),
        or(
          eq(taskEvidence.source, "connector_read"),
          // What `records` counted of their records goes as a read does (OWN2).
          eq(taskEvidence.source, "connector_records"),
          eq(taskEvidence.kind, stoodClaimsKind)
        ),
        by(taskEvidence.createdAt)
      )
    );
    await transaction
      .update(backgroundTasks)
      .set({ report: null })
      .where(
        inArray(
          backgroundTasks.id,
          stillOpen.map((task) => task.id)
        )
      );
  }
  if (finished.length > 0) {
    await transaction.delete(backgroundTasks).where(
      inArray(
        backgroundTasks.id,
        finished.map((task) => task.id)
      )
    );
  }
  return { work, finished };
}

/**
 * What work read and found through an app the connection service held, gone with it (OWN2, the
 * step's cold check): the same reach as our own grant's disconnect (`deleteConnectorCopies`), so
 * a connector part that finished while its plan waited on research goes whole, with its report,
 * its judged claims and what `records` counted, and an open job loses its reads, what stood and its
 * hand-back. The caller stops that open work first and reads any legal hold. The worker sessions
 * of finished work come back for the sweep. Counted by rows, never words.
 */
export async function deleteWorkThatHeld<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly toolPattern: string }
) {
  return database.transaction(async (transaction) => {
    const { work, finished } = await deleteWorkIn(transaction, input);
    return {
      work: work.length,
      workerSessions: finished.flatMap((task) =>
        task.sessionId ? [task.sessionId] : []
      ),
    };
  });
}

/** Their direct and group conversations, each of which may hold a session that read it. */
export async function conversationsOfUser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  return database
    .select({
      id: conversations.id,
      channel: conversations.channel,
      createdAt: conversations.createdAt,
    })
    .from(conversations)
    .where(eq(conversations.userId, userId));
}

/**
 * Disconnects whose sessions are still owed an end, oldest first. A deletion that has not finished
 * here yet is not owed: its copies go first, so a session started meanwhile cannot read them.
 */
export async function sessionsOwedAnEnd<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, limit: number) {
  return database
    .select({
      id: appDeletions.id,
      userId: appDeletions.userId,
      subjectHash: appDeletions.subjectHash,
      held: appDeletions.held,
      deletedHereAt: appDeletions.deletedHereAt,
      /** The sessions owed are the ones there when it was asked (S2). */
      requestedAt: appDeletions.requestedAt,
    })
    .from(appDeletions)
    .where(
      and(
        eq(appDeletions.scope, "disconnect"),
        isNotNull(appDeletions.deletedHereAt),
        isNull(appDeletions.sessionsEndedAt)
      )
    )
    .orderBy(appDeletions.deletedHereAt)
    .limit(limit);
}

export async function markSessionsEnded<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, at: Date) {
  await database
    .update(appDeletions)
    .set({ sessionsEndedAt: at })
    .where(eq(appDeletions.id, id));
}
