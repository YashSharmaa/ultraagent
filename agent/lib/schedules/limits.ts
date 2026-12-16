/**
 * A routine's run held to its limits, before every model call it makes (decisions NL11, WT15).
 * Scheduled workers were the only long-running agents and had none of a job's safeguards: a six-hour
 * lease, no step limit and nothing that stopped one at a deadline. Now each run gets a browser job's
 * steps, time and money, its spend read from the cost ledger under its own trace, near the end it
 * keeps only what ends it (`report_outcome`), and past any of them it stops with nothing more said,
 * which leaves the run to be released and tried again as before.
 *
 * A routine that only looks something up and reports back (RV-2, ruling R6) holds read tools only,
 * by construction: each step is offered only what the tools table calls a read, and the decision
 * layer (`routineReadsOnly`, the root agent's approval policy and every slot approval's first
 * check) refuses any other call in its run, whatever the model writes.
 */
import type { ApprovalContext } from "eve/tools/approval";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { costLimits } from "@config/settings";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import { workerKinds } from "@core/orchestration/kinds";
import { decideStep } from "@core/orchestration/limits";
import { routineStepFacts } from "@core/orchestration/routine";
import { db } from "@db";
import { spentOnTrace } from "@db/services/routine-spend";
import {
  beginScheduledRunStep,
  jobOfRun,
} from "@db/services/scheduled-agent-jobs";
import { logFailure, traceMetric } from "../messaging/trace";
import { scheduledRunIdentity } from "./identity";
import { routineTraceId } from "./trace";

/** How long a run near its deadline gets to say what it found, as a job's worker gets. */
const wrapUpMs = 20_000;

/** A routine run's step was refused. It carries no retry signal, so the framework does not retry. */
class RoutineStoppedError extends Error {
  constructor(reason: string) {
    super(`This scheduled run has stopped (${reason}).`);
    this.name = "RoutineStoppedError";
  }
}

/** Only the tool that ends a run, once one is near its limit. */
const endingTools = ["report_outcome"] as const;

/**
 * Tools the table calls reads that do more than read when a routine runs with nobody asked
 * (decision G7V1): `hold_tickets` holds seats on the seller's site up to the press that pays,
 * `run_browser` starts a worker that can press on any site, and `share_live_view` and
 * `send_page_photo` hand a running browser's screen on. Their class stays as it is for a person's
 * own turn; a routine that only looks things up is neither offered them nor let call them.
 */
const readsThatAct: ReadonlySet<string> = new Set([
  "hold_tickets",
  "run_browser",
  "share_live_view",
  "send_page_photo",
]);

/**
 * Every tool the table calls a read, by its exact name, less the reads that act (RV-2, G7V1). A
 * family named by a prefix (`eve__*`) is left out, as is anything the table does not list: a step
 * of a routine that only looks things up is offered less, never more.
 */
const readTools: readonly string[] = Object.entries(controlPlane.tools)
  .filter(
    ([name, entry]) =>
      !name.endsWith("*") &&
      entry.effectClass === "read" &&
      !readsThatAct.has(name)
  )
  .map(([name]) => name);

/** Whether the tools table shows this tool only reads: the positive proof a call needs (RV-2). */
function onlyReadsTool(tool: string) {
  return (
    !readsThatAct.has(tool) &&
    toolEntryOf(controlPlane, tool)?.effectClass === "read"
  );
}

/** The calls already refused and counted, so a call two layers refuse is counted once. */
const refusedCalls = new Set<string>();
const mostRefusedKept = 1000;

function countRefusal(callId: string | undefined, market: string | undefined) {
  if (callId !== undefined) {
    if (refusedCalls.has(callId)) return;
    refusedCalls.add(callId);
    while (refusedCalls.size > mostRefusedKept) {
      const oldest = refusedCalls.values().next().value;
      if (oldest === undefined) break;
      refusedCalls.delete(oldest);
    }
  }
  traceMetric("routine.only_reads_refused", 1, { market });
}

const onlyReadsRefusal = {
  type: "denied",
  reason:
    "This routine only looks things up and reports back, so it cannot do that. Report what you found instead.",
} as const;

