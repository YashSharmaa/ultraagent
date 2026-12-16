/**
 * `pnpm ctl audit`, `trace`, `provenance`, `slo`, `cost` and `crisis-report`. What these print
 * is names, codes, counts and keyed hashes, because nothing they read holds anything else.
 * Reading the ledger or a trace is itself on the ledger. What `crisis-report` prints is counts
 * for reports that counsel has to confirm: research readings, not legal advice.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative as relativePath, sep } from "node:path";
import { and, asc, eq, gte, lte } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { createLedgerJobs } from "@compose/ledger-jobs";
import { createComposition } from "@compose/stack";
import {
  anchorKeyFor,
  anchorRoot,
  cellMoveRule,
  checkpointHash,
  checkpointText,
  isMovableCellId,
} from "@core/audit/chain";
import { configChangeEvents } from "@core/audit/config";
import type { AuditEventInput } from "@core/audit/events";
import { telemetryRetention } from "@core/audit/retention";
import { policyVersionOf } from "@core/control-plane/version";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import {
  crisisReport,
  crisisStateKey,
  unknownCrisisState,
} from "@core/telemetry/crisis";
import {
  certificateShown,
  certifyTarget,
  sloTargets,
  targetMissed,
  targetVerdict,
} from "@core/telemetry/slo";
import { describeSpend } from "@core/telemetry/spend";
import { isPopulation, viewPopulations } from "@core/telemetry/population";
import { quantileFloors } from "@core/telemetry/histogram";
import {
  auditCheckpointAnchors,
  auditCheckpoints,
  auditEvents,
} from "@db/schema/audit";
import {
  anchorDocument,
  anchorGapRule,
  anchorGapType,
  anchorImportType,
  bodyOfCheckpoint,
  cellMoveType,
  importAnchorCopies,
  onServerAnchorAdapters,
  recordedAnchorGaps,
  recordedCellMoves,
} from "@db/services/audit/checkpoint";
import { ledgerQueries } from "@db/services/audit/jobs";
import {
  checkpointSignatureValid,
  readAuditKeyring,
  rotatingRef,
  sha256Hex,
  signCheckpoint,
} from "@db/services/audit/keys";
import { successorVouches } from "@db/services/audit/verify";
import {
  appendAuditEvent,
  listAuditEventsForTrace,
  scheduleSubjectKeyDestruction,
} from "@db/services/audit/ledger";
import { releaseLegalHold, setLegalHold } from "@db/services/audit/retention";
import { listControlPlaneOverrides } from "@db/services/control-plane";
import type {
  ControlPlaneDatabase,
  OverrideAfterWrite,
} from "@db/services/control-plane";
import {
  aliasesFor,
  costBreakdown,
  costByTurn,
  costGroupings,
  isCostGrouping,
  isTurnPopulation,
  turnPopulations,
} from "@db/services/observability/cost";
import {
  crisisCountsForYear,
  readCrisisCountReview,
  recordCrisisCountReview,
  findTraceId,
  metricSample,
  sloHourBlocks,
  readProvenance,
  readTraceTimeline,
  writeMetricPoints,
  writeSpans,
} from "@db/services/telemetry";
import { traceOwner } from "@db/services/observability/traces";
import { portalFunnel } from "@db/services/portal-funnel";
import { funnelLines, funnelSteps } from "@core/portal/funnel";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";

export interface LedgerContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly file: ControlPlane;
  readonly registry: readonly AnyAdapterDefinition[];
  readonly readEnv: (name: string) => string | undefined;
  readonly production: boolean;
  readonly actor: string;
  readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
  readonly now: () => number;
  readonly fetch?: typeof fetch;
}

export interface LedgerOptions {
  readonly json: boolean;
  readonly market?: string | undefined;
  readonly since?: string | undefined;
  readonly until?: string | undefined;
  readonly out?: string | undefined;
  readonly by?: string | undefined;
  readonly state?: string | undefined;
  readonly year?: string | undefined;
  readonly last?: string | undefined;
  readonly subject?: string | undefined;
  readonly reason?: string | undefined;
  readonly reviewedBy?: string | undefined;
  readonly port?: string | undefined;
  readonly kind?: string | undefined;
  readonly adapter?: string | undefined;
  readonly population?: string | undefined;
  readonly from?: string | undefined;
}

const dayMs = 24 * 60 * 60 * 1000;

export function requireDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>) {
  if (!context.database) {
    throw new RefusedError(
      "The ledger is in the database, and no database is configured. Set DATABASE_URL."
    );
  }
  return context.database;
}

/** `24h`, `30d`, or a date. */
export function sinceFrom(
  raw: string | undefined,
  fallback: string,
  now: number
) {
  const given = raw ?? fallback;
  const relative = /^(\d+)([hd])$/u.exec(given);
  if (relative) {
    const count = Number(relative[1]);
    return new Date(
      now - count * (relative[2] === "h" ? 60 * 60 * 1000 : dayMs)
    );
  }
  const parsed = Date.parse(given);
  if (Number.isNaN(parsed)) {
    throw new UsageError(`"${given}" is not a time. Try 24h, 30d or a date.`);
  }
  return new Date(parsed);
}

function jobsFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>) {
  const database = requireDatabase(context);
  const { keyring, issues } = readAuditKeyring(
    context.readEnv,
    context.production
  );
  const composition = createComposition({
    file: context.file,
    registry: context.registry,
    readEnv: context.readEnv,
    production: context.production,
    now: context.now,
    fetch: context.fetch,
    whenUnreadable: "show-what-is-readable",
    readDbOverrides: () => listControlPlaneOverrides(database),
    onObservabilityError: context.printError,
    ledgerWriter: {
      append: async (event) => {
        await appendAuditEvent(database, event, { keyring, now: context.now });
      },
      forgetSubject: async (subject, at) => {
        await scheduleSubjectKeyDestruction(database, {
          subjectHash: subject,
          destroyAt: at,
        });
      },
      traceRef: (kind, value) =>
        keyring ? rotatingRef(keyring, kind, value, context.now()) : undefined,
    },
    // A job run from here says what it did in the same place as one run from a schedule.
    telemetrySink: {
      writeSpans: (spans) => writeSpans(database, spans),
      writeMetrics: (points) => writeMetricPoints(database, points),
    },
  });
  const jobs = createLedgerJobs({
    queries: ledgerQueries(database),
    composition,
    keyring,
    production: context.production,
    now: context.now,
    declarations: context.registry,
  });
  return { database, composition, jobs, keyring, keyIssues: issues };
}

