/**
 * Whether the ledger is what it says it is. An edit breaks a row's own hash, a removed row
 * breaks the sequence, and a chain recomputed from an edit onwards fails against the head a
 * signed checkpoint pinned. The checkpoints themselves are read against a copy this database
 * cannot rewrite, with a public key that is not in it.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  anchorKeyFor,
  anchorKeyParts,
  anchorRoot,
  checkpointGenesis,
  checkpointHash,
  checkpointRoot,
  checkpointText,
  verifyChainFloor,
  verifyChainRows,
  verifyErrorsOf,
} from "@core/audit/chain";
import type { ChainRow, LedgerFinding, SignedPin } from "@core/audit/chain";
import { isAuditCode } from "@core/audit/events";
import type { AuditTier } from "@core/audit/events";
import { auditExpiresAt } from "@core/audit/retention";
import type { AnchorPort } from "@core/ports/anchor";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  auditChainHeads,
  auditCheckpointHeads,
  auditCheckpoints,
  auditEventDetails,
  auditEvents,
  auditSubjects,
} from "../../schema/audit";
import { complianceSignoffs } from "../../schema/compliance";
import { controlPlaneOverrides } from "../../schema/control-plane";
import { signoffSignatureValid } from "../compliance";
import {
  anchorDocument,
  bodyOfCheckpoint,
  recordedAnchorGaps,
  recordedCellMoves,
} from "./checkpoint";
import { checkpointSignatureValid, sha256Hex, subjectLinkOf } from "./keys";
import type { AuditKeyring } from "./keys";
import type { AuditDatabase } from "./ledger";
import { auditPurgeClass } from "./retention";

const rowsPerPage = 1000;
const staleAfterSeconds = 2 * 60 * 60;
/** Just inside the 24 months a `retention.purge_ran` row stays, so none of what counts has gone. */
const purgeRowMonthsRead = 23;
/** A floor signed just inside that window can have moved a little before it. */
const purgeRowSlackMs = 7 * 24 * 60 * 60 * 1000;
/** An intent with nothing after it this long means a process died between the two. */
const intentGraceMs = 60 * 60 * 1000;

function asChainRow(row: typeof auditEvents.$inferSelect): ChainRow {
  return {
    chainId: row.chainId,
    seq: row.seq,
    at: row.at.toISOString(),
    type: row.type,
    actorKind: row.actorKind,
    actorRef: row.actorRef,
    subjectRef: row.subjectRef,
    targetKind: row.targetKind,
    targetRef: row.targetRef,
    market: row.market,
    subnational: row.subnational,
    channel: row.channel,
    adapter: row.adapter,
    rule: row.rule,
    decision: row.decision,
    effectClass: row.effectClass,
    approvalId: row.approvalId,
    traceId: row.traceId,
    policyVersion: row.policyVersion,
    reasonCode: row.reasonCode,
    itemCount: row.itemCount,
    detailCommit: row.detailCommit,
    tier: row.tier,
    expiresAt: row.expiresAt.toISOString(),
    dedupeKey: row.dedupeKey,
    prevHash: row.prevHash,
    rowHash: row.rowHash,
  };
}

type PinnedLeaf = typeof auditCheckpointHeads.$inferSelect & {
  readonly signedAt: Date;
  /** The format of the checkpoint that signed this, which is what says it has a floor. */
  readonly version: number;
};

/**
 * A leaf from before format 2 stamped nothing, so its row's tier stands in for its end. One from
 * since with no stamp signed a head that had gone already, and how it went is the floor's to say.
 * A floor rubbed out of one from since is read as nothing having moved, which the floor checks
 * then hold against the chain, and the root it was signed under breaks as well.
 */
function asSignedPin(leaf: PinnedLeaf): SignedPin {
  const tier: AuditTier =
    leaf.tier === "R13" || leaf.tier === "R24" ? leaf.tier : "R60";
  const stampedFloors = leaf.version >= 2;
  return {
    checkpoint: leaf.checkpointSeq,
    signedAt: leaf.signedAt.getTime(),
    headSeq: leaf.headSeq,
    headHash: leaf.headHash,
    headEndsAt:
      leaf.headExpiresAt?.getTime() ??
      (stampedFloors
        ? leaf.signedAt.getTime()
        : auditExpiresAt(leaf.headAt.getTime(), tier)),
    floor: stampedFloors
      ? {
          seq: leaf.floorSeq ?? 0,
          hash: leaf.floorHash,
          frontEndsAt: leaf.frontExpiresAt?.getTime() ?? null,
        }
      : undefined,
  };
}

