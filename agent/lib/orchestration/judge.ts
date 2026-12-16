/**
 * Asking the judge, which is as far as it goes: it has no tools, it cannot change anything, and it
 * is only ever asked `decide` questions on its own route. Code goes first and outranks it, and code
 * works out what its answers mean. It runs where a market allows, a person's words go only to a
 * vendor that market allows, and a late or failed call is `unchecked`, which never reads as a pass.
 */
import { productionComposition } from "@compose/production";
import { deployedPromptsView } from "@agent/lib/registry/call";
import { turnPrompts } from "@agent/lib/registry/turn";
import { ownEntry } from "@core/control-plane/decide";
import { isAggregateClaim } from "@core/judge/deterministic";
import { judgeClaims } from "@core/judge/run";
import { readSteering } from "@core/judge/steering";
import type { ComputedRecord, JudgeRetry } from "@core/judge/run";
import type { ClaimJudgment, JudgeOutcome } from "@core/judge/verdict";
import type { Ctl } from "@core/ports/common";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import type { ResearchGrid } from "@core/research/grid/plan";
import { severalModels } from "@core/telemetry/labels";
import { db } from "@db";
import { evidenceOfTask, readTask } from "@db/services/tasks";
import {
  auditLater,
  logFailure,
  traceMetric,
  traceSpan,
} from "../messaging/trace";
import { keepAskedSteering } from "./steering";

/**
 * The whole of it. Past this what is left is `unchecked`, and the person hears it anyway. Twelve
 * seconds held a report of 12 claims; one of 30 (SXSY2-6) gets 600 ms more for each claim past 12,
 * four at a time as before, and never more than 30 seconds.
 */
function judgeMsFor(claims: number) {
  return Math.min(30_000, 12_000 + 600 * Math.max(0, claims - 12));
}

/**
 * One worker's result, as its caller read it: a run that may send the worker back names each claim
 * by the words the caller framed as the model's where it read the report (`JudgeRetry`, PRG244).
 */
type JudgeRequest = JudgeRetry & {
  readonly market: string;
  readonly channel: string;
  readonly subject: string;
  readonly traceId: string;
  readonly taskId: string;
  readonly request: string;
  readonly claims: readonly WorkerClaim[];
  readonly evidence: readonly EvidenceItem[];
  /** Claims that stood on a first pass, weighed again: one left unanswered is dropped (SX19). */
  readonly stood?: ReadonlySet<WorkerClaim> | undefined;
  /** An option's worker's plan: coverage is asked item by item of its option (SXSY2-4). */
  readonly grid?: ResearchGrid | undefined;
  /** Partial coverage sends it back once, where it was asked of what this worker was given. */
  readonly partialRetries?: boolean | undefined;
  /**
   * Told each claim's own judgment beside the outcome (RSA65): its state, reason and the check
   * that found it, so a held document's line can say why. Codes only; it changes nothing judged.
   */
  readonly onJudged?:
    | ((judgments: readonly ClaimJudgment[], steering: JobSteering) => void)
    | undefined;
  /** Steering verdicts this job's caller already holds, by read id (RSA85). */
  readonly known?: ReadonlyMap<string, number> | undefined;
  /**
   * The job's own signal, where its caller holds one (RSA92): the judge and its steering questions
   * run under it as well as their own time, so a cancelled job stops asking.
   */
  readonly signal?: AbortSignal | undefined;
};

/**
 * What the judge's run hands the exit check (RSA81, RSA85): the reads the decision layer read
 * surely as steering, and every steering verdict of the job's reads, so the exit asks none again.
 */
interface JobSteering {
  readonly sure: ReadonlySet<string>;
  readonly known: ReadonlyMap<string, number>;
  /** The job's one flagged set, by read id: code's list and the decision layer's yes (RSA90). */
  readonly flagged: ReadonlySet<string>;
  /** Outside reads with no verdict, by id: never clean (RSA91). Empty where the judge is off. */
  readonly unread: ReadonlySet<string>;
}

/**
 * The most the steering verdicts of one job's reads may take (RSA85): six seconds a round of four,
 * as the judge's own questions, never more than 30 seconds. Its own time, so it never eats the
 * judge's, whose time starts once these are in (C9): what is left unanswered has no verdict (the
 * closed side).
 */
function steeringMsFor(reads: number) {
  return Math.min(30_000, 6_000 * Math.max(1, Math.ceil(reads / 4)));
}

/** Whether this market has the judge on, and it has a model it may use for it. */
async function judgeIsOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.features.judge === true;
}

/** A job's id as its row keeps it. A routine's run id is not one, and has no record of figures. */
const jobId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

/**
 * This job's own record, read by its id for the person it is for and nothing else, so a figure our
 * recompute confirmed can back a claim of how much in all (OC-1, ruling E1). Read only where a claim
 * needs it. Another person's job, a run that is not a job, or a failed read is none, and every such
 * claim is hedged as before.
 */
async function ownRecordOf(
  input: JudgeRequest
): Promise<ComputedRecord | undefined> {
  if (!input.claims.some((claim) => isAggregateClaim(claim.text))) {
    return undefined;
  }
  if (!jobId.test(input.taskId)) return undefined;
  try {
    const task = await readTask(db, input.taskId);
    if (task?.subjectHash !== input.subject) return undefined;
    return {
      job: task.id,
      subject: task.subjectHash,
      evidence: await evidenceOfTask(db, task.id),
    };
  } catch (cause) {
    logFailure("judge record", cause);
    return undefined;
  }
}

