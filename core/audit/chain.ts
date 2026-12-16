/**
 * The hash chain and what proves it, pure. The hash itself comes in as an argument, because
 * core has no crypto of its own. One chain per subject per tier, so retention can end a
 * tier's rows in order, and a row is only ever compared with its neighbours.
 *
 * A chain in the database can be recomputed by whoever can write to it. That is what the
 * signed checkpoints are for: `checkpointBody` is what gets signed and anchored outside.
 */
import type { AuditTier } from "./events";

export type Digest = (text: string) => string;

/** Exactly what is hashed. Adding a field here is a new chain format, so add a version. */
export interface ChainedFields {
  readonly chainId: string;
  readonly seq: number;
  readonly at: string;
  readonly type: string;
  readonly actorKind: string;
  readonly actorRef: string | null;
  readonly subjectRef: string | null;
  readonly targetKind: string | null;
  readonly targetRef: string | null;
  readonly market: string | null;
  readonly subnational: string | null;
  readonly channel: string | null;
  readonly adapter: string | null;
  readonly rule: string | null;
  readonly decision: string | null;
  readonly effectClass: string | null;
  readonly approvalId: string | null;
  readonly traceId: string | null;
  readonly policyVersion: string | null;
  readonly reasonCode: string | null;
  readonly itemCount: number | null;
  readonly detailCommit: string | null;
  readonly tier: string;
  readonly expiresAt: string;
  /** From format 2. Editing one would let a later row pass as a repeat, so it is hashed too. */
  readonly dedupeKey?: string | null | undefined;
}

export interface ChainRow extends ChainedFields {
  readonly prevHash: string;
  readonly rowHash: string;
}

function rowFields(fields: ChainedFields) {
  return [
    fields.chainId,
    fields.seq,
    fields.at,
    fields.type,
    fields.actorKind,
    fields.actorRef,
    fields.subjectRef,
    fields.targetKind,
    fields.targetRef,
    fields.market,
    fields.subnational,
    fields.channel,
    fields.adapter,
    fields.rule,
    fields.decision,
    fields.effectClass,
    fields.approvalId,
    fields.traceId,
    fields.policyVersion,
    fields.reasonCode,
    fields.itemCount,
    fields.detailCommit,
    fields.tier,
    fields.expiresAt,
  ];
}

export function rowHashOf(
  prevHash: string,
  fields: ChainedFields,
  digest: Digest
) {
  const canonical = JSON.stringify([
    2,
    ...rowFields(fields),
    fields.dedupeKey ?? null,
  ]);
  return digest(`${prevHash}\n${canonical}`);
}

/** How a row was hashed before format 2. A row in either format has to hash to its own value. */
function formatOneHashOf(
  prevHash: string,
  fields: ChainedFields,
  digest: Digest
) {
  const canonical = JSON.stringify([1, ...rowFields(fields)]);
  return digest(`${prevHash}\n${canonical}`);
}

/** What the first row of a chain points back to. */
export function genesisHash(chainId: string, digest: Digest) {
  return digest(`genesis\n${chainId}`);
}

/** A subject's chain for one tier. The system's chains have no subject in them. */
export function chainIdFor(subjectId: string | undefined, tier: AuditTier) {
  return `${subjectId ?? "system"}:${tier}`;
}

type LedgerFindingCode =
  | "row_tampered"
  | "row_deleted"
  | "chain_truncated"
  | "chain_recomputed"
  | "chain_head_mismatch"
  | "chain_without_head"
  | "floor_premature"
  | "floor_unrecorded"
  | "checkpoint_count_mismatch"
  | "checkpoint_gap"
  | "checkpoint_broken_link"
  // Two checkpoints in a row under different cells with no operator's record of the move, or the
  // oldest one held under a cell that is neither this deployment's nor one recorded as moved from.
  | "checkpoint_cell_changed"
  | "checkpoint_bad_signature"
  | "checkpoint_leaf_mismatch"
  | "checkpoint_stale"
  | "checkpoint_missing"
  | "anchor_missing"
  // A copy outside an operator recorded as gone, which the next checkpoint's copy still holds (HKB2).
  | "anchor_gap_recorded"
  | "anchor_mismatch"
  | "anchor_unavailable"
  | "anchor_extra"
  | "intent_unresolved"
  | "writer_owns_table"
  | "subject_link_broken"
  | "subject_link_missing"
  | "subject_link_unproven"
  | "detail_missing"
  | "signoff_unsigned"
  | "signoff_unrecorded"
  | "signoff_restored"
  | "override_unrecorded";