async function verifyOneChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  head: typeof auditChainHeads.$inferSelect,
  pins: readonly PinnedLeaf[],
  now: number
) {
  const findings: LedgerFinding[] = [];
  const { chainId } = head;
  const floor =
    head.floorSeq > 0 && head.floorHash
      ? { throughSeq: head.floorSeq, throughHash: head.floorHash }
      : undefined;
  // Every pin above the floor, and not only the newest. A row one of them signed is still here.
  const unseen = new Map(
    pins
      .filter((pin) => pin.headSeq > head.floorSeq)
      .map((pin) => [pin.headSeq, pin])
  );
  let rows = 0;
  let last: ChainRow | undefined;
  let afterSeq = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A chain is read a page at a time, in order, so memory stays flat. */
  for (;;) {
    const page = await database
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.chainId, chainId), gt(auditEvents.seq, afterSeq))
      )
      .orderBy(asc(auditEvents.seq))
      .limit(rowsPerPage);
    if (page.length === 0) break;
    const chained = page.map(asChainRow);
    findings.push(
      ...verifyChainRows({
        chainId,
        rows: chained,
        floor: last
          ? { throughSeq: last.seq, throughHash: last.rowHash }
          : floor,
        digest: sha256Hex,
      })
    );
    for (const row of chained) {
      const pinned = unseen.get(row.seq);
      if (pinned) {
        unseen.delete(row.seq);
        if (row.rowHash !== pinned.headHash) {
          // Every hash agrees with its neighbour and none agrees with what was signed.
          findings.push({
            code: "chain_recomputed",
            severity: "error",
            chainId,
            seq: row.seq,
          });
        }
      }
    }
    rows += chained.length;
    last = chained.at(-1);
    afterSeq = last?.seq ?? afterSeq;
    if (page.length < rowsPerPage) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */

  const lastSeq = last?.seq ?? head.floorSeq;
  if (lastSeq < head.headSeq) {
    findings.push({
      code: "chain_truncated",
      severity: "error",
      chainId,
      seq: lastSeq + 1,
    });
  } else if (
    lastSeq > head.headSeq ||
    (last !== undefined && last.rowHash !== head.headHash)
  ) {
    findings.push({
      code: "chain_head_mismatch",
      severity: "error",
      chainId,
      seq: lastSeq,
    });
  }

  // What was signed and is no longer here. Off the end, someone put the head back to match.
  for (const pin of unseen.values()) {
    findings.push({
      code: pin.headSeq > lastSeq ? "chain_truncated" : "row_deleted",
      severity: "error",
      chainId,
      seq: pin.headSeq,
    });
  }
  findings.push(
    ...verifyChainFloor({
      chainId,
      pins: pins.map(asSignedPin),
      floorSeq: head.floorSeq,
      floorHash: head.floorHash,
      now,
    })
  );
  return { findings, rows };
}

/**
 * Whether what left the fronts of chains adds up to what the job says it took. The job's row and
 * a moved floor are one transaction, so more moved than it says means something else moved it,
 * whether or not a checkpoint has signed that since. A row like this ends in 24 months, so this
 * reads the time such a row is still here for. A chain that moved before anything stamped a
 * floor has nothing to add. **Limit:** someone can write such a row too. They still have to get
 * past `verifyChainFloor`, which goes by what was signed.
 */