/**
 * A view of counts or money is on the ledger before it is read (decision OV15, as O3 holds for
 * `/ops`): when the row cannot be written, nothing is read, and ctl says so.
 */
export async function readOnTheLedger<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, view: string, reasonCode?: string) {
  const { composition } = jobsFor(context);
  try {
    await composition.ledger.require({
      type: "operator.audit_read",
      actor: { kind: "operator", id: context.actor },
      rule: `view:${view}`,
      reasonCode,
    });
  } catch {
    throw new RefusedError(
      "This read could not be put on the ledger first, so nothing was read."
    );
  } finally {
    await composition.flushObservability();
  }
}

/** One operator's entry on the ledger, such as a fixed cost. Refused if it cannot be written. */
export async function writeOnTheLedger<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  event: Omit<AuditEventInput, "actor">
) {
  const { composition } = jobsFor(context);
  try {
    await composition.ledger.require({
      ...event,
      actor: { kind: "operator", id: context.actor },
    });
  } finally {
    await composition.flushObservability();
  }
}

/** Reading the ledger is on the ledger. A read that could not be logged is said out loud. */
async function noteRead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  composition: ReturnType<typeof createComposition>,
  type: "operator.audit_read" | "operator.trace_read",
  traceId?: string,
  subject?: string
) {
  // The person whose trace it is, so the read is on their own record (finding 255).
  await composition.ledger.record({
    type,
    actor: { kind: "operator", id: context.actor },
    traceId,
    subject,
  });
}

// audit verify --------------------------------------------------------------------------

export async function runAuditVerify<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: LedgerOptions) {
  const { jobs, composition, keyring, keyIssues } = jobsFor(context);
  for (const issue of keyIssues) context.printError(issue);
  if (!keyring?.verifyKey) {
    context.printError(
      "No verify key is available, so no checkpoint's signature can pass."
    );
  }
  const anchor = await composition.anchor();
  context.print(
    anchor
      ? `reading checkpoints against: ${anchor.adapter}${onServerAnchorAdapters.has(anchor.adapter) ? " (kept on this server, outside the database; no copy off the server)" : ""}`
      : "no anchor can serve this deployment, so nothing outside can be compared"
  );
  const result = await refusedIfUnreachable(
    jobs.verify({
      lastCheckpoints:
        options.last === undefined ? 1_000_000 : Number(options.last),
    })
  );
  await composition.flushObservability();
  if (options.json) {
    context.print(JSON.stringify(result, null, 2));
  } else {
    context.print(
      `${String(result.chains)} chains, ${String(result.rows)} rows, ${String(result.checkpoints)} checkpoints`
    );
    for (const finding of result.findings) {
      const line = `${finding.severity}: ${finding.code} chain=${finding.chainId ?? "-"} seq=${String(finding.seq ?? "-")} checkpoint=${String(finding.checkpoint ?? "-")}`;
      if (finding.severity === "error") context.printError(line);
      else context.print(line);
    }
    context.print(result.ok ? "ok" : "failed");
  }
  if (!result.ok) throw new RefusedError("");
}

export async function runAuditCheckpoint<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>) {
  const { jobs, composition } = jobsFor(context);
  const written = await refusedIfUnreachable(jobs.checkpoint());
  await composition.flushObservability();
  context.print(
    `checkpoint ${String(written.seq)}: ${String(written.chainsChanged)} chains moved, ${written.anchored ? "anchored" : `not anchored (${written.anchorFailure ?? "no anchor"})`}`
  );
}

/** A code, as a ledger row holds one: no spaces and nothing anyone wrote. */
const ledgerCode = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;

/**
 * `audit anchor-gap <checkpoint> --by <who> --reason <code>`: an operator's record, on the
 * ledger, that one checkpoint's copy outside is gone and why (decision HKB2). A copy written now
 * would say nothing about then, and a store that takes it would read as whole, so none is
 * written. It records only what can be proven without the copy: the checkpoint's own signature
 * holds, the next checkpoint links to its hash, and that one's copy outside is there, byte for
 * byte. From then on `audit verify` names the checkpoint as a warning every time, and fails again
 * if any of that stops holding.
 */
