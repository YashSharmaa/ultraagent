/**
 * What the operator console reads that nothing else needs. Reads only, each with a limit, and
 * none of it touches a table that holds what anyone wrote: the ledger's columns and the
 * decision rows are codes and keyed hashes, and a detail row stays sealed. It takes its
 * database handle, as the other operator services do.
 */
import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNull,
  like,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { Column } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { AuditEventType } from "@core/audit/events";
import { auditCheckpoints, auditEvents, telemetrySpans } from "../schema/audit";
import { betaInvites } from "../schema/beta";
import { connectorAccounts } from "../schema/connectors";
import { complianceIncidents } from "../schema/compliance";
import { controlPlaneDecisions } from "../schema/control-plane";
import { rightsRequests } from "../schema/rights";
import { anchorStanding } from "./audit/checkpoint";
import type { AuditDatabase } from "./audit/ledger";
import { newestVerify } from "./audit/verify";

/** The newest this many. A console is for looking, and an export is for keeping. */
export const consoleRowLimit = 200;

/** Every column but what only says the row was deduplicated. */
const auditColumns = {
  id: auditEvents.id,
  chainId: auditEvents.chainId,
  seq: auditEvents.seq,
  at: auditEvents.at,
  type: auditEvents.type,
  tier: auditEvents.tier,
  actorKind: auditEvents.actorKind,
  actorRef: auditEvents.actorRef,
  subjectRef: auditEvents.subjectRef,
  targetKind: auditEvents.targetKind,
  targetRef: auditEvents.targetRef,
  market: auditEvents.market,
  subnational: auditEvents.subnational,
  channel: auditEvents.channel,
  adapter: auditEvents.adapter,
  rule: auditEvents.rule,
  decision: auditEvents.decision,
  effectClass: auditEvents.effectClass,
  approvalId: auditEvents.approvalId,
  traceId: auditEvents.traceId,
  policyVersion: auditEvents.policyVersion,
  reasonCode: auditEvents.reasonCode,
  itemCount: auditEvents.itemCount,
  rowHash: auditEvents.rowHash,
};

/**
 * A row with a trace whose spans say a tester's or the public's, left out of a list that starts
 * from no trace id, as `listRecentTraces` leaves those traces out (DOP2, cold audit 135). Spans go
 * after 35 days, so this holds for as long as they do; a population stamp on the ledger row is the
 * later round's.
 */
function notTesterOrPublic(traceId: Column) {
  return sql`NOT EXISTS (SELECT 1 FROM ${telemetrySpans} AS listed_span WHERE listed_span.trace_id = ${traceId} AND listed_span.attributes ->> 'population' IN ('tester', 'public'))`;
}

export async function searchAuditEvents<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  filter: {
    readonly type?: AuditEventType | undefined;
    readonly market?: string | undefined;
    readonly actorKind?:
      | (typeof auditEvents.actorKind.enumValues)[number]
      | undefined;
    readonly traceId?: string | undefined;
    readonly reasonCode?: string | undefined;
    readonly since?: Date | undefined;
    readonly until?: Date | undefined;
  }
) {
  // A list with no trace to start from shows no subject's hash and no tester's or the public's
  // row: one person's trace is opened by its id, as the trace list says (DOP2, cold audit 135).
  const listing = filter.traceId === undefined;
  const rows = await database
    .select(auditColumns)
    .from(auditEvents)
    .where(
      and(
        listing ? notTesterOrPublic(auditEvents.traceId) : undefined,
        filter.type ? eq(auditEvents.type, filter.type) : undefined,
        filter.market ? eq(auditEvents.market, filter.market) : undefined,
        filter.actorKind
          ? eq(auditEvents.actorKind, filter.actorKind)
          : undefined,
        filter.traceId ? eq(auditEvents.traceId, filter.traceId) : undefined,
        filter.reasonCode
          ? eq(auditEvents.reasonCode, filter.reasonCode)
          : undefined,
        filter.since ? gte(auditEvents.at, filter.since) : undefined,
        filter.until ? lt(auditEvents.at, filter.until) : undefined
      )
    )
    .orderBy(desc(auditEvents.at), desc(auditEvents.seq))
    .limit(consoleRowLimit);
  return listing ? rows.map((row) => ({ ...row, subjectRef: null })) : rows;
}

export async function listRecentDecisions<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  filter: {
    readonly market?: string | undefined;
    readonly outcome?:
      | (typeof controlPlaneDecisions.outcome.enumValues)[number]
      | undefined;
    readonly adapter?: string | undefined;
    readonly since?: Date | undefined;
  }
) {
  return database
    .select()
    .from(controlPlaneDecisions)
    .where(
      and(
        // Always a list: a tester's or the public's decision is never listed (cold audit 135).
        notTesterOrPublic(controlPlaneDecisions.traceId),
        filter.market
          ? eq(controlPlaneDecisions.market, filter.market)
          : undefined,
        filter.outcome
          ? eq(controlPlaneDecisions.outcome, filter.outcome)
          : undefined,
        filter.adapter
          ? eq(controlPlaneDecisions.adapter, filter.adapter)
          : undefined,
        filter.since
          ? gte(controlPlaneDecisions.createdAt, filter.since)
          : undefined
      )
    )
    .orderBy(desc(controlPlaneDecisions.createdAt))
    .limit(consoleRowLimit);
}

/**
 * The newest traces, for someone who has no id to start from. Ids and counts, and no more. A
 * tester's or the public's trace is never listed (F29, decision DOP2): each one is one person's
 * turn, and a list of them says when the few people of a small market were here. Theirs are
 * opened by id, as a person's own report or `pnpm ctl trace` gives one, on that person's chain.
 */