async function floorsAccountedFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly heads: readonly (typeof auditChainHeads.$inferSelect)[];
    readonly pins: ReadonlyMap<string, readonly PinnedLeaf[]>;
    /** Retention has ended no checkpoint here yet. */
    readonly everySignatureHeld: boolean;
    readonly now: number;
  }
): Promise<readonly LedgerFinding[]> {
  const { heads, pins, now } = input;
  const from = new Date(now);
  from.setUTCMonth(from.getUTCMonth() - purgeRowMonthsRead);
  const moved = heads.reduce((total, head) => {
    const held = pins.get(head.chainId) ?? [];
    const signed = held.filter((pin) => pin.version >= 2);
    // With every signature still here and none from before floors were stamped, a chain started
    // at nothing. So a floor first seen above that moved too, whether or not anything signed it.
    const fromTheStart =
      input.everySignatureHeld && signed.length === held.length;
    const points = [
      ...(fromTheStart ? [{ floor: 0, at: new Date(now) }] : []),
      ...signed.map((pin) => ({ floor: pin.floorSeq ?? 0, at: pin.signedAt })),
      { floor: head.floorSeq, at: new Date(now) },
    ];
    let sum = 0;
    for (let index = 1; index < points.length; index += 1) {
      const point = points[index];
      if (point && point.at >= from) {
        sum += Math.max(0, point.floor - (points[index - 1]?.floor ?? 0));
      }
    }
    return total + sum;
  }, 0);
  if (moved === 0) return [];
  const [recorded] = await database
    .select({ count: sql<string>`COALESCE(sum(${auditEvents.itemCount}), 0)` })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.type, "retention.purge_ran"),
        eq(auditEvents.reasonCode, auditPurgeClass),
        gte(auditEvents.at, new Date(from.getTime() - purgeRowSlackMs))
      )
    );
  return moved > Number(recorded?.count ?? 0)
    ? [{ code: "floor_unrecorded", severity: "error" }]
    : [];
}

async function verifyChains<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const findings: LedgerFinding[] = [];
  let rows = 0;
  const heads = await database.select().from(auditChainHeads);
  const leaves = await database
    .select({
      leaf: auditCheckpointHeads,
      signedAt: auditCheckpoints.at,
      version: auditCheckpoints.version,
    })
    .from(auditCheckpointHeads)
    .innerJoin(
      auditCheckpoints,
      eq(auditCheckpoints.seq, auditCheckpointHeads.checkpointSeq)
    )
    .orderBy(asc(auditCheckpointHeads.checkpointSeq));
  const pinsByChain = new Map<string, PinnedLeaf[]>();
  for (const { leaf, signedAt, version } of leaves) {
    const held = pinsByChain.get(leaf.chainId);
    if (held) held.push({ ...leaf, signedAt, version });
    else pinsByChain.set(leaf.chainId, [{ ...leaf, signedAt, version }]);
  }
  /* oxlint-disable eslint/no-await-in-loop -- One chain at a time, so a big ledger cannot exhaust the pool. */
  for (const head of heads) {
    const result = await verifyOneChain(
      database,
      head,
      pinsByChain.get(head.chainId) ?? [],
      now
    );
    findings.push(...result.findings);
    rows += result.rows;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const [firstSignature] = await database
    .select({ seq: auditCheckpoints.seq })
    .from(auditCheckpoints)
    .orderBy(asc(auditCheckpoints.seq))
    .limit(1);
  findings.push(
    ...(await floorsAccountedFor(database, {
      heads,
      pins: pinsByChain,
      everySignatureHeld:
        firstSignature === undefined || firstSignature.seq === 1,
      now,
    }))
  );

  const known = new Set(heads.map((head) => head.chainId));
  const seen = await database
    .selectDistinct({ chainId: auditEvents.chainId })
    .from(auditEvents);
  for (const { chainId } of seen) {
    if (!known.has(chainId)) {
      findings.push({ code: "chain_without_head", severity: "error", chainId });
    }
  }
  // A chain signed for and now gone altogether, head and all.
  for (const [chainId, pins] of pinsByChain) {
    const newest = pins.at(-1);
    if (!known.has(chainId) && newest) {
      findings.push({
        code: "chain_truncated",
        severity: "error",
        chainId,
        seq: newest.headSeq,
      });
    }
  }
  return { findings, rows, chains: heads.length };
}

/**
 * Whether a checkpoint whose copy outside is gone is still held by what is outside: the next
 * checkpoint links to its hash, and that one's own copy is there, byte for byte (decision HKB2).
 * Its own signature is checked beside every other. So an operator's record that a copy is gone
 * can stand in for the copy, and can never stand in for a checkpoint that was changed: change
 * one, and the next one's anchored link to it breaks.
 */
export async function successorVouches(
  row: typeof auditCheckpoints.$inferSelect,
  next: typeof auditCheckpoints.$inferSelect | undefined,
  input: {
    readonly anchor: AnchorPort;
    readonly anchoredKeys: ReadonlySet<string>;
    readonly ctl: Ctl;
  }
) {
  if (
    !next ||
    next.prevHash !== checkpointHash(bodyOfCheckpoint(row), sha256Hex)
  ) {
    return false;
  }
  // Under the cell it was signed in, which is where the writer sent it (decision OPH1).
  const key = anchorKeyFor(next.cell, next.seq);
  if (!input.anchoredKeys.has(key)) return false;
  const copy = await input.anchor.get(key, input.ctl);
  return (
    copy !== undefined &&
    new TextDecoder().decode(copy) ===
      anchorDocument(bodyOfCheckpoint(next), next.signature)
  );
}

