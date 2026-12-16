/**
 * What ends when. A chain's rows go from the front, in order and only once their time has
 * come, and the trigger refuses anything else. What they proved is pinned by the checkpoints
 * and by the floor left behind, so a chain still verifies with its front gone. A legal hold
 * stops all of this for the rows it covers.
 */
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { legalCounterMetrics, telemetryCutoff } from "@core/audit/retention";
import type { ClosedLists, MergeUpLookups } from "@core/telemetry/rollup";
import {
  auditChainHeads,
  auditCheckpoints,
  auditEventDetails,
  auditEvents,
  auditLegalHolds,
  auditSubjectKeys,
  auditSubjects,
  costLedger,
  costSpendWindows,
  crisisCountReviews,
  crisisReferralCounts,
  deliveredMessages,
  messageSources,
  telemetryPoints,
  telemetryRollups,
  telemetrySpans,
} from "../../schema/audit";
import { controlPlaneDecisions } from "../../schema/control-plane";
import {
  mergeUpDays,
  purgeRollups,
  recordPurgeHorizon,
  rollUpTelemetry,
} from "../rollups";
import { purgeServiceInstances } from "../resources";
import { appendAuditEvent } from "./ledger";
import type { AuditDatabase } from "./ledger";

const purgeBatch = 1000;

/**
 * What the rollups check against and merge by, from the composition root. Left out, codes are
 * held to the pattern alone and every merge fails closed, which is what a test or ctl gets.
 */
export interface RollupSettings {
  readonly lists?: ClosedLists | undefined;
  readonly lookups?: MergeUpLookups | undefined;
}

async function activeHolds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const rows = await database
    .select({ subjectId: auditLegalHolds.subjectId })
    .from(auditLegalHolds)
    .where(isNull(auditLegalHolds.releasedAt));
  return {
    everything: rows.some((row) => row.subjectId === null),
    subjects: new Set(
      rows.flatMap((row) => (row.subjectId === null ? [] : [row.subjectId]))
    ),
  };
}

function subjectOfChain(chainId: string) {
  const [subject] = chainId.split(":");
  return subject === "system" ? undefined : subject;
}

/** The front of one chain, as far as its time has come, and where the chain now starts. */
async function purgeChainFront<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, chainId: string, now: Date) {
  const [head] = await database
    .select()
    .from(auditChainHeads)
    .where(eq(auditChainHeads.chainId, chainId))
    .for("update");
  if (!head) return 0;
  const rows = await database
    .select({
      id: auditEvents.id,
      seq: auditEvents.seq,
      rowHash: auditEvents.rowHash,
      expiresAt: auditEvents.expiresAt,
    })
    .from(auditEvents)
    .where(eq(auditEvents.chainId, chainId))
    .orderBy(asc(auditEvents.seq))
    .limit(purgeBatch);
  // Only an unbroken run from the front. Anything younger behind it stays, so no gap opens.
  const firstLeft = rows.findIndex(
    (row) => row.expiresAt.getTime() > now.getTime()
  );
  const ending = firstLeft === -1 ? rows : rows.slice(0, firstLeft);
  const last = ending.at(-1);
  if (!last) return 0;
  await database.delete(auditEvents).where(
    inArray(
      auditEvents.id,
      ending.map((row) => row.id)
    )
  );
  await database
    .update(auditChainHeads)
    .set({ floorSeq: last.seq, floorHash: last.rowHash })
    .where(eq(auditChainHeads.chainId, chainId));
  return ending.length;
}

/** What this class is called on its `retention.purge_ran` rows. `pnpm ctl audit verify` adds them up. */
export const auditPurgeClass = "audit";

/** Chains that end in one transaction, and so one row saying how many rows went. */
const chainsPerBatch = 50;

/**
 * Whatever is due, in short transactions, each with the row that says how many went. The row and
 * the moved floors stand or fall together, so a floor nobody can account for is a floor nobody
 * here moved, and a crash cannot make honest work read as tampering.
 */