export async function runAuditAnchorGap<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  argument: string | undefined,
  options: LedgerOptions
) {
  const seq = Number(argument);
  if (!argument || !Number.isSafeInteger(seq) || seq < 1) {
    throw new UsageError("audit anchor-gap takes a checkpoint's number.");
  }
  if (!options.by?.trim()) {
    throw new UsageError(
      'audit anchor-gap needs --by "<who is recording it>".'
    );
  }
  if (!options.reason || !ledgerCode.test(options.reason)) {
    throw new UsageError(
      "--reason takes a code, with no spaces, such as anchor_in_another_store."
    );
  }
  const { database, composition, keyring } = jobsFor(context);
  try {
    const anchor = await composition.anchor();
    if (!anchor) {
      throw new RefusedError(
        "No anchor can serve this deployment, so nothing outside can be read."
      );
    }
    const ctl = { market: "deployment", signal: AbortSignal.timeout(60_000) };
    const [row, next] = await database
      .select()
      .from(auditCheckpoints)
      .where(
        and(gte(auditCheckpoints.seq, seq), lte(auditCheckpoints.seq, seq + 1))
      )
      .orderBy(asc(auditCheckpoints.seq));
    if (row?.seq !== seq) {
      throw new RefusedError(`There is no checkpoint ${String(seq)} here.`);
    }
    if (
      !keyring?.verifyKey ||
      !checkpointSignatureValid(
        keyring,
        checkpointText(bodyOfCheckpoint(row)),
        row.signature
      )
    ) {
      throw new RefusedError(
        `Checkpoint ${String(seq)}'s signature does not hold with this verify key, so nothing is recorded.`
      );
    }
    // Under the cell signed into it, which is where its copy was sent (decision OPH1).
    const { cell } = row;
    const key = anchorKeyFor(cell, seq);
    const copy = await anchor.port.get(key, ctl);
    if (copy !== undefined) {
      throw new RefusedError(
        new TextDecoder().decode(copy) ===
          anchorDocument(bodyOfCheckpoint(row), row.signature)
          ? `Checkpoint ${String(seq)}'s copy is in ${anchor.adapter}, and matches: nothing is missing.`
          : `Checkpoint ${String(seq)}'s copy in ${anchor.adapter} does not match it. That is not a gap, and nothing is recorded.`
      );
    }
    if ((await recordedAnchorGaps(database, cell)).has(seq)) {
      throw new RefusedError(
        `Checkpoint ${String(seq)}'s gap is on the ledger already.`
      );
    }
    const anchoredKeys = new Set(await anchor.port.list(anchorRoot, ctl));
    if (
      !(await successorVouches(row, next, {
        anchor: anchor.port,
        anchoredKeys,
        ctl,
      }))
    ) {
      throw new RefusedError(
        `Nothing outside holds checkpoint ${String(seq)}: checkpoint ${String(seq + 1)} is not here, does not link to it, or has no matching copy in ${anchor.adapter}. Nothing is recorded.`
      );
    }
    const [sent] = await database
      .select()
      .from(auditCheckpointAnchors)
      .where(eq(auditCheckpointAnchors.checkpointSeq, seq));
    context.print(
      `checkpoint ${String(seq)}, signed ${row.at.toISOString()}: its signature holds`
    );
    context.print(
      sent
        ? `missing: ${sent.key} in ${anchor.adapter}, which this database recorded as sent to ${sent.adapter} at ${sent.anchoredAt.toISOString()}`
        : `missing: ${key} in ${anchor.adapter}, which this database never recorded as sent`
    );
    context.print(
      `held by: checkpoint ${String(seq + 1)}, signed ${next?.at.toISOString() ?? "-"}, whose copy in ${anchor.adapter} matches and links to checkpoint ${String(seq)}'s hash`
    );
    await composition.ledger.require({
      type: anchorGapType,
      actor: { kind: "operator", id: options.by.trim() },
      rule: anchorGapRule(cell, seq),
      adapter: anchor.adapter,
      reasonCode: options.reason,
      itemCount: 1,
      dedupeKey: anchorGapRule(cell, seq),
    });
    context.print(
      `recorded on the ledger (${anchorGapType}, ${anchorGapRule(cell, seq)}, reason ${options.reason}). audit verify names it as a warning from now on.`
    );
  } finally {
    await composition.flushObservability();
  }
}

/**
 * `audit cell-move <checkpoint> --by <who> --reason <code>`: an operator's record, on the ledger,
 * that this deployment's cell changed between that checkpoint and the one before it (decision
 * OPH1), as HKB2 records a gap. A cell is signed into every checkpoint, so none is written over:
 * the move is recorded beside them, and only on a proof that needs nothing outside. That
 * checkpoint is under this deployment's cell, the one before it is under another, it links to that
 * one's hash, and both signatures hold with this verify key. From then on `audit verify` reads the
 * older checkpoints under the cell they were signed in, and a change of cell with no record fails.
 */
export async function runAuditCellMove<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  argument: string | undefined,
  options: LedgerOptions
) {
  const seq = Number(argument);
  if (!argument || !Number.isSafeInteger(seq) || seq < 1) {
    throw new UsageError("audit cell-move takes a checkpoint's number.");
  }
  if (!options.by?.trim()) {
    throw new UsageError('audit cell-move needs --by "<who is recording it>".');
  }
  if (!options.reason || !ledgerCode.test(options.reason)) {
    throw new UsageError(
      "--reason takes a code, with no spaces, such as host_moved_to_au."
    );
  }
  if (seq === 1) {
    throw new RefusedError(
      "Checkpoint 1 has nothing before it, so no cell moved there. Nothing is recorded."
    );
  }
  const { database, composition, keyring } = jobsFor(context);
  try {
    const { plane } = await composition.source.effective();
    const cell = plane.cell.id;
    const [before, row] = await database
      .select()
      .from(auditCheckpoints)
      .where(
        and(gte(auditCheckpoints.seq, seq - 1), lte(auditCheckpoints.seq, seq))
      )
      .orderBy(asc(auditCheckpoints.seq));
    if (row?.seq !== seq || before?.seq !== seq - 1) {
      throw new RefusedError(
        `Checkpoints ${String(seq - 1)} and ${String(seq)} are not both here, so nothing is recorded.`
      );
    }
    if (row.cell !== cell) {
      throw new RefusedError(
        `Checkpoint ${String(seq)} is under cell ${row.cell}, and this deployment's cell is ${cell}: a move is recorded where it arrived, from there. Nothing is recorded.`
      );
    }
    if (before.cell === row.cell) {
      throw new RefusedError(
        `Checkpoints ${String(seq - 1)} and ${String(seq)} are both under cell ${cell}, so no cell moved there. Nothing is recorded.`
      );
    }
    if (!isMovableCellId(before.cell) || !isMovableCellId(row.cell)) {
      throw new RefusedError(
        "A cell's id here is not a plain code, so a move's record could not name it one way. Nothing is recorded."
      );
    }
    if (row.prevHash !== checkpointHash(bodyOfCheckpoint(before), sha256Hex)) {
      throw new RefusedError(
        `Checkpoint ${String(seq)} does not link to checkpoint ${String(seq - 1)}'s hash, so this is not a move but a break. Nothing is recorded.`
      );
    }
    for (const signed of [before, row]) {
      if (
        !keyring?.verifyKey ||
        !checkpointSignatureValid(
          keyring,
          checkpointText(bodyOfCheckpoint(signed)),
          signed.signature
        )
      ) {
        throw new RefusedError(
          `Checkpoint ${String(signed.seq)}'s signature does not hold with this verify key, so nothing is recorded.`
        );
      }
    }
    const rule = cellMoveRule(before.cell, row.cell, seq);
    if (
      (await recordedCellMoves(database)).some(
        (move) => cellMoveRule(move.from, move.to, move.seq) === rule
      )
    ) {
      throw new RefusedError(
        `The move to cell ${cell} at checkpoint ${String(seq)} is on the ledger already.`
      );
    }
    context.print(
      `checkpoint ${String(seq - 1)}, signed ${before.at.toISOString()} under cell ${before.cell}: its signature holds`
    );
    context.print(
      `checkpoint ${String(seq)}, signed ${row.at.toISOString()} under cell ${row.cell}: its signature holds, and it links to checkpoint ${String(seq - 1)}'s hash`
    );
    await composition.ledger.require({
      type: cellMoveType,
      actor: { kind: "operator", id: options.by.trim() },
      rule,
      reasonCode: options.reason,
      itemCount: 1,
      dedupeKey: rule,
    });
    context.print(
      `recorded on the ledger (${cellMoveType}, ${rule}, reason ${options.reason}). audit verify reads checkpoints 1 to ${String(seq - 1)} under cell ${before.cell} from now on.`
    );
  } finally {
    await composition.flushObservability();
  }
}