async function verifyCheckpoints<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly keyring: AuditKeyring | undefined;
    readonly anchor: AnchorPort | undefined;
    readonly cell: string;
    readonly now: number;
    readonly ctl: Ctl;
    readonly lastCheckpoints: number | undefined;
    readonly production: boolean;
    /** Whether anything is on the ledger at all. An empty one has nothing to be late with. */
    readonly anythingToSign: boolean;
  }
) {
  const findings: LedgerFinding[] = [];
  const { keyring, anchor, cell, now, ctl } = input;
  const rows = await database
    .select()
    .from(auditCheckpoints)
    .orderBy(asc(auditCheckpoints.seq));
  const newest = rows.at(-1);
  if (
    input.anythingToSign &&
    (!newest || (now - newest.at.getTime()) / 1000 > staleAfterSeconds)
  ) {
    // A job that stopped leaves every row since unanchored, and a pass would hide that.
    findings.push({
      code: "checkpoint_stale",
      severity: input.production ? "error" : "warning",
      checkpoint: newest?.seq,
    });
  }

  // Which cells this ledger's checkpoints may be under (decision OPH1): the deployment's own, and
  // each one an operator recorded it moving from, walking back from the newest. A cell is signed
  // into each checkpoint, so a move is never written over; it is recorded beside it, once proven.
  const moves = new Set(
    (await recordedCellMoves(database)).map(
      (move) => `${move.from}\n${move.to}\n${String(move.seq)}`
    )
  );
  const recordedMove = (
    before: (typeof rows)[number],
    after: (typeof rows)[number]
  ) =>
    after.seq === before.seq + 1 &&
    moves.has(`${before.cell}\n${after.cell}\n${String(after.seq)}`);
  const accepted = new Set([cell]);
  for (let index = rows.length - 1; index > 0; index -= 1) {
    const after = rows[index];
    const before = rows[index - 1];
    if (
      after &&
      before &&
      before.cell !== after.cell &&
      accepted.has(after.cell) &&
      recordedMove(before, after)
    ) {
      accepted.add(before.cell);
    }
  }

  let previous: (typeof rows)[number] | undefined;
  for (const row of rows) {
    const body = bodyOfCheckpoint(row);
    // Where its cell starts: the oldest held, or the first after a change. Each needs its cell to
    // be one this deployment answers for, and a change needs its record.
    if (
      (!previous || previous.cell !== row.cell) &&
      (!accepted.has(row.cell) ||
        (previous !== undefined && !recordedMove(previous, row)))
    ) {
      findings.push({
        code: "checkpoint_cell_changed",
        severity: "error",
        checkpoint: row.seq,
      });
    }
    if (previous && row.seq !== previous.seq + 1) {
      findings.push({
        code: "checkpoint_gap",
        severity: "error",
        checkpoint: previous.seq + 1,
      });
    } else {
      // The first one links to its own cell's start, as the writer signed it, and never to the
      // cell the deployment has today (the founders' cell moved from us-1 to au-1 on 23 Nov).
      const expected = previous
        ? checkpointHash(bodyOfCheckpoint(previous), sha256Hex)
        : checkpointGenesis(row.cell, sha256Hex);
      // The first one this database still holds may follow one retention has ended.
      if ((previous || row.seq === 1) && row.prevHash !== expected) {
        findings.push({
          code: "checkpoint_broken_link",
          severity: "error",
          checkpoint: row.seq,
        });
      }
    }
    if (
      !keyring ||
      !checkpointSignatureValid(keyring, checkpointText(body), row.signature)
    ) {
      findings.push({
        code: "checkpoint_bad_signature",
        severity: "error",
        checkpoint: row.seq,
      });
    }
    previous = row;
  }

  const leaves = await database.select().from(auditCheckpointHeads);
  const leavesBySeq = Map.groupBy(leaves, (leaf) => leaf.checkpointSeq);
  const lastPinned = new Map<
    string,
    { readonly headSeq: number; readonly floorSeq: number }
  >();
  let before: (typeof rows)[number] | undefined;
  for (const row of rows) {
    const held = leavesBySeq.get(row.seq) ?? [];
    // Past the longest tier a checkpoint's leaves may have gone with what they pinned.
    if (held.length === 0 && row.chainsChanged > 0) {
      const expired = auditExpiresAt(row.at.getTime(), "R60") <= now;
      if (!expired) {
        findings.push({
          code: "checkpoint_leaf_mismatch",
          severity: "error",
          checkpoint: row.seq,
        });
      }
      before = undefined;
      continue;
    }
    const { version } = bodyOfCheckpoint(row);
    const root = checkpointRoot(
      held.map((leaf) => ({
        chainId: leaf.chainId,
        tier: leaf.tier,
        headSeq: leaf.headSeq,
        headHash: leaf.headHash,
        headAt: leaf.headAt.toISOString(),
        headExpiresAt: leaf.headExpiresAt?.toISOString() ?? null,
        // As it stands, so a floor rubbed out does not read as a floor of nothing.
        floorSeq: leaf.floorSeq ?? undefined,
        floorHash: leaf.floorHash,
        frontExpiresAt: leaf.frontExpiresAt?.toISOString() ?? null,
      })),
      sha256Hex,
      version
    );
    if (root !== row.merkleRoot) {
      findings.push({
        code: "checkpoint_leaf_mismatch",
        severity: "error",
        checkpoint: row.seq,
      });
    }
    // What was signed has to add up: last time's count, plus what these leaves say moved.
    let moved = 0;
    for (const leaf of held) {
      const floorSeq = leaf.floorSeq ?? 0;
      const was = lastPinned.get(leaf.chainId) ?? {
        headSeq: floorSeq,
        floorSeq,
      };
      moved += leaf.headSeq - was.headSeq - (floorSeq - was.floorSeq);
      lastPinned.set(leaf.chainId, { headSeq: leaf.headSeq, floorSeq });
    }
    if (
      before?.seq === row.seq - 1 &&
      before.version === 2 &&
      row.version === 2 &&
      row.rowsTotal !== before.rowsTotal + moved
    ) {
      findings.push({
        code: "checkpoint_count_mismatch",
        severity: "error",
        checkpoint: row.seq,
      });
    }
    before = row;
  }

  if (!anchor) {
    findings.push({
      code: "anchor_unavailable",
      severity: input.production ? "error" : "warning",
    });
    return { findings, checkpoints: rows.length };
  }
  // All of it, and not only this cell's, because the cell comes from this deployment's own
  // config. Move it, and a rewrite could be anchored afresh with the old copies left unread. Each
  // checkpoint's copy is under the cell signed into it, and a copy under a cell this ledger does
  // not answer for, or under another cell than its checkpoint's, is one too many.
  // A store that cannot be read is no store at all (OPH28): the server's own folder with its volume
  // gone, or open to everyone. Named as one, in production an error, never thrown past the row
  // verify writes, so the nightly run still records that it failed and opens its incident.
  const listed = await anchor.list(anchorRoot, ctl).then(
    (keys) => keys,
    (cause: unknown) => {
      if (cause instanceof PortError) return undefined;
      throw cause;
    }
  );
  if (!listed) {
    findings.push({
      code: "anchor_unavailable",
      severity: input.production ? "error" : "warning",
    });
    return { findings, checkpoints: rows.length };
  }
  const anchoredKeys = new Set(listed);
  const bySeq = new Map(rows.map((row) => [row.seq, row]));
  const inDatabase = new Set(
    rows.map((row) => anchorKeyFor(row.cell, row.seq))
  );
  for (const key of anchoredKeys) {
    const parts = anchorKeyParts(key);
    if (
      !parts ||
      !accepted.has(parts.cell) ||
      (!inDatabase.has(key) && bySeq.has(parts.seq))
    ) {
      findings.push({
        code: "anchor_extra",
        severity: "error",
        checkpoint: parts?.seq,
      });
    } else if (!inDatabase.has(key)) {
      // A copy of something this database no longer has. Only retention may do that.
      findings.push({
        code: "checkpoint_missing",
        severity: "error",
        checkpoint: parts.seq,
      });
    }
  }
  const toRead =
    input.lastCheckpoints === undefined
      ? rows
      : rows.slice(-input.lastCheckpoints);
  // Each gap as it was recorded, under its own checkpoint's cell (HKB2's is `anchor:us-1:65`).
  const gapsByCell = new Map<string, ReadonlySet<number>>();
  /* oxlint-disable eslint/no-await-in-loop -- One read at a time, so a nightly run cannot trip a store's rate limit. */
  for (const row of toRead) {
    const key = anchorKeyFor(row.cell, row.seq);
    if (!anchoredKeys.has(key)) {
      const gaps =
        gapsByCell.get(row.cell) ??
        (await recordedAnchorGaps(database, row.cell));
      gapsByCell.set(row.cell, gaps);
      const vouched =
        gaps.has(row.seq) &&
        (await successorVouches(row, bySeq.get(row.seq + 1), {
          anchor,
          anchoredKeys,
          ctl,
        }));
      findings.push(
        vouched
          ? {
              code: "anchor_gap_recorded",
              severity: "warning",
              checkpoint: row.seq,
            }
          : { code: "anchor_missing", severity: "error", checkpoint: row.seq }
      );
      continue;
    }
    const copy = await anchor.get(key, ctl);
    const expected = anchorDocument(bodyOfCheckpoint(row), row.signature);
    if (!copy || new TextDecoder().decode(copy) !== expected) {
      findings.push({
        code: "anchor_mismatch",
        severity: "error",
        checkpoint: row.seq,
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { findings, checkpoints: rows.length };
}

async function unresolvedIntents<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const intents = await database
    .select({
      chainId: auditEvents.chainId,
      seq: auditEvents.seq,
      targetRef: auditEvents.targetRef,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.type, "action.irreversible_intent"),
        lt(auditEvents.at, new Date(now - intentGraceMs))
      )
    );
  if (intents.length === 0) return [];
  const chains = [...new Set(intents.map((intent) => intent.chainId))];
  const done = await database
    .select({ chainId: auditEvents.chainId, targetRef: auditEvents.targetRef })
    .from(auditEvents)
    .where(
      and(
        inArray(auditEvents.type, [
          "action.irreversible_done",
          "action.irreversible_stopped",
        ]),
        inArray(auditEvents.chainId, chains)
      )
    );
  const finished = new Set(
    done.map((row) => `${row.chainId}\n${row.targetRef ?? ""}`)
  );
  return intents
    .filter(
      (intent) => !finished.has(`${intent.chainId}\n${intent.targetRef ?? ""}`)
    )
    .map((intent): LedgerFinding => ({
      code: "intent_unresolved",
      severity: "warning",
      chainId: intent.chainId,
      seq: intent.seq,
    }));
}

/** A role that owns the table can turn the trigger off, so this is worth saying out loud. */
async function writerOwnsTable<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>): Promise<readonly LedgerFinding[]> {
  const [row] = await database
    .select({
      owns: sql<boolean>`pg_has_role(current_user, tableowner, 'MEMBER')`,
    })
    .from(sql`pg_tables`)
    .where(sql`tablename = 'audit_events'`)
    .limit(1);
  return row?.owns === true
    ? [{ code: "writer_owns_table", severity: "warning" }]
    : [];
}

/**
 * A person's link to their rows, by a keyed hash nothing in this database can write. Swap two of
 * these and each person's "what did you do?" reads the other's rows, with every chain whole.
 */
async function subjectLinks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  keyring: AuditKeyring | undefined,
  production: boolean
): Promise<readonly LedgerFinding[]> {
  if (!keyring) return [];
  const subjects = await database.select().from(auditSubjects);
  return subjects.flatMap((subject): LedgerFinding[] => {
    if (subject.linkProof === null) {
      // From before these were written. It can only be written where the row is made.
      return [
        {
          code: "subject_link_unproven",
          severity: production ? "error" : "warning",
        },
      ];
    }
    return subject.linkProof ===
      subjectLinkOf(keyring, subject.subjectHash, subject.subjectId)
      ? []
      : [{ code: "subject_link_broken", severity: "error" }];
  });
}

