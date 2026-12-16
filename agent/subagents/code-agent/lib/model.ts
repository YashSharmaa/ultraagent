/**
 * The code agent's model, asked for before every call it makes, which is where its budget holds
 * (decision HX44). It runs only as a code job's child: anywhere else it has no job to spend from,
 * so it does not run. Each call first reads where the job stands: past its money or its deadline
 * the run stops in our words, and near either the call keeps only what writes up and hands back
 * what it has. Then it binds the job's background route through the market's own gate, exactly as
 * a worker's call is bound, with the job's trace, so every call it makes lands on the job's
 * ledger, and with every tool result held to the one bound (contract section 12, row 17).
 */
import { productionComposition } from "@compose/production";
import { costLimits } from "@config/settings";
import { decideCodeCall } from "@core/compute/budget";
import type { CodeCallDecision } from "@core/compute/budget";
import { ownEntry } from "@core/control-plane/decide";
import type { LlmRoute } from "@core/control-plane/types";
import { codeKind } from "@core/orchestration/kinds";
import { promptCacheKey } from "@agent/lib/messaging/prompt-version";
import { withToolResultsBounded } from "@agent/lib/messaging/tool-results";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import type { TaskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { frameworkSelection } from "@agent/lib/runtime-model";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { db } from "@db";
import { codeJobStanding } from "@db/services/code-jobs";
import { CodeRunStoppedError } from "./stopped";

/** The route the code agent thinks on: the background route, as every worker's (PR8). */
const codeRoute: LlmRoute = "deep";

/**
 * What a call near the job's money or deadline keeps: what writes up the results file, checks it,
 * hands a file back, and the reply itself. No more commands and nothing brought in.
 */
export const wrapUpTools = [
  "read_file",
  "write_file",
  "check_results",
  "hand_back_file",
  "eve__reply",
] as const;

/**
 * What the ledger says the job has spent on its trace now, children and the machine included, with
 * its budget, deadline and state; undefined for a job that is gone. A fan-out reads its money here
 * before each batch (decision CJ1), exactly as the code agent's own calls do.
 */
export async function codeJobSpend(worker: TaskWorkerIdentity) {
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, worker.market);
  // What this run spent a moment ago may still be in the meter's buffer.
  await productionComposition.meter.flush();
  return await codeJobStanding(db, {
    taskId: worker.taskId,
    unknownCallMicros:
      market?.spend?.unknownCallMicros ?? costLimits.unknownCallMicros,
  });
}

/** Where the job stands now, with what the ledger says it spent on its trace, children included. */
async function standingOf(worker: TaskWorkerIdentity): Promise<{
  readonly decision: CodeCallDecision;
  readonly deadlineAt?: number;
}> {
  const standing = await codeJobSpend(worker);
  if (!standing) return { decision: { action: "stop", reason: "gone" } };
  return {
    decision: decideCodeCall({
      now: Date.now(),
      status: standing.status,
      attempt: worker.attempt,
      attempts: standing.attempts,
      spentMicros: standing.spentMicros,
      budgetMicros: standing.budgetMicros,
      deadlineAt: standing.deadlineAt,
    }),
    deadlineAt: standing.deadlineAt,
  };
}

/** The code agent's dynamic model: the job's budget first, then the job's route, gated. */
export async function codeAgentModel(ctx: {
  readonly session: { readonly auth: Parameters<typeof taskWorkerIdentity>[0] };
}) {
  const worker = taskWorkerIdentity(ctx.session.auth);
  // Code runs for a code job's worker and for nobody else (HX1, S-ACT-1).
  if (worker?.kind !== codeKind) throw new CodeRunStoppedError("not_running");
  const { decision, deadlineAt } = await standingOf(worker);
  if (decision.action === "stop")
    throw new CodeRunStoppedError(decision.reason);
  const routing = await resolveTurnRouting(ctx.session.auth);
  const stack = productionComposition.stackFor(routing.market, {
    asDeployment: routing.asDeployment,
  });
  const binding = await stack.llm.runtimeModel(
    {
      route: codeRoute,
      channel: routing.channel,
      // A code job's own session: no person writes into it (PRG225).
      noPerson: true,
      // One stable key for this agent's prompt, so a new job reads the cache like an old one.
      promptCacheKey: `${promptCacheKey}-code`,
      // Near its limits only the write-up may be called, every tool still on the wire so the
      // cached prefix holds (LQC4).
      stepTools: decision.action === "wrap_up" ? wrapUpTools : undefined,
    },
    {
      market: routing.market,
      signal: new AbortController().signal,
      correlationHash: routing.correlationHash,
      deadlineAt,
      // The job's own trace, so every call lands on the job's ledger as `job.code` (J3).
      trace: routing.traceId
        ? {
            traceId: routing.traceId,
            work: routing.work,
            population: routing.population,
            personRef: routing.personRef,
          }
        : undefined,
    }
  );
  const selection = frameworkSelection(binding);
  return {
    ...selection,
    model: withToolResultsBounded(selection.model, undefined),
  };
}