/** How many checkpoints, and the first and last, for a line ctl prints. */
function seqRange(seqs: readonly number[]) {
  return seqs.length === 0
    ? "none"
    : `${String(seqs.length)} (${String(seqs[0])} to ${String(seqs.at(-1))})`;
}

/** A checkpoint's copy is a few hundred bytes. A file far past that is no copy of ours. */
const importedCopyMaxBytes = 64 * 1024;

/** Every regular file under `<folder>/checkpoints`, by its key in the store. Links are refused. */
async function copiesIn(folder: string) {
  const under = join(folder, "checkpoints");
  const names = await readdir(under, { recursive: true }).catch(
    (cause: unknown) => {
      if (
        cause instanceof Error &&
        "code" in cause &&
        cause.code === "ENOENT"
      ) {
        throw new RefusedError(
          `${folder} holds no checkpoints folder, so there is nothing to copy in.`
        );
      }
      throw cause;
    }
  );
  const copies = new Map<string, Uint8Array>();
  const skipped: string[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A few hundred small files, one at a time. */
  for (const name of names.toSorted()) {
    const path = join(under, name);
    const key = relativePath(folder, path).split(sep).join("/");
    const found = await lstat(path);
    if (found.isDirectory()) continue;
    if (!found.isFile() || found.size > importedCopyMaxBytes) {
      skipped.push(key);
      continue;
    }
    copies.set(key, new Uint8Array(await readFile(path)));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { copies, skipped };
}

/**
 * `audit anchor-import --from <folder> --by <who> --reason <code>`: checkpoints' copies that were
 * sent to another store, copied into this deployment's own, byte for byte (decision OPH31): copies
 * that went to a development machine's folder before this server's store existed, which
 * `host.sh anchor-import` brings here. A copy goes in only if its
 * checkpoint is in this database under the cell its key names, this database recorded its copy as
 * sent then, and its bytes are exactly that checkpoint's copy, so nothing comes in that the
 * database does not already say. When each was sent stays as recorded. Anything refused is named,
 * by key and code, and exits 1; what was copied is one row on the ledger.
 */
export async function runAuditAnchorImport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: LedgerOptions) {
  if (!options.from?.trim()) {
    throw new UsageError(
      "audit anchor-import needs --from <folder>, the folder that holds checkpoints/."
    );
  }
  if (!options.by?.trim()) {
    throw new UsageError(
      'audit anchor-import needs --by "<who is copying them in>".'
    );
  }
  if (!options.reason || !ledgerCode.test(options.reason)) {
    throw new UsageError(
      "--reason takes a code, with no spaces, such as copies_from_development."
    );
  }
  const { copies, skipped } = await copiesIn(options.from);
  const { database, composition } = jobsFor(context);
  try {
    const anchor = await composition.anchor();
    if (!anchor) {
      throw new RefusedError(
        "No anchor can serve this deployment, so there is nowhere to copy them."
      );
    }
    const ctl = { market: "deployment", signal: AbortSignal.timeout(120_000) };
    const result = await importAnchorCopies(database, { anchor, copies, ctl });
    const { copied, alreadyThere } = result;
    const refused = [
      ...skipped.map((key) => ({ key, code: "not_a_plain_file" })),
      ...result.refused,
    ];
    context.print(
      `read ${String(copies.size + skipped.length)} files from ${options.from}`
    );
    context.print(
      `copied into ${anchor.adapter}, byte for byte: ${seqRange(copied)}`
    );
    context.print(`there already, the same bytes: ${seqRange(alreadyThere)}`);
    for (const { key, code } of refused) {
      context.printError(`refused: ${key} ${code}`);
    }
    if (copied.length > 0) {
      const rule = `anchor-import:${String(copied[0])}:${String(copied.at(-1))}`;
      await composition.ledger.require({
        type: anchorImportType,
        actor: { kind: "operator", id: options.by.trim() },
        rule,
        adapter: anchor.adapter,
        reasonCode: options.reason,
        itemCount: copied.length,
      });
      context.print(
        `recorded on the ledger (${anchorImportType}, ${rule}, reason ${options.reason}). audit verify reads them as any copy.`
      );
    }
    if (refused.length > 0) {
      throw new RefusedError(
        `${String(refused.length)} not copied in, each named above. audit verify still fails on any of them it needs.`
      );
    }
  } finally {
    await composition.flushObservability();
  }
}

export async function runRetention<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>) {
  const { jobs, composition } = jobsFor(context);
  const report = await refusedIfUnreachable(jobs.retention());
  await composition.flushObservability();
  for (const [name, count] of Object.entries(report.purged)) {
    context.print(`purged ${name}: ${String(count)}`);
  }
  for (const [name, count] of Object.entries(report.overdue)) {
    context.print(`overdue ${name}: ${String(count)}`);
  }
}

export async function runLegalHold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  action: string | undefined,
  argument: string | undefined,
  options: LedgerOptions
) {
  const { database, composition } = jobsFor(context);
  if (action === "set") {
    if (
      !options.reason ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(options.reason)
    ) {
      throw new UsageError("--reason takes a matter code, with no spaces.");
    }
    const id = await setLegalHold(database, {
      subjectHash: options.subject,
      reasonCode: options.reason,
    });
    if (!id)
      throw new RefusedError("The ledger holds nothing on that subject.");
    await composition.ledger.require({
      type: "legal_hold.set",
      actor: { kind: "operator", id: context.actor },
      subject: options.subject,
      reasonCode: options.reason,
    });
    context.print(
      `hold ${id}: nothing it covers will be purged until it is released`
    );
    return;
  }
  if (action === "release" && argument) {
    if (
      !(await releaseLegalHold(database, argument, new Date(context.now())))
    ) {
      throw new RefusedError("There is no open hold with that id.");
    }
    await composition.ledger.require({
      type: "legal_hold.released",
      actor: { kind: "operator", id: context.actor },
    });
    context.print(`hold ${argument}: released`);
    return;
  }
  throw new UsageError(
    "audit hold takes `set --reason <code>` or `release <id>`."
  );
}