/**
 * A row can only lose its link to a person when their key was destroyed, and each time that
 * happens a row says how many went. So chains that still hold rows and name nobody cannot number
 * more than those rows account for. Take a link out with a plain DELETE, and "what did you do?"
 * would read nothing while every chain stayed whole. **Limit:** it counts and does not name, so
 * someone can hide a link taken out behind a key nobody's chain needed, and a row that says so can
 * be forged like any other until a checkpoint has signed what came before it.
 */
async function subjectsAccountedFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  now: number
): Promise<readonly LedgerFinding[]> {
  // The row that says so ends in 24 months. A link cannot go ahead of a row written since.
  const from = new Date(now);
  from.setUTCMonth(from.getUTCMonth() - purgeRowMonthsRead);
  const [unlinked] = await database
    .select({ count: sql<string>`count(*)` })
    .from(
      database
        .selectDistinct({ subjectRef: auditEvents.subjectRef })
        .from(auditEvents)
        .leftJoin(
          auditSubjects,
          sql`${auditSubjects.subjectId}::text = ${auditEvents.subjectRef}`
        )
        .where(
          and(
            sql`${auditEvents.subjectRef} IS NOT NULL`,
            gte(auditEvents.at, from),
            isNull(auditSubjects.subjectId)
          )
        )
        .as("unlinked")
    );
  const count = Number(unlinked?.count ?? 0);
  if (count === 0) return [];
  const [destroyed] = await database
    .select({ count: sql<string>`COALESCE(sum(${auditEvents.itemCount}), 0)` })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.type, "erasure.completed"),
        eq(auditEvents.reasonCode, "key_destroyed")
      )
    );
  return count > Number(destroyed?.count ?? 0)
    ? [{ code: "subject_link_missing", severity: "error" }]
    : [];
}

