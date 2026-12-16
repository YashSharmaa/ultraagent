/**
 * The job's results file, read back off its machine by our code and each figure in it checked
 * (decisions HX20 and HX41). A figure goes on the job's record as `execution` evidence only as our
 * code read it, with what our own recompute made of it, so a claim cites the figure and the judge
 * reads the check beside it. A money or health figure that is not confirmed never stands as a claim
 * (`holdUnconfirmedFigures`, when the worker hands back). `hand_back_file` (HX-E) may call this too,
 * so a job that hands a file back has its figures on the record before it goes.
 *
 * The file's checks on its tables are worked out here too (CH-BALANCE-ANCHORED): a statement's
 * balance from row to row, a column against the total their own file states, rows in against rows
 * out. Each goes on the record, and a figure drawn from a table one of them covers carries what it
 * came to, so a figure from a table that does not add up never stands, however its sum came out.
 * Each figure also carries whether its table is a file of theirs as they sent it (the provenance
 * mark), read from what `bring_file` recorded.
 */
import { createHash } from "node:crypto";
import type { SessionContext } from "eve/context";
import { z } from "zod";
import {
  checkedFiguresOf,
  checkedTablesOf,
  figureBacking,
  figureEvidenceSource,
  figureEvidenceText,
  filesOfCheck,
  mostTableBytes,
  originalHashesOf,
  recomputeFigure,
  resultsFileSchema,
  resultsPath,
  standingFiguresOf,
  tableCheckEvidenceText,
  tableCheckOutcome,
  tablesOfCheck,
} from "@core/compute/figures";
import type {
  CheckedFigure,
  Figure,
  TableCheck,
  TableCheckOutcome,
} from "@core/compute/figures";
import { repeatBucketOf } from "@core/compute/repeat-failure";
import { evidenceIdOf } from "@core/orchestration/report";
import type { EvidenceItem } from "@core/orchestration/report";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import type { TaskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { turnPrompts } from "@agent/lib/registry/turn";
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";

/** The most a results file may be. It holds figures, not data. */
const mostResultsBytes = 256 * 1024;

type Sandbox = Awaited<ReturnType<SessionContext["getSandbox"]>>;

/** How one figure came out, as the code agent is told it. */
export interface FigureCheck {
  readonly id: string;
  readonly label: string;
  readonly evidence_id?: string | undefined;
  readonly verdict: CheckedFigure["check"]["verdict"];
  readonly recomputed?: string | undefined;
  readonly reason?: string | undefined;
  /** A check on its table did not hold, so it is held whatever its verdict: which one. */
  readonly held_by?: TableCheck["check"] | undefined;
  /** Its table is their own file, as they sent it. */
  readonly on_their_file?: true | undefined;
  /**
   * Whether a claim that states it as such a figure is said, an amount of money in its currency or a
   * plain number, can stand on it, by the rules the hand-back reads each claim by (decisions
   * SXS2-P2-8, SXS2-P2-13): confirmed by our recompute on a table every check of which holds, never
   * a value read back from a table the job typed itself (CZ7), money with its currency's code (OX1),
   * and any other figure with no unit of its own, since one with a unit backs only a claim that
   * writes that unit (OG5). The acceptance run's invoice job (39) was told "confirmed" of figures no
   * claim could stand on, and its answer said it couldn't find them out.
   */
  readonly backs_a_claim: boolean;
  /** Why not, in the registry's words, where its verdict or `held_by` does not say it already. */
  readonly why_not?: string | undefined;
}

/** How one check on the tables came out, as the code agent is told it. */
export type TableCheckResult = TableCheckOutcome & {
  readonly evidence_id?: string | undefined;
};

export type ResultsCheck =
  | {
      readonly checked: true;
      readonly figures: readonly FigureCheck[];
      readonly checks?: readonly TableCheckResult[] | undefined;
    }
  | { readonly checked: false; readonly note: string };

const notJson = z.string().transform((text, issue) => {
  try {
    return z.json().parse(JSON.parse(text));
  } catch {
    issue.addIssue({ code: "custom", message: "not JSON" });
    return z.NEVER;
  }
});

/** A file's text as an export writes it: UTF-16 by its byte-order mark, else UTF-8. */
function decoded(bytes: Uint8Array) {
  const [first, second] = bytes;
  const encoding =
    first === 0xff && second === 0xfe
      ? "utf-16le"
      : first === 0xfe && second === 0xff
        ? "utf-16be"
        : "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}

/** A file the figures or the checks point at, read once per call however many use it. */
async function readFile(sandbox: Sandbox, path: string) {
  const bytes = await sandbox.readBinaryFile({ path }).then(
    (read) => read ?? undefined,
    () => undefined
  );
  if (!bytes) return undefined;
  return {
    bytes: bytes.byteLength,
    // Past the limit it is not read as text at all: the recompute says it is too large.
    text: bytes.byteLength > mostTableBytes ? "" : decoded(bytes),
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** Where a path is, inside the workspace, or undefined for one outside it. */
function inWorkspace(sandbox: Sandbox, path: string) {
  const resolved = sandbox.resolvePath(path);
  return resolved === "/workspace" || resolved.startsWith("/workspace/")
    ? resolved
    : undefined;
}

/** Where a figure's table is, inside the workspace, or undefined for a path outside it. */
function tablePathOf(sandbox: Sandbox, figure: Figure) {
  const file = figure.derivation?.file;
  return file === undefined ? undefined : inWorkspace(sandbox, file);
}

/**
 * Read the results file, check every figure in it and every check on its tables, and put each on
 * the job's record. A file that is missing or not in the shape we read is said plainly, so the code
 * agent can write it again.
 */
export async function checkResults(
  context: Parameters<typeof recordEvidence>[0] & {
    readonly callId: string;
    readonly getSandbox: SessionContext["getSandbox"];
  }
): Promise<ResultsCheck> {
  const sandbox = await context.getSandbox();
  const text = await sandbox.readTextFile({ path: resultsPath });
  if (text === null) {
    return {
      checked: false,
      note: `There is no results file at ${resultsPath}. Write your figures there first.`,
    };
  }
  if (text.length > mostResultsBytes) {
    return {
      checked: false,
      note: "The results file is too large: it holds the figures you report, not the data behind them.",
    };
  }
  const parsed = notJson.pipe(resultsFileSchema).safeParse(text);
  if (!parsed.success) {
    return {
      checked: false,
      note: `The results file is not in the shape it needs: ${z.prettifyError(parsed.error).slice(0, 1500)}`,
    };
  }
  const files = new Map<
    string,
    Promise<Awaited<ReturnType<typeof readFile>>>
  >();
  const fileAt = (path: string) => {
    const known = files.get(path);
    if (known) return known;
    const read = readFile(sandbox, path);
    files.set(path, read);
    return read;
  };
  const worker = taskWorkerIdentity(context.session.auth);
  const record = worker
    ? await evidenceOfTask(db, worker.taskId).catch((cause: unknown) => {
        logFailure("figure provenance", cause);
        return [];
      })
    : [];
  const originals = originalHashesOf(record);

  // The checks first: a figure carries what each one covering its table came to.
  const checks = await Promise.all(
    parsed.data.checks.map(async (check, index) => {
      const read = new Map<string, Awaited<ReturnType<typeof readFile>>>();
      await Promise.all(
        filesOfCheck(check).map(async (path) => {
          const resolved = inWorkspace(sandbox, path);
          read.set(
            path,
            resolved === undefined ? undefined : await fileAt(resolved)
          );
        })
      );
      const outcome = tableCheckOutcome(check, (path) => read.get(path));
      const evidenceId = await recordEvidence(context, {
        kind: "execution",
        source: figureEvidenceSource,
        text: tableCheckEvidenceText({ tableCheck: check, outcome }),
        id: evidenceIdOf(`${context.callId}:check:${String(index)}`),
      });
      const covers = new Set(
        tablesOfCheck(check).flatMap((path) => {
          const resolved = inWorkspace(sandbox, path);
          return resolved === undefined ? [] : [resolved];
        })
      );
      return { check, outcome, evidenceId, covers };
    })
  );

  const settled = await Promise.all(
    parsed.data.figures.map(async (figure) => {
      const path = tablePathOf(sandbox, figure);
      const table = path === undefined ? undefined : await fileAt(path);
      const check = recomputeFigure(figure, table);
      const covering = checks.filter(
        ({ covers }) => path !== undefined && covers.has(path)
      );
      const checked: CheckedFigure = {
        figure,
        check,
        tableSha256: table?.sha256,
        onOriginal:
          table === undefined ? undefined : originals.has(table.sha256),
        tableChecks:
          covering.length === 0
            ? undefined
            : covering.map(({ check: tableCheck, outcome }) => ({
                check: tableCheck.check,
                verdict: outcome.verdict,
              })),
      };
      const evidenceId = await recordEvidence(context, {
        kind: "execution",
        source: figureEvidenceSource,
        text: figureEvidenceText(checked),
        id: evidenceIdOf(`${context.callId}:${figure.id}`),
      });
      const heldBy = covering.find(({ outcome }) => outcome.verdict !== "holds")
        ?.check.check;
      const said: Omit<FigureCheck, "backs_a_claim" | "why_not"> = {
        id: figure.id,
        label: figure.label,
        evidence_id: evidenceId,
        verdict: check.verdict,
        recomputed:
          check.verdict === "unchecked" ? undefined : check.recomputed,
        reason: check.verdict === "unchecked" ? check.reason : undefined,
        held_by: heldBy,
        on_their_file: checked.onOriginal === true ? true : undefined,
      };
      return { checked, said };
    })
  );
  const figures = await backingOfEach(worker, record, settled);
  await noteRepeatedFailures(context, figures, checks);
  if (checks.length === 0) return { checked: true, figures };
  const reported: TableCheckResult[] = [];
  for (const { outcome, evidenceId } of checks) {
    reported.push({ ...outcome, evidence_id: evidenceId });
  }
  return { checked: true, figures, checks: reported };
}

/** The registry's words for why a figure backs no claim, or none where they cannot be read. */
async function whyNotWords(worker: TaskWorkerIdentity) {
  try {
    const prompts = await turnPrompts({
      taskId: worker.taskId,
      market: worker.market,
    });
    return {
      typed_table: prompts.text("note/figure.typed-table").text,
      no_currency: prompts.text("note/figure.no-currency").text,
      unit_written: prompts.text("note/figure.unit-written").text,
    };
  } catch (cause) {
    logFailure("figure backing words", cause);
    return undefined;
  }
}

/** Why a figure backs no claim, where the agent can put it right and the registry has words for it. */
function toPutRight(why: ReturnType<typeof figureBacking> | undefined) {
  return why === "typed_table" ||
    why === "no_currency" ||
    why === "unit_written"
    ? why
    : undefined;
}

/**
 * Whether each figure can back a claim, read as the hand-back will read it (decisions SXS2-P2-8,
 * SXS2-P2-13, `figureBacking`): against the job's record and this call's checks together, so a
 * value read back from a table the job typed itself is told apart from one worked out from their
 * file. Why not is the registry's words for the three the agent can put right: a typed table, money
 * with no currency's code, and a unit of its own that a claim must write. A registry that cannot be
 * read leaves the why out, and the yes or no stays.
 */
async function backingOfEach(
  worker: TaskWorkerIdentity | undefined,
  record: readonly EvidenceItem[],
  settled: readonly {
    readonly checked: CheckedFigure;
    readonly said: Omit<FigureCheck, "backs_a_claim" | "why_not">;
  }[]
): Promise<readonly FigureCheck[]> {
  const idOf = (at: number) =>
    settled[at]?.said.evidence_id ?? `unrecorded:${String(at)}`;
  const standing = standingFiguresOf([
    ...record,
    ...settled.map(({ checked }, at) => ({
      id: idOf(at),
      kind: "execution" as const,
      source: figureEvidenceSource,
      text: figureEvidenceText(checked),
    })),
  ]);
  const backing = settled.map(({ checked }, at) =>
    figureBacking(checked, standing.has(idOf(at)))
  );
  const words =
    worker !== undefined && backing.some((why) => toPutRight(why) !== undefined)
      ? await whyNotWords(worker)
      : undefined;
  return settled.map(({ said }, at) => {
    const why = backing[at];
    const fixable = toPutRight(why);
    return why === "backs"
      ? { ...said, backs_a_claim: true }
      : {
          ...said,
          backs_a_claim: false,
          why_not: fixable === undefined ? undefined : words?.[fixable],
        };
  });
}

/**
 * A figure that came back mismatch again, or a check on the same table that did not hold again, in
 * this job: counted as `tool.repeat_failure` by how many times, read back from the job's own records
 * of earlier checks (CH-REPEAT-COUNT's count, carried here from CJ4). Its `kind` is `check_results`,
 * on the closed list since BG-4's integration (FG6, B4X). A first failure counts nothing, and a
 * count that cannot be made is lost in the logs, never in the check.
 */
async function noteRepeatedFailures(
  context: Parameters<typeof recordEvidence>[0],
  figures: readonly FigureCheck[],
  checks: readonly {
    readonly check: TableCheck;
    readonly outcome: TableCheckOutcome;
  }[]
) {
  const mismatched = new Set(
    figures.filter(({ verdict }) => verdict === "mismatch").map(({ id }) => id)
  );
  const broken = new Set(
    checks
      .filter(({ outcome }) => outcome.verdict !== "holds")
      .map(({ check }) => checkKeyOf(check))
  );
  if (mismatched.size === 0 && broken.size === 0) return;
  const worker = taskWorkerIdentity(context.session.auth);
  if (!worker) return;
  try {
    const evidence = await evidenceOfTask(db, worker.taskId);
    const counts = new Map<string, number>();
    for (const checked of checkedFiguresOf(evidence).values()) {
      const key = `figure\u0000${checked.figure.id}`;
      if (
        checked.check.verdict === "mismatch" &&
        mismatched.has(checked.figure.id)
      ) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    for (const { tableCheck, outcome } of checkedTablesOf(evidence).values()) {
      const key = checkKeyOf(tableCheck);
      if (outcome.verdict !== "holds" && broken.has(key)) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    for (const count of counts.values()) {
      const state = repeatBucketOf(count);
      if (state === undefined) continue;
      traceMetric("tool.repeat_failure", 1, {
        market: worker.market,
        kind: "check_results",
        state,
      });
    }
  } catch (cause) {
    logFailure("repeat failure count", cause);
  }
}

/** The same check again: its kind and the tables it covers, as the job's code named them. */
function checkKeyOf(check: TableCheck) {
  return ["check", check.check, ...tablesOfCheck(check)].join("\u0000");
}