/**
 * Everything that happens to one worker's result on its way to a person. It can only hold back or
 * downgrade, and nothing it comes to is ever an approval of anything.
 */
export async function judgeResult(input: JudgeRequest): Promise<JudgeOutcome> {
  const startedAt = Date.now();
  const on = await judgeIsOn(input.market);
  const llm = productionComposition.stackFor(input.market).llm;
  const jobSignal = input.signal === undefined ? [] : [input.signal];

  // The prompt registry as this job reads it now. One this process could not read leaves every
  // question unanswered, as a late call does.
  const prompts = await turnPrompts({ market: input.market }).catch(
    (cause: unknown) => {
      logFailure("prompt registry", cause);
      return undefined;
    }
  );
  // The note to a worker sent back is worded from the same view, or the deployed seeds where the
  // registry could not be read, so a retry code alone settles still goes (PRG47, PRG221).
  const notes = prompts ?? (await deployedPromptsView());
  // Its calls carry the version set their questions were worded from (design 7).
  const base = {
    market: input.market,
    correlationHash: input.subject,
    trace: { traceId: input.traceId, artifactSet: prompts?.set },
  };
  // The job's one steering verdict per outside read, before the judge (RSA85), on its own time and
  // under the job's own signal (RSA92): what is unanswered at either is unread, never clean.
  const steering = on
    ? await readSteering(
        llm,
        {
          ...base,
          signal: AbortSignal.any([
            AbortSignal.timeout(steeringMsFor(input.evidence.length)),
            ...jobSignal,
          ]),
        },
        { prompts, evidence: input.evidence, known: input.known, ask: true },
        logFailure
      )
    : undefined;
  // The judge's own time starts once the steering verdicts are in (C9): it ran from before them, so
  // a slow steering read spent the claims' time, and they went unchecked or held for it. The job's
  // own signal still bounds both.
  const ctl: Ctl = {
    ...base,
    signal: AbortSignal.any([
      AbortSignal.timeout(judgeMsFor(input.claims.length)),
      ...jobSignal,
    ]),
  };
  if (steering !== undefined) {
    traceMetric("judge.steering", steering.questions, {
      market: input.market,
      outcome:
        steering.flagged.length > 0
          ? "flagged"
          : steering.unread.length > 0
            ? "unread"
            : "clean",
    });
    await keepAskedSteering(input.taskId, input.evidence, steering.asked);
  }
  const { outcome, judgments, models, steeredSure } = await judgeClaims(
    llm,
    ctl,
    {
      ...input,
      steering,
      // The judge's questions and the system texts they are asked under (batches 1 and 2), from the
      // one view read above: where this process could not read the registry, every question fails
      // as a late call does (PRG34), the system texts with them.
      prompts,
      notes,
      on,
      job: input.taskId,
      subject: input.subject,
      computed: on ? await ownRecordOf(input) : undefined,
    },
    logFailure
  );
  // Which model judged, as a code: one name, "mixed" when a failover split the run (ES6 (e)).
  const model =
    models.length === 1
      ? models[0]
      : models.length > 1
        ? severalModels
        : undefined;
  noteVerdict(input, outcome, judgments, on, startedAt, model);
  input.onJudged?.(judgments, {
    sure: new Set(steeredSure),
    known: steering?.chances ?? input.known ?? new Map(),
    flagged: new Set((steering?.flagged ?? []).map(({ id }) => id)),
    unread: new Set((steering?.unread ?? []).map(({ id }) => id)),
  });
  return outcome;
}

/** On the ledger and the trace, with what it came to and how many of each. Never what it read. */
function noteVerdict(
  input: JudgeRequest,
  outcome: JudgeOutcome,
  judgments: readonly ClaimJudgment[],
  on: boolean,
  startedAt: number,
  model: string | undefined
) {
  const code = on ? outcome.verdict : "off";
  auditLater({
    type: "judge.verdict",
    actor: { kind: "system" },
    subject: input.subject,
    market: input.market,
    channel: input.channel,
    traceId: input.traceId,
    target: { kind: "task", id: input.taskId },
    decision: outcome.action,
    reasonCode: code,
    itemCount: judgments.length,
  });
  traceSpan("judge.check", {
    startedAt,
    outcome: outcome.action === "deliver" ? "ok" : "degraded",
    attributes: { market: input.market, stage: code },
  });
  traceMetric("judge.verdict", 1, {
    market: input.market,
    outcome: outcome.action,
    id: code,
    model,
  });
  traceMetric("judge.latency", Date.now() - startedAt, {
    market: input.market,
  });
  for (const judged of judgments) {
    // Which check steered a claim out, where one did (OWN11): measured by route, no threshold moved.
    // And the kind of evidence it flagged (RSA12), so the next measurement can say whether a page,
    // a search, a file of theirs or the job's own made document was read as steering.
    // One literal object, so the closed-label scan reads every label it may carry (RSA12): an
    // undefined label is left off at the hub.
    traceMetric("judge.claim", 1, {
      market: input.market,
      outcome: judged.state,
      id: judged.reason,
      model,
      by: judged.by,
      kind: judged.on,
    });
  }
}