export interface LedgerFinding {
  readonly code: LedgerFindingCode;
  readonly severity: "error" | "warning";
  readonly chainId?: string | undefined;
  readonly seq?: number | undefined;
  readonly checkpoint?: number | undefined;
}

/** A chain's front, once retention has ended what came before it. */
export interface ChainFloor {
  readonly throughSeq: number;
  readonly throughHash: string;
}

/**
 * One chain, in order. A row changed in place breaks its own hash, a row taken out breaks
 * the sequence, and a chain that was rehashed from an edit onwards passes here and fails
 * against its checkpoint instead.
 */
export function verifyChainRows(input: {
  readonly chainId: string;
  readonly rows: readonly ChainRow[];
  readonly floor?: ChainFloor | undefined;
  readonly digest: Digest;
}): readonly LedgerFinding[] {
  const { chainId, rows, floor, digest } = input;
  const findings: LedgerFinding[] = [];
  let expectedSeq = (floor?.throughSeq ?? 0) + 1;
  let expectedPrev = floor?.throughHash ?? genesisHash(chainId, digest);
  for (const row of rows) {
    if (row.seq !== expectedSeq) {
      findings.push({
        code: "row_deleted",
        severity: "error",
        chainId,
        seq: expectedSeq,
      });
    }
    // Only a neighbour can vouch for this, so a gap says nothing more about the next row.
    else if (row.prevHash !== expectedPrev) {
      findings.push({
        code: "row_tampered",
        severity: "error",
        chainId,
        seq: row.seq,
      });
    }
    if (
      rowHashOf(row.prevHash, row, digest) !== row.rowHash &&
      formatOneHashOf(row.prevHash, row, digest) !== row.rowHash
    ) {
      findings.push({
        code: "row_tampered",
        severity: "error",
        chainId,
        seq: row.seq,
      });
    }
    expectedSeq = row.seq + 1;
    expectedPrev = row.rowHash;
  }
  return findings;
}

/** A root over the chain heads that changed. Leaves and nodes hash apart, so neither can pose as the other. */
function merkleRoot(leaves: readonly string[], digest: Digest) {
  if (leaves.length === 0) return digest("empty");
  let level = leaves.map((leaf) => digest(`leaf\n${leaf}`));
  while (level.length > 1) {
    const next: string[] = [];
    for (let index = 0; index < level.length; index += 2) {
      const left = level[index] ?? "";
      next.push(digest(`node\n${left}\n${level[index + 1] ?? left}`));
    }
    level = next;
  }
  return level[0] ?? digest("empty");
}

export interface CheckpointLeaf {
  readonly chainId: string;
  readonly tier: string;
  readonly headSeq: number;
  readonly headHash: string;
  readonly headAt: string;
  /**
   * From format 2. When the row at the head ends, as stamped on it, because a market's own rule
   * can end a row sooner than its tier does. A tier's period would call that tampering.
   */
  readonly headExpiresAt?: string | null | undefined;
  /** How far retention had ended this chain's front when this was signed. */
  readonly floorSeq?: number | undefined;
  readonly floorHash?: string | null | undefined;
  /** When the first row above that floor ends. Until then the floor has no reason to move. */
  readonly frontExpiresAt?: string | null | undefined;
}

export type CheckpointVersion = 1 | 2;

/**
 * Sorted first, so the same heads make the same root whatever order they came in, and under one
 * locale, "en", so every machine makes the same root whatever its own locale (cold audit 277).
 */
