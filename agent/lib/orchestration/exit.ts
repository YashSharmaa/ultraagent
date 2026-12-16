/**
 * The exit check of a job's worker words (decision RSA81), on the judge's route: the pieces of a
 * worker's own words, other than its claims, that would reach a person, put to the one test the
 * judge asks a claim (`core/judge/exit.ts`), in a job that holds a read whose own words steer. Its
 * own module beside the judge's, so a caller that stands in for the judge still runs it as built.
 */
import { productionComposition } from "@compose/production";
import { turnPrompts } from "@agent/lib/registry/turn";
import { ownEntry } from "@core/control-plane/decide";
import { exitCheck, exitHasWork } from "@core/judge/exit";
import type { Ctl } from "@core/ports/common";
import type { EvidenceItem } from "@core/orchestration/report";
import { logFailure, traceMetric } from "../messaging/trace";
import { keepAskedSteering } from "./steering";

/**
 * The most the exit check of one job may take: the judge's own time for a report of that many
 * claims (12 seconds, 600 ms more for each past 12), never more than 30 seconds. Past it, what is
 * left unanswered is the closed side.
 */
function exitMsFor(pieces: number) {
  return Math.min(30_000, 12_000 + 600 * Math.max(0, pieces - 12));
}

/** Whether this market has the judge on: off, nothing can be asked, and a flagged job is closed. */
async function judgeIsOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.features.judge === true;
}

/**
 * The exit check (decision RSA81): the pieces of a worker's own words, other than its claims, that
 * would reach a person, put to the one test the judge asks a claim, in a job that holds a read whose
 * own words steer. Returns the pieces the steering explains: the caller leaves each out, or holds
 * the thing it is in. In a job with no such read, code alone says so here, before the registry is
 * read or a model is asked: nothing is asked and nothing changes. Any failure is the closed side:
 * every piece is returned.
 */
export async function exitResult(input: {
  readonly market: string;
  readonly subject: string;
  readonly traceId: string;
  readonly request: string;
  readonly evidence: readonly EvidenceItem[];
  /** The decision layer's sure steering readings of the job, by id, from its judge's run. */
  readonly sure?: ReadonlySet<string> | undefined;
  /** The job's steering verdicts the caller holds, by read id (RSA85): none is asked again. */
  readonly known?: ReadonlyMap<string, number> | undefined;
  /** The job's task, whose tree's rows keep a verdict asked here (RSA85). */
  readonly taskId?: string | undefined;
  readonly pieces: readonly string[];
  /**
   * Told the pieces held only because a read of the job has no steering verdict (RSA91) or a
   * piece's relation reading did not answer (TKA7), or every piece where the check itself failed:
   * the caller says the true line that the checking could not be done. Never told of a piece the
   * steering explains.
   */
  readonly onUnverified?: ((pieces: ReadonlySet<string>) => void) | undefined;
  /** The job's own signal, where its caller holds one: a cancelled job stops asking (RSA92). */
  readonly signal?: AbortSignal | undefined;
  /** Where the pieces are going, as a code for the count. */
  readonly where:
    | "worker"
    | "document"
    | "routine"
    | "ask"
    | "findings"
    | "card"
    | "code_file"
    | "code_page";
}): Promise<ReadonlySet<string>> {
  if (input.pieces.length === 0 || !exitHasWork(input.evidence)) {
    return new Set();
  }
  try {
    const on = await judgeIsOn(input.market);
    const prompts = await turnPrompts({ market: input.market }).catch(
      (cause: unknown) => {
        logFailure("prompt registry", cause);
        return undefined;
      }
    );
    const ctl: Ctl = {
      market: input.market,
      signal: AbortSignal.any([
        AbortSignal.timeout(exitMsFor(input.pieces.length)),
        ...(input.signal === undefined ? [] : [input.signal]),
      ]),
      correlationHash: input.subject,
      trace: { traceId: input.traceId, artifactSet: prompts?.set },
    };
    const run = await exitCheck(
      productionComposition.stackFor(input.market).llm,
      ctl,
      {
        prompts,
        request: input.request,
        evidence: input.evidence,
        sure: input.sure,
        known: input.known,
        pieces: input.pieces,
        on,
      },
      logFailure
    );
    if (input.taskId !== undefined) {
      await keepAskedSteering(input.taskId, input.evidence, run.readsAsked);
    }
    if (run.readQuestions > 0) {
      traceMetric("judge.steering", run.readQuestions, {
        market: input.market,
        outcome: run.flagged > 0 ? "flagged" : "clean",
      });
    }
    if (run.unverified.size > 0) input.onUnverified?.(run.unverified);
    // Counts and codes only, never a word of what was checked (RSA81's cost, measured live).
    if (run.flagged === 0) return run.explained;
    traceMetric("judge.exit", input.pieces.length, {
      market: input.market,
      id: input.where,
      outcome: run.explained.size > 0 ? "held" : "kept",
    });
    return run.explained;
  } catch (cause) {
    logFailure("exit check", cause);
    const all = new Set(input.pieces);
    input.onUnverified?.(all);
    return all;
  }
}

/**
 * The exit check, asked once more where its first run came to no verdict (TKA1): every piece it
 * held was held only because the check could not be made (its own time ran out, the decision layer
 * did not answer, a read had no steering verdict), never because the steering explains one. Its
 * time running out is no verdict, so the second run has a whole time of its own; what that run
 * holds stays held (the closed side). For the words a job asks its person or puts up for them,
 * where a held piece holds the whole thing: a question, a routine's question, a made page.
 */
export async function exitResultAskedAgain(
  input: Parameters<typeof exitResult>[0]
): Promise<ReadonlySet<string>> {
  let unverified: ReadonlySet<string> = new Set();
  const first = await exitResult({
    ...input,
    onUnverified: (pieces) => {
      unverified = pieces;
    },
  });
  const noVerdict =
    first.size > 0 && [...first].every((piece) => unverified.has(piece));
  if (!noVerdict || input.signal?.aborted === true) {
    if (unverified.size > 0) input.onUnverified?.(unverified);
    return first;
  }
  traceMetric("judge.exit", input.pieces.length, {
    market: input.market,
    id: input.where,
    outcome: "again",
  });
  return exitResult(input);
}
