/**
 * The hourly signed checkpoint. It pins the head of every chain that moved since the last
 * one, chains to the checkpoint before it, and sends a copy somewhere the database's owner
 * cannot rewrite. Up to an hour of rows is unanchored at any moment, and that is the design's
 * stated limit.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lt,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  anchorKeyFor,
  anchorKeyParts,
  cellMoveOf,
  checkpointGenesis,
  checkpointHash,
  checkpointRoot,
  checkpointText,
} from "@core/audit/chain";
import type {
  CellMove,
  CheckpointBody,
  CheckpointLeaf,
} from "@core/audit/chain";
import type { AnchorPort } from "@core/ports/anchor";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  auditChainHeads,
  auditCheckpointAnchors,
  auditCheckpointHeads,
  auditCheckpoints,
  auditEvents,
} from "../../schema/audit";
import { sha256Hex, signCheckpoint } from "./keys";
import type { AuditKeyring } from "./keys";
import type { AuditDatabase } from "./ledger";

/** Serializes checkpoint writers, on any replica. Readers are not held up. */
const checkpointLockKey = 7_201_115;
/** Past this a checkpoint's own proof may be gone, and it says nothing about anyone. */
const retainMonths = 84;

const checkpointVersion = 2;

/** When one row of the chain in hand ends, as stamped on it. It is null past either end. */
function rowEnd(seq: SQL) {
  return sql<
    string | null
  >`(SELECT stamped.expires_at FROM audit_events stamped WHERE stamped.chain_id = ${auditChainHeads.chainId} AND stamped.seq = ${seq})`;
}

/** A raw subquery comes back as the driver's own text, and a leaf holds one exact form. */
function asInstant(value: string | null) {
  return value === null ? null : new Date(value).toISOString();
}

function retainUntil(at: number) {
  const date = new Date(at);
  date.setUTCMonth(date.getUTCMonth() + retainMonths);
  return date.toISOString();
}

export function bodyOfCheckpoint(
  row: typeof auditCheckpoints.$inferSelect
): CheckpointBody {
  return {
    version: row.version === 2 ? 2 : 1,
    cell: row.cell,
    seq: row.seq,
    at: row.at.toISOString(),
    prevHash: row.prevHash,
    root: row.merkleRoot,
    chainsChanged: row.chainsChanged,
    rowsTotal: row.rowsTotal,
    keyId: row.keyId,
  };
}

/** Exactly what leaves this deployment. An anchored copy is compared with this, byte for byte. */
export function anchorDocument(body: CheckpointBody, signature: string) {
  return JSON.stringify({ body, signature });
}

export interface WrittenCheckpoint {
  readonly seq: number;
  readonly chainsChanged: number;
  /** False when nothing outside has a copy yet. The next run tries again. */
  readonly anchored: boolean;
  readonly anchorFailure?: string | undefined;
  /**
   * The copies this run sent for checkpoints signed in an earlier run (decision OPH30): the first
   * and the last, and how many. Each is recorded as sent when it went, so its row says it went
   * late; undefined when every copy sent was this run's own.
   */
  readonly sentLate?:
    | {
        readonly fromSeq: number;
        readonly toSeq: number;
        readonly count: number;
      }
    | undefined;
}

/** The ledger row an operator writes for a copy outside that is gone for good (decision HKB2). */
export const anchorGapType = "audit.anchor_gap_recorded";

/** How that row names the checkpoint: its cell and sequence, in the row's `rule`. */
export function anchorGapRule(cell: string, seq: number) {
  return `anchor:${cell}:${String(seq)}`;
}

/** The checkpoints of this cell whose copy an operator has recorded as gone, by sequence. */
export async function recordedAnchorGaps<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  cell: string
): Promise<ReadonlySet<number>> {
  const rows = await database
    .select({ rule: auditEvents.rule })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.type, anchorGapType),
        eq(auditEvents.actorKind, "operator"),
        isNotNull(auditEvents.rule)
      )
    );
  const prefix = anchorGapRule(cell, 0).slice(0, -1);
  return new Set(
    rows.flatMap(({ rule }) =>
      rule?.startsWith(prefix) && /^\d+$/u.test(rule.slice(prefix.length))
        ? [Number(rule.slice(prefix.length))]
        : []
    )
  );
}