/**
 * A change and its rows commit together, or none of it does. Who made it goes on as a keyed
 * hash when this shell holds the ledger's key. Without it the rows still say what changed,
 * because a kill is never held up for a key, and `control_plane_override_audit`, written in
 * the same transaction, says who and why.
 */
export function recordConfigChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: Pick<
    LedgerContext<TQuery, TSchema>,
    "readEnv" | "production" | "actor" | "now"
  >,
  change: { readonly path: string; readonly value?: JsonValue }
): OverrideAfterWrite<TQuery, TSchema> {
  return async (transaction, { previous }) => {
    const { keyring } = readAuditKeyring(context.readEnv, context.production);
    const events = configChangeEvents({ ...change, previous });
    /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
    for (const event of events) {
      await appendAuditEvent(
        transaction,
        {
          ...event,
          actor: {
            kind: "operator",
            id: keyring ? context.actor : undefined,
          },
        },
        { keyring, now: context.now }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
}

// audit export --------------------------------------------------------------------------

function ndjson(rows: readonly unknown[]) {
  return rows.map((row) => JSON.stringify(row)).join("\n");
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Rows, proofs, the schedule, the config version and the declarations, in one folder, with a
 * signed manifest. It holds no detail rows, so it can go to an auditor with nobody's amounts
 * or payees in it, and nobody's message, because the ledger never had one.
 */
export async function runAuditExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: LedgerOptions) {
  if (!options.out) throw new UsageError("audit export needs --out <folder>.");
  const { database, composition, jobs, keyring } = jobsFor(context);
  const since = sinceFrom(options.since, "2000-01-01", context.now());
  const until = options.until
    ? sinceFrom(options.until, options.until, context.now())
    : new Date(context.now());
  const events = await refusedIfUnreachable(
    database
      .select()
      .from(auditEvents)
      .where(
        and(
          gte(auditEvents.at, since),
          lte(auditEvents.at, until),
          options.market ? eq(auditEvents.market, options.market) : undefined
        )
      )
      .orderBy(asc(auditEvents.chainId), asc(auditEvents.seq))
  );
  const checkpoints = await database
    .select()
    .from(auditCheckpoints)
    .orderBy(asc(auditCheckpoints.seq));
  const anchors = await database
    .select()
    .from(auditCheckpointAnchors)
    .orderBy(asc(auditCheckpointAnchors.checkpointSeq));
  const verification = await jobs.verify();
  const { plane, version } = await composition.source.effective();
  const anchorPort = await composition.anchor();
  const copies = anchorPort
    ? await Promise.all(
        checkpoints.map(async (row) => {
          const key = anchorKeyFor(row.cell, row.seq);
          const copy = await anchorPort.port.get(key, {
            market: "deployment",
            signal: AbortSignal.timeout(60_000),
          });
          return {
            key,
            document: copy ? new TextDecoder().decode(copy) : null,
          };
        })
      )
    : [];

  const files = {
    "events.ndjson": ndjson(events.map(({ dedupeKey: _key, ...row }) => row)),
    "checkpoints.ndjson": ndjson(checkpoints),
    "anchor-receipts.ndjson": ndjson(anchors),
    "anchor-copies.ndjson": ndjson(copies),
    "verification.json": JSON.stringify(verification, null, 2),
    "retention.json": JSON.stringify(
      {
        tiersMonths: { R13: 13, R24: 24, R60: 60 },
        classes: telemetryRetention,
        note: "Recommendations for counsel to confirm. Research, not legal advice.",
      },
      null,
      2
    ),
    "config.json": JSON.stringify(
      {
        policyVersion: version,
        fileVersion: policyVersionOf(
          context.file,
          context.registry.map((definition) => definition.handling)
        ),
        cell: plane.cell,
        markets: Object.fromEntries(
          Object.entries(plane.markets).map(([id, market]) => [
            id,
            { status: market.status, stack: market.stack, spend: market.spend },
          ])
        ),
        attestations: plane.attestations,
      },
      null,
      2
    ),
    "declarations.json": JSON.stringify(
      context.registry.map((definition) => ({
        id: definition.id,
        status: definition.status,
        handling: definition.handling,
      })),
      null,
      2
    ),
  } satisfies Readonly<Record<string, string>>;
  await mkdir(options.out, { recursive: true });
  await Promise.all(
    Object.entries(files).map(([name, text]) =>
      writeFile(join(options.out ?? ".", name), text)
    )
  );
  const manifest = JSON.stringify(
    {
      at: new Date(context.now()).toISOString(),
      by: "pnpm ctl audit export",
      since: since.toISOString(),
      until: until.toISOString(),
      market: options.market ?? null,
      rows: events.length,
      checkpoints: checkpoints.length,
      verified: verification.ok,
      keyId: keyring?.keyId ?? null,
      sha256: Object.fromEntries(
        Object.entries(files).map(([name, text]) => [name, digest(text)])
      ),
    },
    null,
    2
  );
  await writeFile(join(options.out, "manifest.json"), manifest);
  if (keyring?.signingKey) {
    await writeFile(
      join(options.out, "manifest.sig"),
      signCheckpoint(keyring, manifest)
    );
  }
  await composition.ledger.record({
    type: "audit.export_created",
    actor: { kind: "operator", id: context.actor },
    market: options.market,
    itemCount: events.length,
  });
  await noteRead(context, composition, "operator.audit_read");
  await composition.flushObservability();
  context.print(
    `${String(events.length)} rows, ${String(checkpoints.length)} checkpoints, written to ${options.out}`
  );
  if (!verification.ok) {
    context.printError(
      "The ledger did not verify when this was made, and verification.json says why."
    );
  }
}

// trace ---------------------------------------------------------------------------------

interface TimelineLine {
  readonly at: number;
  readonly text: string;
}

function attributeText(
  attributes: Readonly<Record<string, string | number | boolean | undefined>>
) {
  return Object.entries(attributes)
    .flatMap(([name, value]) =>
      value === undefined ? [] : [`${name}=${String(value)}`]
    )
    .join(" ");
}

export async function runTrace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  reference: string | undefined,
  options: LedgerOptions
) {
  if (!reference) throw new UsageError("trace needs an id.");
  const { database, composition } = jobsFor(context);
  const traceId = /^[a-f0-9]{32}$/u.test(reference)
    ? reference
    : await refusedIfUnreachable(findTraceId(database, reference));
  if (!traceId)
    throw new RefusedError(`Nothing is on record for "${reference}".`);
  const [timeline, audit] = await refusedIfUnreachable(
    Promise.all([
      readTraceTimeline(database, traceId),
      listAuditEventsForTrace(database, traceId),
    ])
  );
  await noteRead(
    context,
    composition,
    "operator.trace_read",
    traceId,
    await refusedIfUnreachable(traceOwner(database, traceId))
  );
  await composition.flushObservability();
  if (options.json) {
    context.print(
      JSON.stringify({ traceId, ...timeline, audit }, undefined, 2)
    );
    return;
  }
  const lines: TimelineLine[] = [
    ...timeline.spans.map((span) => ({
      at: span.startedAt.getTime(),
      text: `span     ${span.name} ${span.outcome} ${String(Math.round(span.durationMs))}ms${span.errorTag ? ` error=${span.errorTag}` : ""} ${attributeText(span.attributes)}`,
    })),
    ...timeline.delivered.map((row) => ({
      at: row.at.getTime(),
      text: `delivery ${row.kind} ${row.outcome} channel=${row.channel} adapter=${row.adapter ?? "-"} message=${row.providerMessageId ?? "-"} id=${row.id}${row.reason ? ` reason=${row.reason}` : ""}`,
    })),
    ...timeline.sources.map((row) => ({
      at: row.fetchedAt.getTime(),
      text: `source   ${row.sourceKind} ref=${row.sourceRef} call=${row.toolCallId ?? "-"}`,
    })),
    ...timeline.decisions.map((row) => ({
      at: row.createdAt.getTime(),
      text: `decision ${row.outcome} ${row.reason} market=${row.market} port=${row.port ?? "-"} adapter=${row.adapter ?? "-"} rule=${row.rule ?? "-"}`,
    })),
    ...audit.map((row) => ({
      at: row.at.getTime(),
      text: `audit    ${row.type} chain=${row.chainId} seq=${String(row.seq)}${row.reasonCode ? ` reason=${row.reasonCode}` : ""}${row.decision ? ` decision=${row.decision}` : ""}`,
    })),
  ].toSorted((left, right) => left.at - right.at);
  context.print(`trace ${traceId}`);
  const first = lines[0]?.at ?? 0;
  for (const line of lines) {
    context.print(`+${String(line.at - first).padStart(6)}ms  ${line.text}`);
  }
  if (lines.length === 0) context.print("(nothing on record)");
}

export async function runProvenance<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  reference: string | undefined,
  options: LedgerOptions
) {
  if (!reference) throw new UsageError("provenance needs a message id.");
  const { database, composition } = jobsFor(context);
  const found = await refusedIfUnreachable(readProvenance(database, reference));
  if (!found) throw new RefusedError(`No delivered message is "${reference}".`);
  await noteRead(
    context,
    composition,
    "operator.trace_read",
    found.message.traceId ?? undefined,
    found.message.traceId
      ? await refusedIfUnreachable(traceOwner(database, found.message.traceId))
      : undefined
  );
  await composition.flushObservability();
  if (options.json) {
    context.print(JSON.stringify(found, null, 2));
    return;
  }
  const { message, tools, sources } = found;
  context.print(
    `message ${message.id}: ${message.kind} ${message.outcome} on ${message.channel}, provider id ${message.providerMessageId ?? "-"}, trace ${message.traceId ?? "-"}`
  );
  for (const tool of tools) {
    context.print(
      `  tool ${String(tool.attributes.tool_name ?? "-")} ${tool.outcome} ${String(Math.round(tool.durationMs))}ms ${attributeText({ call: tool.attributes.tool_call_id, effect: tool.attributes.effect_class })}`
    );
  }
  for (const source of sources) {
    context.print(
      `  source ${source.sourceKind} ref=${source.sourceRef} call=${source.toolCallId ?? "-"} tainted=${String(source.tainted === 1)}`
    );
  }
  if (tools.length === 0 && sources.length === 0) {
    context.print("  no tool ran and nothing was read for this.");
  }
}

// slo -----------------------------------------------------------------------------------

/** p90 and p99 with their floors: under 20 and 100 samples a percentile is one reading (OV2). */
function tailOf(
  sample: {
    readonly count: number;
    readonly p90?: number | undefined;
    readonly p99?: number | undefined;
  },
  unit: string
) {
  const part = (key: "p90" | "p99", floor: number) => {
    if (sample.count < floor) return `${key} too few`;
    const value = sample[key];
    return value === undefined
      ? `${key} not measured`
      : `${key} ${String(Math.round(value))}${unit}`;
  };
  return `${part("p90", quantileFloors.p90)}, ${part("p99", quantileFloors.p99)}`;
}

/**
 * `pnpm ctl slo`: each target of section 6 certified from exact counts by hour (SPEED-CERT,
 * decision SS1), with the histograms' percentiles beside it to read, never to judge by. A verdict
 * is certified, missed, undecided or not enough, and only a miss exits 1; neither of the last two
 * is ever a pass. The cell's own id heads it, because each cell is certified on its own counts.
 */
export async function runSlo<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: LedgerOptions) {
  const database = requireDatabase(context);
  const since = sinceFrom(options.since, "24h", context.now());
  const until = new Date(context.now());
  await readOnTheLedger(context, "slo");
  const rows = await refusedIfUnreachable(
    Promise.all(
      sloTargets.map(async (target) => {
        const [sample, blocks] = await Promise.all([
          metricSample(database, {
            name: target.metric,
            labels: { ...target.labels, market: options.market },
            since,
          }),
          sloHourBlocks(database, {
            objective: target.id,
            market: options.market,
            since,
            until,
          }),
        ]);
        const certificate = certifyTarget(target, blocks);
        return {
          target,
          sample,
          certificate,
          verdict: targetVerdict(certificate),
        };
      })
    )
  );
  if (options.json) {
    context.print(
      JSON.stringify({ cell: context.file.cell.id, rows }, null, 2)
    );
  } else {
    context.print(
      `cell ${context.file.cell.id}, against docs/architecture.md section 6, certified from exact counts by hour at 95%, since ${since.toISOString()}${options.market ? `, market ${options.market}` : ""}`
    );
    for (const { target, sample, certificate, verdict } of rows) {
      const tail = certificate.tail
        ? `; p${String(Math.round((target.tail?.share ?? 0) * 100))} ${certificateShown(certificate.tail)}${target.tail?.gates === true ? "" : ", reported beside"}`
        : "";
      const measured =
        sample.p50 === undefined
          ? "no samples"
          : `read off histograms: p50 ${String(Math.round(sample.p50))}${target.unit}${sample.estimated ? " (estimated from hourly rollups)" : ""}, p95 ${String(Math.round(sample.p95 ?? 0))}${target.unit}, ${tailOf(sample, target.unit)}, n=${String(sample.count)}`;
      context.print(
        `${verdict.replace("_", " ").padEnd(10)} ${target.what}: target ${String(target.targetP50)}${target.unit}; median ${certificateShown(certificate.median)}${tail}; ${measured}`
      );
    }
  }
  if (rows.some(({ certificate }) => targetMissed(certificate)))
    throw new RefusedError("");
}