async function purgeAuditRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const holds = await activeHolds(database);
  if (holds.everything) return 0;
  const due = await database
    .selectDistinct({ chainId: auditEvents.chainId })
    .from(auditEvents)
    .where(lte(auditEvents.expiresAt, now));
  const chains = due
    .map(({ chainId }) => chainId)
    .filter((chainId) => {
      const subject = subjectOfChain(chainId);
      return subject === undefined || !holds.subjects.has(subject);
    })
    .toSorted();
  let purged = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One short transaction at a time, in a fixed order. */
  for (let start = 0; start < chains.length; start += chainsPerBatch) {
    const batch = chains.slice(start, start + chainsPerBatch);
    purged += await database.transaction(async (transaction) => {
      let taken = 0;
      for (const chainId of batch) {
        taken += await purgeChainFront(transaction, chainId, now);
      }
      if (taken > 0) {
        // Nothing on it needs a key: no subject, no actor's name, no target.
        await appendAuditEvent(
          transaction,
          {
            type: "retention.purge_ran",
            actor: { kind: "system" },
            reasonCode: auditPurgeClass,
            itemCount: taken,
          },
          { keyring: undefined, now: () => now.getTime() }
        );
      }
      return taken;
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return purged;
}

/**
 * Whoever's time has come: their link to their rows goes, and with it their keys and details.
 * The rows stay as an integrity record until their tier ends, linked to nobody. This is not
 * anonymous, so nothing here or downstream may call it that.
 */
export async function destroyDueSubjectKeys<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const holds = await activeHolds(database);
  if (holds.everything) return 0;
  const due = await database
    .select({ subjectId: auditSubjectKeys.subjectId })
    .from(auditSubjectKeys)
    .where(
      and(
        isNotNull(auditSubjectKeys.destroyAt),
        lte(auditSubjectKeys.destroyAt, now)
      )
    );
  const going = due
    .map((row) => row.subjectId)
    .filter((subjectId) => !holds.subjects.has(subjectId));
  if (going.length === 0) return 0;
  await database.transaction(async (transaction) => {
    await transaction
      .delete(auditEventDetails)
      .where(inArray(auditEventDetails.subjectRef, going));
    await transaction
      .delete(auditSubjectKeys)
      .where(inArray(auditSubjectKeys.subjectId, going));
    await transaction
      .delete(auditSubjects)
      .where(inArray(auditSubjects.subjectId, going));
    // In the same breath, because verification counts links gone against this. The rows it tied
    // to someone now say nobody's name, and nothing on this one needs a key.
    await appendAuditEvent(
      transaction,
      {
        type: "erasure.completed",
        actor: { kind: "system" },
        reasonCode: "key_destroyed",
        itemCount: going.length,
      },
      { keyring: undefined, now: () => now.getTime() }
    );
  });
  return going.length;
}

async function deletedCount(rows: Promise<readonly unknown[]>) {
  return (await rows).length;
}

/**
 * Every rollup brought up to date with what has arrived: minutes, hours and days (OV3). Run
 * again, it comes out the same, and a job that missed runs, or runs once a night, loses
 * nothing. It is the minute job's own catch-up, so the retention job never purges a raw row
 * that no rollup has seen.
 */
export async function rollUpMetrics<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  now: Date,
  settings: RollupSettings = {}
) {
  return rollUpTelemetry(database, {
    now: now.getTime(),
    lists: settings.lists,
    lookups: settings.lookups,
  });
}

export interface PurgeReport {
  readonly purged: Readonly<Record<string, number>>;
  /** What is still here past its time once the purge is done. It should be nothing. */
  readonly overdue: Readonly<Record<string, number>>;
  /** A legal hold on everything stopped this run, so nothing else may purge either. */
  readonly stopped?: boolean | undefined;
}

async function countOf(rows: Promise<readonly { readonly n: string }[]>) {
  return Number((await rows)[0]?.n ?? 0);
}

async function overdueRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, nowMs: number) {
  const before = (retentionClass: Parameters<typeof telemetryCutoff>[0]) =>
    new Date(telemetryCutoff(retentionClass, nowMs));
  const n = sql<string>`count(*)`;
  const [spans, points, cost] = await Promise.all([
    countOf(
      database
        .select({ n })
        .from(telemetrySpans)
        .where(lt(telemetrySpans.startedAt, before("spans")))
    ),
    countOf(
      database
        .select({ n })
        .from(telemetryPoints)
        .where(lt(telemetryPoints.at, before("metricPoints")))
    ),
    countOf(
      database
        .select({ n })
        .from(costLedger)
        .where(lt(costLedger.at, before("costLedger")))
    ),
  ]);
  const audit = await countOf(
    database
      .select({ n })
      .from(auditEvents)
      .where(lte(auditEvents.expiresAt, new Date(nowMs)))
  );
  return { spans, metric_points: points, cost_ledger: cost, audit };
}

/** The one purge, in one place, reporting what it did in closed names and counts. */
const nothingPurged = {
  audit: 0,
  audit_details: 0,
  subject_keys: 0,
  spans: 0,
  delivered_messages: 0,
  message_sources: 0,
  metric_points: 0,
  metric_rollups: 0,
  legal_counters: 0,
  cost_ledger: 0,
  decisions: 0,
  checkpoints: 0,
};