/**
 * A row that committed to a detail has that detail until the row ends or the person's key goes.
 * Only retention and a key's destruction take one, so anything else took it on purpose.
 */
async function detailsStillHere<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  now: number
): Promise<readonly LedgerFinding[]> {
  const missing = await database
    .select({ chainId: auditEvents.chainId, seq: auditEvents.seq })
    .from(auditEvents)
    .leftJoin(auditEventDetails, eq(auditEventDetails.eventId, auditEvents.id))
    .leftJoin(
      auditSubjects,
      sql`${auditSubjects.subjectId}::text = ${auditEvents.subjectRef}`
    )
    .where(
      and(
        sql`${auditEvents.detailCommit} IS NOT NULL`,
        isNull(auditEventDetails.eventId),
        gt(auditEvents.expiresAt, new Date(now)),
        sql`(${auditEvents.subjectRef} IS NULL OR ${auditSubjects.subjectId} IS NOT NULL)`
      )
    );
  return missing.map(({ chainId, seq }) => ({
    code: "detail_missing",
    severity: "error",
    chainId,
    seq,
  }));
}

/** How a sign-off's obligation or an override's path is written on a ledger row. */
function ledgerCodeOf(value: string) {
  const code = value.replaceAll("/", ":");
  return isAuditCode(code) ? code : "unspecified";
}