export async function listRecentTraces<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const startedAt = sql<Date>`min(${telemetrySpans.startedAt})`.mapWith(
    telemetrySpans.startedAt
  );
  return database
    .select({
      traceId: telemetrySpans.traceId,
      startedAt,
      spans: sql<number>`count(*)::int`,
    })
    .from(telemetrySpans)
    .groupBy(telemetrySpans.traceId)
    .having(
      sql`count(*) FILTER (WHERE ${telemetrySpans.attributes} ->> 'population' IN ('tester', 'public')) = 0`
    )
    .orderBy(desc(startedAt))
    .limit(50);
}

/**
 * Google's places and the founders' invite links, for the sign-up page's console (WD6, WD8, WD17).
 *
 * - `googleAccountsNow`: the Google accounts connected now, one for each account by its keyed hash
 *   (`accountKey`, of Google's own lasting id), however many people or names hold it, so a person's
 *   second account counts. A row from before that key was kept counts once for its person, and only
 *   where they hold no keyed Google row it could be. Google counts every account that ever said yes
 *   while the app is unverified, so it has used at least this many of its 100 places.
 * - `googleConnections`: every Google connection finished on this server, from the ledger's
 *   `connector.connected` rows (kept 24 months), which outlive a disconnect and an erasure; a
 *   reconnect counts again. `connectionsUnnamed` are the rows from before the ledger named the
 *   service in the clear, any service.
 * - The places friends were given through invite links, spent and not yet, none taken back.
 */
export async function googlePlacesOverview<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const [accounts, ledger, friends] = await Promise.all([
    database
      .select({
        keyed: sql<string>`count(distinct ${connectorAccounts.accountKey})`,
        // The outer row is named in full: drizzle writes a column of the one table in the query
        // bare, which inside the subquery would be the subquery's own.
        unkeyed: sql<string>`count(distinct ${connectorAccounts.userId}) filter (where ${connectorAccounts.accountKey} is null and not exists (select 1 from connector_accounts as keyed where keyed.user_id = connector_accounts.user_id and keyed.account_key is not null and (keyed.provider = 'google' or keyed.provider like 'google#%')))`,
      })
      .from(connectorAccounts)
      .where(
        or(
          eq(connectorAccounts.provider, "google"),
          like(connectorAccounts.provider, "google#%")
        )
      ),
    database
      .select({
        google: sql<string>`count(*) filter (where ${auditEvents.adapter} = 'google')`,
        unnamed: sql<string>`count(*) filter (where ${auditEvents.adapter} is null)`,
      })
      .from(auditEvents)
      .where(eq(auditEvents.type, "connector.connected")),
    database
      .select({
        spent: sql<string>`count(*) filter (where ${betaInvites.acceptedAt} is not null)`,
        open: sql<string>`count(*) filter (where ${betaInvites.acceptedAt} is null and ${betaInvites.expiresAt} > ${now})`,
      })
      .from(betaInvites)
      .where(
        and(
          like(betaInvites.issuedBy, "friends:%"),
          isNull(betaInvites.revokedAt)
        )
      ),
  ]);
  return {
    googleAccountsNow:
      Number(accounts[0]?.keyed ?? 0) + Number(accounts[0]?.unkeyed ?? 0),
    googleConnections: Number(ledger[0]?.google ?? 0),
    connectionsUnnamed: Number(ledger[0]?.unnamed ?? 0),
    friendsIn: Number(friends[0]?.spent ?? 0),
    friendsWaiting: Number(friends[0]?.open ?? 0),
  };
}

/**
 * Rights requests, with what is still open ahead of what is closed, soonest due first. What
 * could reach a person is not selected: no hash, no user and no conversation.
 */
export async function listRightsRequests<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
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
    })
    .from(rightsRequests)
    .orderBy(
      sql`${rightsRequests.closedAt} IS NOT NULL`,
      asc(rightsRequests.dueAt),
      desc(rightsRequests.openedAt)
    )
    .limit(consoleRowLimit);
}

/** What the first page of the console says, none of which is worth a query of its own. */
export async function consoleOverview<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: Date) {
  const count = sql<string>`count(*)`;
  const [incidents, rights, decisions, verify, checkpoint, anchors] =
    await Promise.all([
      database
        .select({ open: count })
        .from(complianceIncidents)
        .where(sql`${complianceIncidents.closedAt} IS NULL`),
      database
        .select({ open: count })
        .from(rightsRequests)
        .where(sql`${rightsRequests.closedAt} IS NULL`),
      database
        .select({ recent: count })
        .from(controlPlaneDecisions)
        .where(gte(controlPlaneDecisions.createdAt, since)),
      newestVerify(database),
      database
        .select({ at: auditCheckpoints.at, seq: auditCheckpoints.seq })
        .from(auditCheckpoints)
        .orderBy(desc(auditCheckpoints.seq))
        .limit(1),
      anchorStanding(database),
    ]);
  return {
    openIncidents: Number(incidents[0]?.open ?? 0),
    openRights: Number(rights[0]?.open ?? 0),
    recentDecisions: Number(decisions[0]?.recent ?? 0),
    // Every error the newest verify named, never the first alone (decision OPH3).
    lastVerify: verify
      ? {
          ...verify,
          type: verify.failed
            ? ("audit.verify_failed" as const)
            : ("audit.verify_ran" as const),
        }
      : undefined,
    lastCheckpoint: checkpoint[0],
    // Which checkpoints nothing outside this host holds a copy of, and since when (OPH4).
    anchors,
  };
}