/** What a hold on a named person also covers: their spend, and the traces of their turns. */
async function heldRecords<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  holds: Awaited<ReturnType<typeof activeHolds>>
) {
  const subjectIds = [...holds.subjects];
  if (subjectIds.length === 0) return { subjectHashes: [], traces: [] };
  const [subjects, audited] = await Promise.all([
    database
      .select({ hash: auditSubjects.subjectHash })
      .from(auditSubjects)
      .where(inArray(auditSubjects.subjectId, subjectIds)),
    database
      .selectDistinct({ traceId: auditEvents.traceId })
      .from(auditEvents)
      .where(inArray(auditEvents.subjectRef, subjectIds)),
  ]);
  const subjectHashes = subjects.map((row) => row.hash);
  const costed =
    subjectHashes.length === 0
      ? []
      : await database
          .selectDistinct({ traceId: costLedger.traceId })
          .from(costLedger)
          .where(inArray(costLedger.subjectRef, subjectHashes));
  const traces = [...audited, ...costed].flatMap((row) =>
    row.traceId ? [row.traceId] : []
  );
  return { subjectHashes, traces };
}

/** A row with nothing to tie it to anyone is outside any named person's hold. */
function outsideHold(column: AnyPgColumn, held: readonly string[]) {
  return held.length === 0
    ? undefined
    : or(isNull(column), notInArray(column, [...held]));
}

/**
 * A market a law gives longer traces. Its spans name their market, so a whole trace with any of
 * those in it stays until that market's own date. See research 5.1 on Brazil's access logs.
 */
export interface LongerTraces {
  readonly market: string;
  readonly before: Date;
}

/** The traces to leave alone, because a span on them is in a market with a floor. */
async function tracesUnderFloor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, longer: readonly LongerTraces[]) {
  const groups = await Promise.all(
    longer.map(({ market, before }) =>
      database
        .selectDistinct({ traceId: telemetrySpans.traceId })
        .from(telemetrySpans)
        .where(
          and(
            sql`${telemetrySpans.attributes}->>'market' = ${market}`,
            gte(telemetrySpans.startedAt, before)
          )
        )
    )
  );
  return groups.flat().map((row) => row.traceId);
}