/** When the latest of these happened, with nothing counting as never. */
const newestOf = (rows: readonly { readonly at: Date }[]) =>
  Math.max(0, ...rows.map((row) => row.at.getTime()));

/**
 * What opens a market has to have got here the one way that leaves a record. A sign-off needs a
 * signature by a key this database does not hold, and a row on the ledger for each one recorded.
 * One withdrawn on the ledger and standing again here has had its withdrawal rubbed out. A
 * stored override needs its row too. **Limit:** a row written after the last checkpoint is
 * something the database's owner can also forge, the next signing pins it like any other, and an
 * override carries no signature, because every source's rows are held to what a row may change as
 * they are read.
 */
async function recordsBehindConfig<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly keyring: AuditKeyring | undefined; readonly now: number }
): Promise<readonly LedgerFinding[]> {
  const today = new Date(input.now).toISOString().slice(0, 10);
  const signoffs = await database.select().from(complianceSignoffs);
  const overrides = await database.select().from(controlPlaneOverrides);
  if (signoffs.length === 0 && overrides.length === 0) return [];
  const onLedger = await database
    .select({
      type: auditEvents.type,
      rule: auditEvents.rule,
      at: auditEvents.at,
    })
    .from(auditEvents)
    .where(
      inArray(auditEvents.type, [
        "signoff.recorded",
        "signoff.expired",
        "config.override_set",
        "config.override_unset",
      ])
    );
  const rowsFor = (type: string, rule: string) =>
    onLedger.filter((row) => row.type === type && row.rule === rule);
  const findings: LedgerFinding[] = [];
  const obligations = Map.groupBy(signoffs, (row) => row.obligation);
  for (const [obligation, rows] of obligations) {
    const standing = rows.filter(
      (row) => row.revokedAt === null && row.expiresOn >= today
    );
    if (standing.length > 0) {
      const rule = ledgerCodeOf(obligation);
      const recorded = rowsFor("signoff.recorded", rule);
      for (const row of standing) {
        if (!signoffSignatureValid(input.keyring, row)) {
          findings.push({ code: "signoff_unsigned", severity: "error" });
        }
      }
      if (rows.length > recorded.length) {
        findings.push({ code: "signoff_unrecorded", severity: "error" });
      }
      if (newestOf(rowsFor("signoff.expired", rule)) > newestOf(recorded)) {
        findings.push({ code: "signoff_restored", severity: "error" });
      }
    }
  }
  for (const { path } of overrides) {
    const rule = ledgerCodeOf(path);
    const set = rowsFor("config.override_set", rule);
    if (
      set.length === 0 ||
      newestOf(rowsFor("config.override_unset", rule)) > newestOf(set)
    ) {
      findings.push({ code: "override_unrecorded", severity: "error" });
    }
  }
  return findings;
}