export function checkpointRoot(
  leaves: readonly CheckpointLeaf[],
  digest: Digest,
  version: CheckpointVersion = 2
) {
  return merkleRoot(
    leaves
      .toSorted((left, right) =>
        left.chainId.localeCompare(right.chainId, "en")
      )
      .map((leaf) =>
        JSON.stringify(
          version === 1
            ? [
                leaf.chainId,
                leaf.tier,
                leaf.headSeq,
                leaf.headHash,
                leaf.headAt,
              ]
            : [
                leaf.chainId,
                leaf.tier,
                leaf.headSeq,
                leaf.headHash,
                leaf.headAt,
                leaf.headExpiresAt ?? null,
                // As it stands: a floor rubbed out must not hash the same as a floor of nothing.
                leaf.floorSeq ?? null,
                leaf.floorHash ?? null,
                leaf.frontExpiresAt ?? null,
              ]
        )
      ),
    digest
  );
}

/** One signed look at a chain, as `verifyChainFloor` reads it. Oldest first. */
export interface SignedPin {
  readonly checkpoint: number;
  /** Epoch ms of the checkpoint that signed this. */
  readonly signedAt: number;
  readonly headSeq: number;
  readonly headHash: string;
  /** Epoch ms when the row at the head ends. */
  readonly headEndsAt: number;
  /** Left out where a pin from before format 2 could not say. */
  readonly floor?:
    | {
        readonly seq: number;
        readonly hash: string | null;
        /** Epoch ms when the first row above it ends. Null with no row above it. */
        readonly frontEndsAt: number | null;
      }
    | undefined;
}

/** The shortest time any row is kept. The database refuses a row stamped any sooner. */
const shortestRowMs = 365 * 24 * 60 * 60 * 1000;

/**
 * Whether a chain's front could have got to where it is. Retention ends a row only once its own
 * stamped end has come, and only in order from the front, so a floor is judged against what was
 * signed about the rows it stands in place of: every pin at or below it, and each move it made
 * between one signature and the next. A floor is the one thing the database's owner can write
 * freely on a chain, so nothing here takes its word for anything.
 *
 * **Limit:** a pin's head is the only row anything signed about, so a floor can land between two
 * pins. Once the row at the front has reached its end, a cut can take the rows behind it up to the
 * next pin, which were written within the same hour or so and can have a little longer to run. A
 * cut that passes any pin whose row has time left, or that moves a floor whose front has time
 * left, is caught.
 */
export function verifyChainFloor(input: {
  readonly chainId: string;
  readonly pins: readonly SignedPin[];
  readonly floorSeq: number;
  readonly floorHash: string | null;
  /** Epoch ms. */
  readonly now: number;
}): readonly LedgerFinding[] {
  const { chainId, pins, floorSeq, floorHash, now } = input;
  const findings: LedgerFinding[] = [];
  const premature = (seq: number) =>
    findings.push({
      code: "floor_premature",
      severity: "error",
      chainId,
      seq,
    });
  // Each row it stands in place of has to have reached its end.
  for (const pin of pins) {
    if (pin.headSeq <= floorSeq && pin.headEndsAt > now) premature(pin.headSeq);
    if (pin.headSeq === floorSeq && floorHash !== pin.headHash) {
      findings.push({
        code: "chain_recomputed",
        severity: "error",
        chainId,
        seq: pin.headSeq,
      });
    }
  }
  // Each time it moved, the row at the front had reached its end by then. With no row above a
  // floor when it was signed, the next one to come had at least the shortest time to run.
  let last: SignedPin | undefined;
  const endOfFront = (pin: SignedPin) =>
    pin.floor?.frontEndsAt ?? pin.signedAt + shortestRowMs;
  for (const pin of pins) {
    const before = last?.floor;
    const after = pin.floor;
    if (last && before && after) {
      if (after.seq < before.seq) premature(after.seq);
      else if (after.seq > before.seq && endOfFront(last) > pin.signedAt) {
        premature(after.seq);
      }
    }
    if (after) last = pin;
  }
  const newest = last?.floor;
  if (last && newest) {
    if (floorSeq < newest.seq) premature(floorSeq);
    else if (floorSeq > newest.seq && endOfFront(last) > now) {
      premature(floorSeq);
    } else if (floorSeq === newest.seq && floorHash !== newest.hash) {
      findings.push({
        code: "chain_recomputed",
        severity: "error",
        chainId,
        seq: floorSeq,
      });
    }
  }
  return findings;
}