export async function purgeExpiredRecords<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  nowMs: number,
  longerTraces: readonly LongerTraces[] = [],
  settings: RollupSettings = {}
): Promise<PurgeReport> {
  const now = new Date(nowMs);
  const before = (retentionClass: Parameters<typeof telemetryCutoff>[0]) =>
    new Date(telemetryCutoff(retentionClass, nowMs));
  await rollUpMetrics(database, now, settings);

  const holds = await activeHolds(database);
  const held = await heldRecords(database, holds);
  const overdue = async () => overdueRows(database, nowMs);
  // A hold on everything stops everything. Rolling up keeps its numbers and ends nothing.
  if (holds.everything) {
    return { purged: nothingPurged, overdue: await overdue(), stopped: true };
  }

  // Day rows that crossed 35 days are merged upward before the hours under them can go (OV20).
  await mergeUpDays(database, { now: nowMs, lookups: settings.lookups });
  const underFloor = await tracesUnderFloor(database, longerTraces);
  const audit = await purgeAuditRows(database, now);
  const details = await deletedCount(
    database
      .delete(auditEventDetails)
      .where(lte(auditEventDetails.expiresAt, now))
      .returning({ id: auditEventDetails.eventId })
  );
  const subjectKeys = await destroyDueSubjectKeys(database, now);
  const spans = await deletedCount(
    database
      .delete(telemetrySpans)
      .where(
        and(
          lt(telemetrySpans.startedAt, before("spans")),
          outsideHold(telemetrySpans.traceId, held.traces),
          outsideHold(telemetrySpans.traceId, underFloor)
        )
      )
      .returning({ id: telemetrySpans.spanId })
  );
  const delivered = await deletedCount(
    database
      .delete(deliveredMessages)
      .where(
        and(
          lt(deliveredMessages.at, before("deliveredMessages")),
          outsideHold(deliveredMessages.traceId, held.traces),
          outsideHold(deliveredMessages.traceId, underFloor)
        )
      )
      .returning({ id: deliveredMessages.id })
  );
  const sources = await deletedCount(
    database
      .delete(messageSources)
      .where(
        and(
          lt(messageSources.fetchedAt, before("messageSources")),
          outsideHold(messageSources.traceId, held.traces),
          outsideHold(messageSources.traceId, underFloor)
        )
      )
      .returning({ id: messageSources.id })
  );
  const points = await deletedCount(
    database
      .delete(telemetryPoints)
      .where(lt(telemetryPoints.at, before("metricPoints")))
      .returning({ id: telemetryPoints.id })
  );
  // From here a rollup knows the raw rows before these lines are no longer whole.
  await recordPurgeHorizon(database, "points", before("metricPoints"));
  await recordPurgeHorizon(database, "spans", before("spans"));
  // Minutes after 3 days, hours after 35, days after 25 months, and clocked points after 3.
  const tiers = await purgeRollups(database, nowMs);
  const instances = await purgeServiceInstances(
    database,
    before("serviceInstances")
  );
  const rollups =
    tiers.minuteRows +
    tiers.hourRows +
    tiers.dayRows +
    tiers.loadRows +
    instances;
  const legal = await deletedCount(
    database
      .delete(telemetryRollups)
      .where(
        and(
          lt(telemetryRollups.hour, before("legalCounters")),
          inArray(telemetryRollups.name, [...legalCounterMetrics])
        )
      )
      .returning({ id: telemetryRollups.name })
  );
  const cost = await deletedCount(
    database
      .delete(costLedger)
      .where(
        and(
          lt(costLedger.at, before("costLedger")),
          outsideHold(costLedger.subjectRef, held.subjectHashes)
        )
      )
      .returning({ id: costLedger.id })
  );
  const windows = await deletedCount(
    database
      .delete(costSpendWindows)
      .where(
        and(
          lt(costSpendWindows.windowStart, before("costLedger")),
          outsideHold(costSpendWindows.subjectRef, held.subjectHashes)
        )
      )
      .returning({ id: costSpendWindows.subjectRef })
  );
  const crisis = await deletedCount(
    database
      .delete(crisisReferralCounts)
      .where(
        lt(
          crisisReferralCounts.day,
          before("legalCounters").toISOString().slice(0, 10)
        )
      )
      .returning({ id: crisisReferralCounts.state })
  );
  const reviews = await deletedCount(
    database
      .delete(crisisCountReviews)
      .where(lt(crisisCountReviews.reviewedAt, before("legalCounters")))
      .returning({ id: crisisCountReviews.year })
  );
  const decisions = await deletedCount(
    database
      .delete(controlPlaneDecisions)
      .where(lt(controlPlaneDecisions.createdAt, before("decisions")))
      .returning({ id: controlPlaneDecisions.id })
  );
  const checkpoints = await deletedCount(
    database
      .delete(auditCheckpoints)
      .where(lt(auditCheckpoints.at, before("checkpoints")))
      .returning({ id: auditCheckpoints.seq })
  );
  return {
    purged: {
      audit,
      audit_details: details,
      subject_keys: subjectKeys,
      spans,
      delivered_messages: delivered,
      message_sources: sources,
      metric_points: points + tiers.clockedPoints,
      metric_rollups: rollups,
      legal_counters: legal + crisis + reviews,
      cost_ledger: cost + windows,
      decisions,
      checkpoints,
    },
    overdue: await overdue(),
  };
}

/** Everything, or one person, kept past any schedule until counsel says otherwise. */
export async function setLegalHold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly subjectHash?: string | undefined;
    readonly reasonCode: string;
  }
) {
  let subjectId: string | null = null;
  if (input.subjectHash !== undefined) {
    const [subject] = await database
      .select({ subjectId: auditSubjects.subjectId })
      .from(auditSubjects)
      .where(eq(auditSubjects.subjectHash, input.subjectHash))
      .limit(1);
    if (!subject) return undefined;
    ({ subjectId } = subject);
  }
  const [row] = await database
    .insert(auditLegalHolds)
    .values({ subjectId, reasonCode: input.reasonCode })
    .returning({ id: auditLegalHolds.id });
  return row?.id;
}

/**
 * Whether a hold with no subject stands, which holds everything: a sweep of held deletions then
 * has nothing it could run, so it reads none of them (S2). Throws when it cannot read, and the
 * sweep that asked tries again on its next run.
 */
export async function holdOnEverything<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const rows = await database
    .select({ id: auditLegalHolds.id })
    .from(auditLegalHolds)
    .where(
      and(isNull(auditLegalHolds.subjectId), isNull(auditLegalHolds.releasedAt))
    )
    .limit(1);
  return rows.length > 0;
}

export async function releaseLegalHold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, now: Date) {
  const rows = await database
    .update(auditLegalHolds)
    .set({ releasedAt: now })
    .where(and(eq(auditLegalHolds.id, id), isNull(auditLegalHolds.releasedAt)))
    .returning({ id: auditLegalHolds.id });
  return rows.length > 0;
}