/**
 * The decision layer for a routine that only looks something up (RV-2, ruling R6): in its run,
 * any call the tools table does not show to be a read is refused. A read goes at once, with
 * nothing read. Anything else needs its schedule read and shown not to be such a routine, so a
 * schedule that cannot be read, or a run with none, is refused (fail closed); a routine kept
 * before this (`only_reads` false) is left to each tool's own approval, exactly as before.
 * Outside a routine's run it decides nothing. As the root agent's approval policy it runs on every
 * call; it can only add a refusal, never remove a gate.
 */
export function routineReadsOnly(
  context: Pick<ApprovalContext, "session" | "toolName"> &
    Partial<Pick<ApprovalContext, "callId">>
) {
  const run = scheduledRunIdentity(context.session.auth);
  if (!run || onlyReadsTool(context.toolName)) return undefined;
  return jobOfRun(run.runId).then(
    (job) => {
      if (job?.onlyReads === false) return undefined;
      countRefusal(context.callId, job?.market ?? undefined);
      return onlyReadsRefusal;
    },
    (cause: unknown) => {
      logFailure("routine reads", cause);
      countRefusal(context.callId, undefined);
      return onlyReadsRefusal;
    }
  );
}

/** What this call may hold on the wire, and when it must be done by. */
interface RoutineStep {
  readonly onlyTools?: readonly string[] | undefined;
  /** Near a limit, what alone may be called, every other tool still on the wire (LQC4). */
  readonly stepTools?: readonly string[] | undefined;
  /** Epoch ms. Adapters stop retrying past it. */
  readonly deadlineAt: number;
  /**
   * The conversation the door wrote its record of this run's messages under: the routine's own
   * chat, or none for a routine on the framework's own channel (PRG250, PRG261).
   */
  readonly ledger: { readonly conversationId: string | null };
}

export async function beforeRoutineStep(run: {
  readonly runId: string;
  readonly leaseToken: string;
  /** The market it runs in, for what a call nobody could price counts as. */
  readonly market?: string | undefined;
}): Promise<RoutineStep> {
  const now = Date.now();
  const counted = await beginScheduledRunStep(run.runId, run.leaseToken);
  if (!counted) throw new RoutineStoppedError("lease");
  const facts = routineStepFacts({
    now,
    // It was just counted, and this is the step it was counted for.
    stepsUsed: counted.stepsUsed - 1,
    startedAt: (counted.startedAt ?? counted.createdAt).getTime(),
  });
  // What it has spent is what the cost ledger holds under its own trace (decision WT15).
  const { plane } = await productionComposition.source.effective();
  const market =
    run.market === undefined ? undefined : ownEntry(plane.markets, run.market);
  await productionComposition.meter.flush();
  const trace = routineTraceId(run.runId);
  const spentMicros =
    trace === undefined
      ? 0
      : await spentOnTrace(db, {
          traceId: trace,
          unknownCallMicros:
            market?.spend?.unknownCallMicros ?? costLimits.unknownCallMicros,
        });
  const decision = decideStep({
    ...facts,
    spentMicros,
    // A routine run gets a browser job's money, as it gets its steps and its time (NL11).
    budgetMicros: workerKinds.browser.budgetMicros,
    stepMarginMicros: market?.tasks.stepMarginMicros ?? 0,
    wrapUpMs,
    handBackCalls: 1,
  });
  if (decision.action === "stop")
    throw new RoutineStoppedError(decision.reason);
  const ledger = { conversationId: counted.ledgerConversation };
  if (decision.action === "wrap_up") {
    // The same tools on the wire as its steps before, so the cached prefix holds, and only its
    // report callable (LQC4).
    return {
      onlyTools: counted.onlyReads ? readTools : undefined,
      stepTools: [...endingTools],
      deadlineAt: facts.deadlineAt,
      ledger,
    };
  }
  // A routine that only looks things up is offered reads alone (RV-2); one kept before this, as
  // before. What the model is offered narrows the wire; what it may call is `routineReadsOnly`'s.
  return counted.onlyReads
    ? { onlyTools: readTools, deadlineAt: facts.deadlineAt, ledger }
    : { deadlineAt: facts.deadlineAt, ledger };
}