// portal funnel ------------------------------------------------------------------------

/**
 * `pnpm ctl portal funnel`: the sign-up page's funnel over a window (wave 7 leftover 13): viewed,
 * tapped, proved from their own chat and let in, each against the step before, with the visits
 * turned away at the page and those that ran out. Counts of closed names, never who.
 */
export async function runPortalFunnel<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: LedgerOptions) {
  const database = requireDatabase(context);
  const since = sinceFrom(options.since, "7d", context.now());
  const counts = await refusedIfUnreachable(
    portalFunnel(database, { since, market: options.market })
  );
  if (options.json) {
    context.print(
      JSON.stringify(
        { since: since.toISOString(), ...counts, steps: funnelSteps(counts) },
        null,
        2
      )
    );
    return;
  }
  context.print(
    `the sign-up page since ${since.toISOString()}${options.market ? `, proofs in market ${options.market}` : ""}`
  );
  for (const line of funnelLines(counts)) context.print(line);
}

// cost ----------------------------------------------------------------------------------

const costPorts = [
  "llm",
  "search",
  "voice",
  "image",
  "browser",
  "page-read",
  "compute",
];

/**
 * `pnpm ctl cost`: spend by any grouping, with `--port`, `--kind`, `--adapter` and
 * `--population`, so `--by user --port llm` is language-model cost per person (plan 3.3.6). A
 * person or an identity prints as an alias for this run only, never as a hash. The read is on
 * the ledger before it happens (OV15).
 */