/** What leaves this deployment. Hashes and counts: no chain id, and nothing about anyone. */
export interface CheckpointBody {
  readonly version: CheckpointVersion;
  readonly cell: string;
  readonly seq: number;
  readonly at: string;
  readonly prevHash: string;
  readonly root: string;
  readonly chainsChanged: number;
  readonly rowsTotal: number;
  readonly keyId: string;
}

export function checkpointText(body: CheckpointBody) {
  return JSON.stringify([
    body.version,
    body.cell,
    body.seq,
    body.at,
    body.prevHash,
    body.root,
    body.chainsChanged,
    body.rowsTotal,
    body.keyId,
  ]);
}

export function checkpointHash(body: CheckpointBody, digest: Digest) {
  return digest(checkpointText(body));
}

export function checkpointGenesis(cell: string, digest: Digest) {
  return digest(`checkpoint-genesis\n${cell}`);
}

/** A cell's id as a cell move names it: a code with no colon, so the move's rule reads one way. */
const cellIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,40}$/u;

export function isMovableCellId(cell: string) {
  return cellIdPattern.test(cell);
}

/**
 * How an operator's record of a cell move names it (`audit.cell_moved`), in the row's `rule`: the
 * cell before, the cell after, and the first checkpoint written under the cell after.
 */
export function cellMoveRule(from: string, to: string, seq: number) {
  return `cell:${from}:${to}:${String(seq)}`;
}

export interface CellMove {
  readonly from: string;
  readonly to: string;
  readonly seq: number;
}

/** The move a rule names, or nothing if it is not one. */
export function cellMoveOf(
  rule: string | null | undefined
): CellMove | undefined {
  const match = /^cell:([^:]+):([^:]+):(\d+)$/u.exec(rule ?? "");
  if (!match?.[1] || !match[2] || !match[3]) return undefined;
  const [from, to, seq] = [match[1], match[2], Number(match[3])];
  return isMovableCellId(from) &&
    isMovableCellId(to) &&
    from !== to &&
    Number.isSafeInteger(seq) &&
    seq > 1
    ? { from, to, seq }
    : undefined;
}

/** Every error a verify found, each once, in the order found: what its incident and row name. */
export function verifyErrorCodes(findings: readonly LedgerFinding[]) {
  return [
    ...new Set(
      findings
        .filter((finding) => finding.severity === "error")
        .map((finding) => finding.code)
    ),
  ];
}

/** A row's `rule` holds 128 characters, so a list longer than that ends with this. */
const moreCodes = "more";
const ruleLength = 128;

/**
 * The errors of a failed verify as its ledger row's `rule` holds them: each code, joined by a dot.
 * Should they not all fit, as many as do, then `more`, so nothing reads as the whole list that is
 * not.
 */
export function verifyErrorsRule(codes: readonly string[]) {
  const kept: string[] = [];
  for (const [index, code] of codes.entries()) {
    const room = index === codes.length - 1 ? 0 : moreCodes.length + 1;
    if ([...kept, code].join(".").length + room > ruleLength) {
      kept.push(moreCodes);
      break;
    }
    kept.push(code);
  }
  return kept.length === 0 ? undefined : kept.join(".");
}

/** What `verifyErrorsRule` wrote: the codes, and whether some did not fit. */
export function verifyErrorsOf(rule: string | null | undefined) {
  const parts = (rule ?? "").split(".").filter((part) => part !== "");
  const more = parts.at(-1) === moreCodes;
  return { codes: more ? parts.slice(0, -1) : parts, more };
}

/** Where a checkpoint is kept outside. It sorts by sequence, so a listing reads in order. */
export function anchorKeyFor(cell: string, seq: number) {
  return `checkpoints/${cell}/${String(seq).padStart(12, "0")}.json`;
}

/** Every copy under here is some cell's. A deployment reads the whole of it. See `verify`. */
export const anchorRoot = "checkpoints";

/** The cell and the sequence a key says it holds, or nothing if it is not one of ours. */
export function anchorKeyParts(key: string) {
  const match = /^checkpoints\/(.+)\/(\d+)\.json$/u.exec(key);
  return match?.[1] && match[2]
    ? { cell: match[1], seq: Number(match[2]) }
    : undefined;
}