/**
 * The ledger row an operator writes when the deployment's cell changed between two checkpoints
 * (decision OPH1), as HKB2's gap is written: once, by `pnpm ctl audit cell-move`, and only on a
 * proof that the checkpoint under the new cell links to the one before it and both are signed.
 */
export const cellMoveType = "audit.cell_moved";

/** Every cell move an operator has recorded, as each row's `rule` names it. */
export async function recordedCellMoves<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>): Promise<readonly CellMove[]> {
  const rows = await database
    .select({ rule: auditEvents.rule })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.type, cellMoveType),
        eq(auditEvents.actorKind, "operator"),
        isNotNull(auditEvents.rule)
      )
    );
  return rows.flatMap(({ rule }) => {
    const move = cellMoveOf(rule);
    return move ? [move] : [];
  });
}

/**
 * The stores that keep a checkpoint's copy on this server's own disk, outside the database, with no
 * copy off the server (decision OPH29): a change or a loss inside the database shows, and the loss
 * of the server or a change by someone with root on it does not. The console says so beside every
 * copy sent there, as a note and not an error.
 */
export const onServerAnchorAdapters: ReadonlySet<string> = new Set([
  "server-disk",
]);

/** A copy sent this long after its checkpoint was signed was sent late (OPH30): past the next run. */
const anchorSentLateAfterMs = 60 * 60 * 1000;

/** What the console and AL9 say about the copies outside: which checkpoints have none, and since when. */
export interface AnchorStanding {
  readonly newest?: { readonly seq: number; readonly at: Date } | undefined;
  /** The newest checkpoint this database recorded as sent outside. */
  readonly lastSent?:
    | {
        readonly seq: number;
        readonly at: Date;
        readonly adapter: string;
        readonly sentAt: Date;
        /** That store is on this server: there is no copy off it (OPH29). */
        readonly onServerOnly: boolean;
      }
    | undefined;
  /**
   * The checkpoints whose copy went more than `anchorSentLateAfterMs` after they were signed, as
   * the rows that record each copy say (OPH30): the first and the last, and how many.
   */
  readonly sentLate?:
    | {
        readonly fromSeq: number;
        readonly toSeq: number;
        readonly count: number;
      }
    | undefined;
  /**
   * The newest checkpoints with no copy recorded outside, all of them after the last one sent:
   * the first and the last, how many, and when the first of them was signed, which is since when
   * nothing outside has held a new one. Undefined when the newest has its copy.
   */
  readonly unsent?:
    | {
        readonly fromSeq: number;
        readonly toSeq: number;
        readonly count: number;
        readonly since: Date;
      }
    | undefined;
}

export async function anchorStanding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>): Promise<AnchorStanding> {
  const [newest] = await database
    .select({ seq: auditCheckpoints.seq, at: auditCheckpoints.at })
    .from(auditCheckpoints)
    .orderBy(desc(auditCheckpoints.seq))
    .limit(1);
  if (!newest) return {};
  const [lastSent] = await database
    .select({
      seq: auditCheckpoints.seq,
      at: auditCheckpoints.at,
      adapter: auditCheckpointAnchors.adapter,
      sentAt: auditCheckpointAnchors.anchoredAt,
    })
    .from(auditCheckpoints)
    .innerJoin(
      auditCheckpointAnchors,
      eq(auditCheckpoints.seq, auditCheckpointAnchors.checkpointSeq)
    )
    .orderBy(desc(auditCheckpoints.seq))
    .limit(1);
  const [late] = await database
    .select({
      fromSeq: sql<string | null>`min(${auditCheckpoints.seq})`,
      toSeq: sql<string | null>`max(${auditCheckpoints.seq})`,
      count: sql<string>`count(*)`,
    })
    .from(auditCheckpoints)
    .innerJoin(
      auditCheckpointAnchors,
      eq(auditCheckpoints.seq, auditCheckpointAnchors.checkpointSeq)
    )
    .where(
      sql`${auditCheckpointAnchors.anchoredAt} > ${auditCheckpoints.at} + make_interval(secs => ${anchorSentLateAfterMs / 1000})`
    );
  const sentLate =
    late && Number(late.count) > 0
      ? {
          fromSeq: Number(late.fromSeq),
          toSeq: Number(late.toSeq),
          count: Number(late.count),
        }
      : undefined;
  const sent = lastSent
    ? {
        ...lastSent,
        onServerOnly: onServerAnchorAdapters.has(lastSent.adapter),
      }
    : undefined;
  if (sent?.seq === newest.seq) return { newest, lastSent: sent, sentLate };
  const after = gt(auditCheckpoints.seq, lastSent?.seq ?? 0);
  const [first] = await database
    .select({ seq: auditCheckpoints.seq, at: auditCheckpoints.at })
    .from(auditCheckpoints)
    .where(after)
    .orderBy(asc(auditCheckpoints.seq))
    .limit(1);
  const [counted] = await database
    .select({ count: sql<string>`count(*)` })
    .from(auditCheckpoints)
    .where(after);
  return {
    newest,
    lastSent: sent,
    sentLate,
    unsent: first
      ? {
          fromSeq: first.seq,
          toSeq: newest.seq,
          count: Number(counted?.count ?? 0),
          since: first.at,
        }
      : undefined,
  };
}

