/**
 * What a worker has left at its hand-back, for whether it may be sent back for one more go
 * (decision LQC1). The row's `spentMicros` is taken at each step's gate, before that step's call, so
 * at a hand-back it leaves out the very call that made it: the live job of 2026-12-02 held about
 * 145,410 on its row at 10 of 12 steps while its hand-back's own call, 108,204 micros, sat on the
 * cost ledger alone. By the row it had room for a retry, the retry was taken, and its first step's
 * gate, which reads the ledger, stopped it on its budget with nothing said. Every send-back reads
 * its room here, as that gate will: the ledger on the job's trace, and a step priced at the larger
 * of its average and the last step's cost (OJ-3).
 */
import { productionComposition } from "@compose/production";
import { costLimits, routeDeadlines } from "@config/settings";
import { ownEntry } from "@core/control-plane/decide";
import { workerRouteOf } from "@core/orchestration/kinds";
import type { LlmRoute } from "@core/control-plane/types";
import { db } from "@db";
import { spentOnTrace } from "@db/services/routine-spend";
import type { TaskRow } from "@db/services/tasks";
import { logFailure } from "../messaging/trace";

export interface WorkerRoomNow {
  readonly stepsUsed: number;
  readonly stepLimit: number;
  readonly spentMicros: number;
  readonly budgetMicros: number;
  readonly lastStepMicros: number;
  /** One more step can run and end before the wrap-up (`timeForAStep`, JN4). */
  readonly timeLeft: boolean;
}

/**
 * Its room now, by the cost ledger and the clock. A ledger that cannot be read leaves no room, so
 * nothing is sent back on a guess: the hand-back it made is taken and judged as it is. Time is part
 * of it (JN4): every send-back and retry reads its room here, so each reads the deadline as the
 * others do, never only the retry.
 */
export async function workerRoomNow(
  task: Pick<
    TaskRow,
    | "stepsUsed"
    | "stepLimit"
    | "spentMicros"
    | "budgetMicros"
    | "market"
    | "traceId"
    | "deadlineAt"
    | "kind"
  >,
  now: number = Date.now()
): Promise<WorkerRoomNow> {
  const room = {
    stepsUsed: task.stepsUsed,
    stepLimit: task.stepLimit,
    budgetMicros: task.budgetMicros,
    timeLeft: timeForAStep(task, now),
  };
  try {
    const { plane } = await productionComposition.source.effective();
    const market = ownEntry(plane.markets, task.market);
    // What the last call cost may still be in the meter's buffer.
    await productionComposition.meter.flush();
    const spentNow = await spentOnTrace(db, {
      traceId: task.traceId,
      unknownCallMicros:
        market?.spend?.unknownCallMicros ?? costLimits.unknownCallMicros,
    });
    const spentMicros = Math.max(task.spentMicros, spentNow);
    return {
      ...room,
      spentMicros,
      lastStepMicros: spentMicros - task.spentMicros,
    };
  } catch (cause) {
    logFailure("retry room", cause);
    return {
      ...room,
      spentMicros: Math.max(task.spentMicros, task.budgetMicros),
      lastStepMicros: 0,
    };
  }
}

/** How long a worker near its deadline gets to write up what it has (`decideStep`'s `wrapUpMs`). */
export const workerWrapUpMs = 20_000;

/** Each route a worker can think on, by its whole budget for one call (`routeDeadlines`). */
const stepBudgets: Readonly<
  Partial<Record<LlmRoute, { readonly budgetMs: number }>>
> = {
  reply: routeDeadlines.reply,
  coordinator: routeDeadlines.coordinator,
  deep: routeDeadlines.deep,
  browserWorker: routeDeadlines.browserWorker,
};

/** The longest one model step of a worker of this kind may take: its route's whole budget. */
function stepMsOf(kind: string) {
  return (stepBudgets[workerRouteOf(kind)] ?? routeDeadlines.deep).budgetMs;
}

/**
 * When a long call a worker makes must end (decision LQC9): at its own limit, and never later than
 * the job's deadline less the room its hand-back needs, the wrap-up's own time and one model step
 * on the kind's route (`routeDeadlines`), so a call that ends there says how far it got while the
 * job can still hand it back. A count started late on a connector job (6 minutes) with its own 150
 * s ran past the job's deadline; the sweep then ended the job as failed and everything it read was
 * lost. At or before `now`, no time is left for the call at all.
 */
export function longCallEndOf(
  task: Pick<TaskRow, "deadlineAt" | "kind">,
  now: number,
  ownMs: number
) {
  return Math.min(
    now + ownMs,
    task.deadlineAt.getTime() - workerWrapUpMs - stepMsOf(task.kind)
  );
}

/**
 * Whether one more step of a worker can run and end before its job's wrap-up (JN4): the deadline
 * less the wrap-up's own time and one model step on the kind's route, as a long call's end is
 * reckoned (`longCallEndOf`), is still ahead. A send-back made inside that last stretch asked for
 * work the next step's gate could not let run, or that ran past the deadline: its hand-back had been
 * refused and never saved, so what it found was lost.
 */
function timeForAStep(task: Pick<TaskRow, "deadlineAt" | "kind">, now: number) {
  return longCallEndOf(task, now, Number.POSITIVE_INFINITY) > now;
}