export interface LedgerVerification {
  readonly ok: boolean;
  readonly findings: readonly LedgerFinding[];
  readonly chains: number;
  readonly rows: number;
  readonly checkpoints: number;
}

export async function verifyLedger<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly keyring: AuditKeyring | undefined;
    readonly anchor: AnchorPort | undefined;
    readonly cell: string;
    readonly now: number;
    readonly ctl: Ctl;
    /** How many of the newest checkpoints to compare with their copies. Left out, all. */
    readonly lastCheckpoints?: number | undefined;
    readonly production?: boolean | undefined;
  }
): Promise<LedgerVerification> {
  const production = input.production ?? true;
  // One snapshot for every read (decision HKB4). The heads were read first and each chain's rows
  // after, each in a moment of its own, so a row appended in between read as a chain longer than
  // its head: `chain_head_mismatch`, on a ledger nobody touched, which the founders' nightly run
  // at 02:23 met on 2026-11-17 and 2026-11-18 while the bot wrote. Read only, so it holds no lock.
  return database.transaction(
    async (snapshot) => {
      const chains = await verifyChains(snapshot, input.now);
      const checkpoints = await verifyCheckpoints(snapshot, {
        ...input,
        lastCheckpoints: input.lastCheckpoints,
        production,
        anythingToSign: chains.rows > 0,
      });
      const findings = [
        ...chains.findings,
        ...checkpoints.findings,
        ...(await unresolvedIntents(snapshot, input.now)),
        ...(await writerOwnsTable(snapshot)),
        ...(await subjectLinks(snapshot, input.keyring, production)),
        ...(await subjectsAccountedFor(snapshot, input.now)),
        ...(await detailsStillHere(snapshot, input.now)),
        ...(await recordsBehindConfig(snapshot, input)),
      ];
      return {
        ok: !findings.some((finding) => finding.severity === "error"),
        findings,
        chains: chains.chains,
        rows: chains.rows,
        checkpoints: checkpoints.checkpoints,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}

/** The newest verify on the ledger, with every error it named (decision OPH3). */
export interface NewestVerify {
  readonly at: Date;
  readonly failed: boolean;
  readonly errors: readonly string[];
  /** Some codes did not fit the row, so `pnpm ctl audit verify` has the rest. */
  readonly more: boolean;
}

export async function newestVerify<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>): Promise<NewestVerify | undefined> {
  const [row] = await database
    .select({
      at: auditEvents.at,
      type: auditEvents.type,
      rule: auditEvents.rule,
      reasonCode: auditEvents.reasonCode,
    })
    .from(auditEvents)
    .where(
      inArray(auditEvents.type, ["audit.verify_ran", "audit.verify_failed"])
    )
    .orderBy(desc(auditEvents.at))
    .limit(1);
  if (!row) return undefined;
  const failed = row.type === "audit.verify_failed";
  if (!failed) return { at: row.at, failed, errors: [], more: false };
  const listed = verifyErrorsOf(row.rule);
  // A row from before the list was written names its first error alone, as its reason.
  return listed.codes.length > 0 || listed.more
    ? { at: row.at, failed, errors: listed.codes, more: listed.more }
    : {
        at: row.at,
        failed,
        errors: row.reasonCode ? [row.reasonCode] : [],
        more: true,
      };
}