export async function runCost<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: LedgerOptions) {
  const database = requireDatabase(context);
  const by = options.by ?? "market";
  if (!isCostGrouping(by)) {
    throw new UsageError(`--by takes one of ${costGroupings.join(", ")}.`);
  }
  if (options.port !== undefined && !costPorts.includes(options.port)) {
    throw new UsageError(`--port takes one of ${costPorts.join(", ")}.`);
  }
  if (options.population !== undefined && !isPopulation(options.population)) {
    throw new UsageError(
      "--population takes founder, tester, public, synthetic or none."
    );
  }
  const populations = options.population
    ? [options.population]
    : viewPopulations(context.file.markets, options.market);
  const since = sinceFrom(options.since, "30d", context.now());
  await readOnTheLedger(context, `cost:${by}`);
  const report = await refusedIfUnreachable(
    costBreakdown(database, {
      since,
      by,
      market: options.market,
      port: options.port,
      kind: options.kind,
      adapter: options.adapter,
      populations,
    })
  );
  const people =
    by === "user" || by === "identity"
      ? aliasesFor(
          report.rows.map((row) => row.group),
          by === "user" ? "person" : "identity"
        )
      : undefined;
  const rows = report.rows.map((row) => ({
    ...row,
    group: people ? (people.get(row.group) ?? "someone") : row.group,
  }));
  if (options.json) {
    context.print(
      JSON.stringify(
        {
          since: since.toISOString(),
          by,
          populations,
          floor: report.floor,
          personFallbackCalls: report.personFallbackCalls,
          source: report.source,
          rows,
        },
        null,
        2
      )
    );
    return;
  }
  context.print(
    `spend by ${by === "user" ? "person" : by}, since ${since.toISOString()}, counting ${populations.join(", ")}`
  );
  for (const row of rows) {
    context.print(
      `${row.group}: ${describeSpend(row)}, ${String(row.calls)} calls, ${String(row.inputTokens)} in (${String(row.cachedTokens)} cached), ${String(row.outputTokens)} out`
    );
  }
  if (rows.length === 0) context.print("(nothing on record)");
  const unknown = rows.reduce((sum, row) => sum + row.unknownCalls, 0);
  if (unknown > 0) {
    context.print(
      `${String(unknown)} calls could not be priced. These totals are a floor, not a bill.`
    );
  }
  if (report.personFallbackCalls > 0) {
    context.print(
      `${String(report.personFallbackCalls)} calls carried no person, so each counts under its own channel identity.`
    );
  }
}

/**
 * `pnpm ctl cost turns`: which routes and models served each turn in a window, from the ledger
 * (SXS4-4), so an acceptance run can say which model answered each of its turns with no conversation
 * read. The founders' own runs, or synthetic ones; never a tester's or the public's, one by one.
 * Each turn's trace id is printed, for `pnpm ctl trace` and nothing else.
 */
export async function runCostTurns<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: LedgerOptions) {
  const database = requireDatabase(context);
  const population = options.population ?? "founder";
  if (!isTurnPopulation(population)) {
    throw new UsageError(
      `cost turns reads the founders' own runs or synthetic ones (--population ${turnPopulations.join(" or ")}): a tester's or the public's turns, one by one, would single a person out.`
    );
  }
  const since = sinceFrom(options.since, "24h", context.now());
  const until =
    options.until === undefined
      ? undefined
      : sinceFrom(options.until, options.until, context.now());
  await readOnTheLedger(context, "cost:turns");
  const turns = await refusedIfUnreachable(
    costByTurn(database, {
      since,
      until,
      market: options.market,
      populations: [population],
    })
  );
  if (options.json) {
    context.print(
      JSON.stringify(
        {
          since: since.toISOString(),
          until: until?.toISOString(),
          population,
          turns,
        },
        null,
        2
      )
    );
    return;
  }
  context.print(
    `model and other calls by turn, since ${since.toISOString()}${until ? ` until ${until.toISOString()}` : ""}, counting ${population}`
  );
  for (const [index, turn] of turns.entries()) {
    context.print(
      turn.traceId === null
        ? `calls on no turn's trace, from ${turn.firstAt}:`
        : `turn ${String(index + 1)}, ${turn.firstAt}, trace ${turn.traceId}:`
    );
    for (const call of turn.calls) {
      const served = [call.route, call.model, call.attempt]
        .filter((part): part is string => part !== null)
        .join(" ");
      context.print(
        `  ${served === "" ? call.kind : served} on ${call.adapter} (${call.port}): ${describeSpend(call)}, ${String(call.calls)} calls, ${String(call.inputTokens)} in (${String(call.cachedTokens)} cached), ${String(call.outputTokens)} out (${String(call.reasoningTokens)} reasoning)`
      );
    }
  }
  if (turns.length === 0) context.print("(nothing on record)");
}