/** How many of the newest copies sent before one are looked for, so one lost copy stops nothing. */
const storeEvidence = 24;

/**
 * Whether the store in hand is the one this ledger's copies are in: it holds, byte for byte, the
 * copy of one of the newest checkpoints before this one that were sent out (decision HKB2). The
 * local store's folder is resolved from the process's own directory when `AUDIT_ANCHOR_DIR` is
 * unset, so a second server on the same database, started from another tree, once ran the hourly
 * job and put checkpoint 65's copy in its own folder, which went when that tree did. A store that
 * fails this is not written to and no copy is recorded, so the process with the right store sends
 * it on its next run. Any one of the last day's copies sent to the same kind of store will do, so
 * a copy lost since cannot stop the next one going out, and an older store holding some other
 * ledger's copies matches none.
 */
async function sameStore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly row: typeof auditCheckpoints.$inferSelect;
    readonly anchor: AnchorChoice;
    readonly ctl: Ctl;
  }
) {
  const { row, anchor, ctl } = input;
  const sent = await database
    .select({ row: auditCheckpoints })
    .from(auditCheckpoints)
    .innerJoin(
      auditCheckpointAnchors,
      eq(auditCheckpoints.seq, auditCheckpointAnchors.checkpointSeq)
    )
    .where(
      and(
        lt(auditCheckpoints.seq, row.seq),
        eq(auditCheckpointAnchors.adapter, anchor.adapter)
      )
    )
    .orderBy(desc(auditCheckpoints.seq))
    .limit(storeEvidence);
  // The first copy this ledger sends to a kind of store has nothing before it to hold it to, so
  // moving to another kind (a folder to a bucket) sends as before.
  if (sent.length === 0) return true;
  /* oxlint-disable eslint/no-await-in-loop -- Newest first, and the first that matches ends it. */
  for (const { row: before } of sent) {
    const copy = await anchor.port.get(
      anchorKeyFor(before.cell, before.seq),
      ctl
    );
    if (
      copy !== undefined &&
      new TextDecoder().decode(copy) ===
        anchorDocument(bodyOfCheckpoint(before), before.signature)
    ) {
      return true;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return false;
}

/**
 * Puts a checkpoint's copy, or finds it already there (decision HKV2). The put and the row that
 * records it are two writes, so a process that stops between them (a crash, a restart, a database
 * restored to before the row, or the bucket's own check after a write timing out) leaves a copy
 * the database never recorded, and the store refuses that key for good. Without this every later
 * checkpoint waited behind it, unanchored, for ever. A copy that is this checkpoint's, byte for
 * byte, is the copy sent then, so it is recorded; any other bytes under the key are not, and are
 * refused as `anchor.mismatch` with nothing recorded.
 */
async function putOrFindSent(
  port: AnchorPort,
  input: {
    readonly key: string;
    readonly document: Uint8Array;
    readonly retainUntil: string;
    readonly ctl: Ctl;
  }
): Promise<{
  readonly key: string;
  readonly lockedUntil?: string | undefined;
}> {
  const { key, document, ctl } = input;
  try {
    return await port.put(
      key,
      document,
      { retainUntil: input.retainUntil },
      ctl
    );
  } catch (cause) {
    if (
      !(cause instanceof PortError) ||
      cause.code !== "anchor.already_there"
    ) {
      throw cause;
    }
    const there = await port.get(key, ctl);
    if (
      there === undefined ||
      new TextDecoder().decode(there) !== new TextDecoder().decode(document)
    ) {
      throw new PortError(
        "anchor.mismatch",
        "The store holds other bytes under this checkpoint's key, so it is not this checkpoint's copy.",
        { cause }
      );
    }
    // What the store promised at the first put is not known here, so nothing is claimed.
    return { key };
  }
}

/** Each checkpoint with no copy outside, oldest first, so a gap closes in order. */
async function anchorWhatIsMissing<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly anchor: AnchorChoice | undefined;
    readonly ctl: Ctl;
    readonly now: () => number;
    /** This run's own checkpoint, whose copy is on time. */
    readonly written: number;
    /** Each earlier checkpoint whose copy this run sent, as it goes, so a stop keeps what went. */
    readonly late: number[];
  }
) {
  const { anchor, ctl, late } = input;
  if (!anchor) return;
  const missing = await database
    .select({ row: auditCheckpoints })
    .from(auditCheckpoints)
    .leftJoin(
      auditCheckpointAnchors,
      eq(auditCheckpoints.seq, auditCheckpointAnchors.checkpointSeq)
    )
    .where(sql`${auditCheckpointAnchors.checkpointSeq} IS NULL`)
    .orderBy(asc(auditCheckpoints.seq))
    .limit(200);
  /* oxlint-disable eslint/no-await-in-loop -- Oldest first: one that fails stops the rest. */
  for (const { row } of missing) {
    if (!(await sameStore(database, { row, anchor, ctl }))) {
      throw new PortError(
        "anchor.wrong_store",
        "This store holds none of this ledger's latest copies, so it is not this ledger's store."
      );
    }
    const key = anchorKeyFor(row.cell, row.seq);
    const document = new TextEncoder().encode(
      anchorDocument(bodyOfCheckpoint(row), row.signature)
    );
    const receipt = await putOrFindSent(anchor.port, {
      key,
      document,
      retainUntil: retainUntil(input.now()),
      ctl,
    });
    await database
      .insert(auditCheckpointAnchors)
      .values({
        checkpointSeq: row.seq,
        adapter: anchor.adapter,
        key: receipt.key,
        lockedUntil: receipt.lockedUntil ? new Date(receipt.lockedUntil) : null,
      })
      .onConflictDoNothing({ target: auditCheckpointAnchors.checkpointSeq });
    if (row.seq !== input.written) late.push(row.seq);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

function lateRange(late: readonly number[]) {
  const [first] = late;
  const last = late.at(-1);
  return first === undefined || last === undefined
    ? undefined
    : { fromSeq: first, toSeq: last, count: late.length };
}

/** The ledger row an operator writes when copies kept elsewhere are copied into this store (OPH31). */
export const anchorImportType = "audit.anchor_copies_imported";

/** What became of each copy handed to `importAnchorCopies`, by its key. */
export interface ImportedCopies {
  /** Copied in, byte for byte, by sequence. */
  readonly copied: readonly number[];
  /** The store held this checkpoint's copy already, the same bytes. */
  readonly alreadyThere: readonly number[];
  /** Not copied, each with why: nothing about it is taken on trust. */
  readonly refused: readonly { readonly key: string; readonly code: string }[];
}

/**
 * Copies of checkpoints that were sent to another store, put in this one byte for byte (decision
 * OPH31): checkpoints 1 to 362 of an earlier ledger, sent under cell us-1 to a folder on a
 * developer's machine, before this server's own store existed. Each one goes in only if it is a key of
 * ours, its checkpoint is in this database under the cell its key names, this database recorded
 * its copy as sent then, and its bytes are exactly that checkpoint's copy; the store refuses a key
 * written twice, and other bytes there already are refused as `anchor.mismatch`. So nothing comes
 * in that the database does not already say, and nothing here is recorded as sent: the row that
 * says when each was sent stays as it was. `audit verify` then reads each copy as it reads any.
 */
export async function importAnchorCopies<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly anchor: AnchorChoice;
    readonly copies: ReadonlyMap<string, Uint8Array>;
    readonly ctl: Ctl;
  }
): Promise<ImportedCopies> {
  const copied: number[] = [];
  const alreadyThere: number[] = [];
  const refused: { key: string; code: string }[] = [];
  const keys = [...input.copies.keys()].toSorted();
  const wanted = keys.flatMap((key) => {
    const parts = anchorKeyParts(key);
    return parts && anchorKeyFor(parts.cell, parts.seq) === key
      ? [parts.seq]
      : [];
  });
  const rows = new Map(
    (wanted.length === 0
      ? []
      : await database
          .select({ row: auditCheckpoints, sent: auditCheckpointAnchors })
          .from(auditCheckpoints)
          .leftJoin(
            auditCheckpointAnchors,
            eq(auditCheckpoints.seq, auditCheckpointAnchors.checkpointSeq)
          )
          .where(inArray(auditCheckpoints.seq, wanted))
    ).map((found) => [found.row.seq, found])
  );
  /* oxlint-disable eslint/no-await-in-loop -- One file at a time, in order. */
  for (const key of keys) {
    const parts = anchorKeyParts(key);
    const found = parts ? rows.get(parts.seq) : undefined;
    const bytes = input.copies.get(key);
    if (!parts || !bytes || anchorKeyFor(parts.cell, parts.seq) !== key) {
      refused.push({ key, code: "not_a_checkpoint_key" });
    } else if (found?.row.cell !== parts.cell) {
      refused.push({ key, code: "no_such_checkpoint" });
    } else if (!found.sent) {
      // The hourly job sends it, and records it as sent then.
      refused.push({ key, code: "never_recorded_as_sent" });
    } else if (
      new TextDecoder().decode(bytes) !==
      anchorDocument(bodyOfCheckpoint(found.row), found.row.signature)
    ) {
      refused.push({ key, code: "copy_differs" });
    } else {
      try {
        const there = await input.anchor.port.get(key, input.ctl);
        if (there !== undefined) {
          if (Buffer.from(there).equals(Buffer.from(bytes))) {
            alreadyThere.push(parts.seq);
          } else {
            refused.push({ key, code: "anchor.mismatch" });
          }
          continue;
        }
        await putOrFindSent(input.anchor.port, {
          key,
          document: bytes,
          retainUntil: retainUntil(found.row.at.getTime()),
          ctl: input.ctl,
        });
        copied.push(parts.seq);
      } catch (cause) {
        refused.push({
          key,
          code: cause instanceof PortError ? cause.code : "anchor.write_failed",
        });
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { copied, alreadyThere, refused };
}

export interface AnchorChoice {
  readonly adapter: string;
  readonly port: AnchorPort;
}

/**
 * Pins every chain that moved, signs that, stores it, and then sends it out. The copy goes
 * after the commit, so a store that is down costs an unanchored checkpoint, which the next
 * run sends, and not a checkpoint.
 */
export async function writeCheckpoint<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly keyring: AuditKeyring;
    readonly anchor: AnchorChoice | undefined;
    readonly cell: string;
    readonly now: () => number;
    readonly ctl: Ctl;
  }
): Promise<WrittenCheckpoint> {
  const { keyring, cell, now } = input;
  const keyId = keyring.keyId;
  if (!keyring.signingKey || !keyId) {
    throw new Error("No signing key is available here.");
  }
  const written = await database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${checkpointLockKey})`
    );
    const [previous] = await transaction
      .select()
      .from(auditCheckpoints)
      .orderBy(desc(auditCheckpoints.seq))
      .limit(1);
    const prevHash = previous
      ? checkpointHash(bodyOfCheckpoint(previous), sha256Hex)
      : checkpointGenesis(cell, sha256Hex);
    const pinned = transaction
      .select({
        chainId: auditCheckpointHeads.chainId,
        headSeq: sql<number>`max(${auditCheckpointHeads.headSeq})`.as(
          "pinned_seq"
        ),
        floorSeq: sql<number>`max(${auditCheckpointHeads.floorSeq})`.as(
          "pinned_floor"
        ),
      })
      .from(auditCheckpointHeads)
      .groupBy(auditCheckpointHeads.chainId)
      .as("pinned");
    // One statement, so the count and the leaves are the same moment. A row written between
    // two statements would be in one and not the other, and the two have to add up.
    const moved = await transaction
      .select({
        head: auditChainHeads,
        headExpiresAt: rowEnd(sql`${auditChainHeads.headSeq}`),
        frontExpiresAt: rowEnd(sql`${auditChainHeads.floorSeq} + 1`),
        rowsTotal: sql<string>`(SELECT COALESCE(sum(every.head_seq - every.floor_seq), 0) FROM audit_chain_heads every)`,
      })
      .from(auditChainHeads)
      .leftJoin(pinned, eq(pinned.chainId, auditChainHeads.chainId))
      .where(
        sql`(${auditChainHeads.headSeq} > COALESCE(${pinned.headSeq}, 0) OR ${auditChainHeads.floorSeq} > COALESCE(${pinned.floorSeq}, 0)) AND ${auditChainHeads.headAt} IS NOT NULL`
      );
    const leaves: CheckpointLeaf[] = moved.flatMap(
      ({ head, headExpiresAt, frontExpiresAt }) =>
        head.headAt
          ? [
              {
                chainId: head.chainId,
                tier: head.tier,
                headSeq: head.headSeq,
                headHash: head.headHash,
                headAt: head.headAt.toISOString(),
                headExpiresAt: asInstant(headExpiresAt),
                floorSeq: head.floorSeq,
                floorHash: head.floorHash,
                frontExpiresAt: asInstant(frontExpiresAt),
              },
            ]
          : []
    );
    const seq = (previous?.seq ?? 0) + 1;
    const at = new Date(now());
    const body: CheckpointBody = {
      version: checkpointVersion,
      cell,
      seq,
      at: at.toISOString(),
      prevHash,
      root: checkpointRoot(leaves, sha256Hex),
      chainsChanged: leaves.length,
      // With nothing moved it is what it was, and nothing has to be read to know that.
      rowsTotal: Number(moved[0]?.rowsTotal ?? previous?.rowsTotal ?? 0),
      keyId,
    };
    const signature = signCheckpoint(keyring, checkpointText(body));
    await transaction.insert(auditCheckpoints).values({
      seq,
      version: checkpointVersion,
      at,
      cell,
      prevHash,
      merkleRoot: body.root,
      chainsChanged: body.chainsChanged,
      rowsTotal: body.rowsTotal,
      keyId,
      signature,
    });
    if (leaves.length > 0) {
      await transaction.insert(auditCheckpointHeads).values(
        leaves.map((leaf) => ({
          checkpointSeq: seq,
          chainId: leaf.chainId,
          tier: leaf.tier,
          headSeq: leaf.headSeq,
          headHash: leaf.headHash,
          headAt: new Date(leaf.headAt),
          headExpiresAt: leaf.headExpiresAt
            ? new Date(leaf.headExpiresAt)
            : null,
          floorSeq: leaf.floorSeq,
          floorHash: leaf.floorHash,
          frontExpiresAt: leaf.frontExpiresAt
            ? new Date(leaf.frontExpiresAt)
            : null,
        }))
      );
    }
    return { seq, chainsChanged: leaves.length };
  });

  const late: number[] = [];
  try {
    await anchorWhatIsMissing(database, {
      ...input,
      written: written.seq,
      late,
    });
    return {
      ...written,
      anchored: input.anchor !== undefined,
      sentLate: lateRange(late),
    };
  } catch (cause) {
    return {
      ...written,
      anchored: false,
      sentLate: lateRange(late),
      anchorFailure:
        cause instanceof Error && "code" in cause
          ? String(cause.code)
          : "anchor.failed",
    };
  }
}

/** How old the newest checkpoint is, for an alert. Undefined when there has never been one. */
export async function newestCheckpointAgeSeconds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const [newest] = await database
    .select({ at: auditCheckpoints.at })
    .from(auditCheckpoints)
    .orderBy(desc(auditCheckpoints.seq))
    .limit(1);
  return newest ? (now - newest.at.getTime()) / 1000 : undefined;
}