// crisis-report -------------------------------------------------------------------------

/**
 * A person saying they have looked, which is what lets a year's figures go up. A pattern fired on
 * each of these, and some were on people in no danger, so a count nobody looked at does not go
 * out. They see totals and no words, because no words are kept, and it says so where it is published.
 */
async function reviewCrisisCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  input: {
    readonly year: number;
    readonly rows: readonly {
      readonly state: string;
      readonly referrals: number;
    }[];
    readonly reviewer: string;
    readonly oneState: boolean;
  }
) {
  const { year, rows, reviewer, oneState } = input;
  if (reviewer === "") {
    throw new UsageError("--reviewed-by needs the name of who looked.");
  }
  if (oneState) {
    throw new UsageError(
      "A review is of the whole year, so --reviewed-by does not go with --state."
    );
  }
  if (year >= new Date(context.now()).getUTCFullYear()) {
    throw new RefusedError(
      `${String(year)} is not over, so its count can still change.`
    );
  }
  const database = requireDatabase(context);
  await jobsFor(context).composition.ledger.require({
    type: "crisis.count_reviewed",
    actor: { kind: "operator", id: context.actor },
    rule: `year:${String(year)}`,
    itemCount: rows.reduce((sum, row) => sum + row.referrals, 0),
  });
  await refusedIfUnreachable(
    recordCrisisCountReview(database, {
      year,
      states: rows,
      reviewedBy: reviewer,
      at: new Date(context.now()),
    })
  );
}

export async function runCrisisReport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: LedgerOptions) {
  const database = requireDatabase(context);
  const year = Number(options.year);
  if (!Number.isInteger(year) || year < 2000) {
    throw new UsageError("crisis-report needs --year <yyyy>.");
  }
  const rows = crisisReport(
    await refusedIfUnreachable(crisisCountsForYear(database, year))
  );
  const wanted = options.state ? crisisStateKey(options.state) : undefined;
  const reviewer = options.reviewedBy?.trim();
  if (reviewer !== undefined) {
    await reviewCrisisCounts(context, {
      year,
      rows,
      reviewer,
      oneState: wanted !== undefined,
    });
  }
  const shown = wanted ? rows.filter((row) => row.state === wanted) : rows;
  const review = await refusedIfUnreachable(
    readCrisisCountReview(database, year)
  );
  if (options.json) {
    context.print(
      JSON.stringify(
        { year, referrals: shown, reviewedBy: review?.reviewedBy ?? null },
        null,
        2
      )
    );
    return;
  }
  context.print(
    `crisis referrals in ${String(year)}. Counts only: no person, no words. Research reading for counsel, not legal advice.`
  );
  for (const row of shown) {
    context.print(`${row.state}: ${String(row.referrals)}`);
  }
  if (shown.length === 0) context.print("(none on record)");
  if (rows.some((row) => row.state === unknownCrisisState)) {
    context.print(
      `"${unknownCrisisState}" is referrals nobody could place in a state. Whether a calling code is enough to place one is a question for counsel.`
    );
  }
  context.print(
    review
      ? `Published: ${String(review.total)} in all, as ${review.reviewedBy} looked at them on ${review.reviewedAt.toISOString().slice(0, 10)}.`
      : `Nobody has looked at these, so no number for ${String(year)} is published. --reviewed-by "<who>" says someone has.`
  );
}

export const ledgerUsage = `  audit verify [--json] [--last <n>] Chains, checkpoints and the copies outside. Exit 1 on tampering
  audit export --out <folder>       Rows, proofs, schedule, config and declarations, signed
          [--since <t>] [--until <t>] [--market <id>]
  audit checkpoint                  Sign and anchor the chain heads now
  audit anchor-gap <checkpoint> --by <who> --reason <code>   Record on the ledger that one
                                    checkpoint's copy outside is gone, once the next one's copy proves it
  audit cell-move <checkpoint> --by <who> --reason <code>   Record on the ledger that this
                                    deployment's cell changed at that checkpoint, once its link and
                                    both signatures prove it
  audit anchor-import --from <folder> --by <who> --reason <code>   Copy checkpoints' copies sent
                                    to another store into this one, byte for byte, only those the
                                    database recorded as sent and matches
  audit retention                   End everything past its time, now
  audit hold set --reason <code> [--subject <hash>]   Stop purges until released
  audit hold release <id>
  trace <id> [--json]               A trace's timeline. Takes a trace id, a turn key or a message id
  provenance <message id> [--json]  A delivered message, its tool calls and what they read
  slo [--since 24h] [--market <id>] Measured against section 6. Exit 1 if a target is missed
  portal funnel [--since 7d] [--market <id>] [--json]  The sign-up page: viewed, tapped, proved, let in
  cost [--since 30d] [--market <id>] [--by <grouping>] [--port <p>] [--kind <k>] [--adapter <a>]
          [--population founder|tester|public|synthetic|none] [--json]
                                    Spend, by person, identity, market, adapter, model, work, kind,
                                    port, route, attempt, population or day. A floor where unpriced
  cost turns [--since 24h] [--until <t>] [--market <id>] [--population founder|synthetic] [--json]
                                    Which route and model served each turn, with its calls, tokens
                                    and spend, from the ledger. The founders' own or synthetic runs
  crisis-report --year <yyyy> [--state <xx>]  Referral counts, with no identifiers
          [--reviewed-by <who>]      Someone has looked, so that year's counts can be published`;
