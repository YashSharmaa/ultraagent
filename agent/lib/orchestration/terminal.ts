/**
 * What the record says about work. Every task has one start and one end on the ledger, the trace
 * and the counters, with codes and no words, and this is the one place either is written.
 */
import { jobEndingOf } from "@core/orchestration/task";
import { db } from "@db";
import { modelCallsOnTrace } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import {
  auditLater,
  logFailure,
  traceMetric,
  traceSpan,
  withTrace,
} from "../messaging/trace";
import { countUsage } from "../usage/count";
import { settleJobCardSoon } from "./status";
import { settleErrandOfTask } from "../errands/settle";

export function noteTaskStarted(task: TaskRow) {
  auditLater({
    type: "task.started",
    actor: { kind: "agent" },
    subject: task.subjectHash,
    market: task.market,
    channel: task.channel,
    traceId: task.traceId,
    target: { kind: "task", id: task.id },
    reasonCode: task.kind,
    dedupeKey: `task.started:${task.id}:${String(task.attempts)}`,
  });
  // The queue before its first claim, which `task.wall_ms` leaves out: each claim resets
  // `startedAt` (OR-INSTRUMENTS, IN17).
  if (task.attempts === 1 && task.startedAt) {
    traceMetric(
      "task.queue_ms",
      Math.max(0, task.startedAt.getTime() - task.createdAt.getTime()),
      { market: task.market, kind: task.kind }
    );
  }
  traceMetric("task.started", 1, {
    market: task.market,
    kind: task.kind,
  });
  countUsage(task.subjectHash, task.market, {
    type: "task",
    at: (task.startedAt ?? task.createdAt).getTime(),
    kind: task.kind,
    phase: "started",
  });
}

/** One end per task. A race for it is settled in the row, before this runs. */
export function noteTaskEnded(task: TaskRow) {
  // Its card shows how it ended, on whichever replica ended it (LM5).
  settleJobCardSoon(task);
  // And its errand, which keeps its plan only where a "keep going" can pick it up (ER1, ER8).
  settleErrandOfTask(task);
  const startedAt = (task.startedAt ?? task.createdAt).getTime();
  const endedAt = task.finishedAt?.getTime() ?? Date.now();
  withTrace({ traceId: task.traceId }, () => {
    auditLater({
      type: "task.ended",
      actor: { kind: "worker" },
      subject: task.subjectHash,
      market: task.market,
      channel: task.channel,
      traceId: task.traceId,
      target: { kind: "task", id: task.id },
      decision: task.status,
      reasonCode: task.stopReason ?? task.verdict ?? task.kind,
      itemCount: task.stepsUsed,
      dedupeKey: `task.ended:${task.id}`,
    });
    traceSpan("job.background", {
      startedAt,
      endedAt,
      outcome:
        task.status === "done"
          ? "ok"
          : task.status === "cancelled"
            ? "skipped"
            : "failed",
      errorTag: task.stopReason ?? undefined,
      attributes: {
        market: task.market,
        channel: task.channel,
        stage: task.kind,
        // How it ended, for every ending: its row's stop reason, `finished` for a result, and
        // `unrecorded` for an ending that left none, which no count should ever show (BW24).
        stop_reason: jobEndingOf(task),
      },
    });
    traceMetric("task.ended", 1, {
      market: task.market,
      kind: task.kind,
      outcome: task.status,
      id: task.stopReason ?? task.verdict ?? undefined,
    });
    traceMetric("task.wall_ms", endedAt - startedAt, {
      market: task.market,
      kind: task.kind,
      outcome: task.status,
    });
    // From created to ended, the queue and every earlier try included (OR-INSTRUMENTS, IN17).
    traceMetric(
      "task.e2e_ms",
      Math.max(0, endedAt - task.createdAt.getTime()),
      { market: task.market, kind: task.kind, outcome: task.status }
    );
  });
  // Every model call on its trace by route, the browser child and the code agent included, where
  // `task.ended`'s count is the worker's own steps (IN17). Off the path: nothing waits on it, and it
  // reads a few seconds on, once the last calls' cost rows have left the meter's buffer.
  setTimeout(() => {
    void countCallsOfTask(task).catch((cause: unknown) => {
      logFailure("task calls", cause);
    });
  }, callsSettleMs).unref();
  // A job that came good is a job done for them; its wall time is their agent minutes (OV8).
  countUsage(task.subjectHash, task.market, {
    type: "task",
    at: endedAt,
    kind: task.kind,
    phase: task.status === "done" ? "done" : "ended",
    wallMs: Math.max(0, endedAt - startedAt),
  });
}

/** How long after a task's end its calls are counted: the meter writes its rows within a second. */
const callsSettleMs = 5000;

/** A task's model calls by route, read from its own trace's cost rows (OR-INSTRUMENTS, IN17). */
async function countCallsOfTask(task: TaskRow) {
  const rows = await modelCallsOnTrace(db, task.traceId);
  withTrace({ traceId: task.traceId }, () => {
    for (const { route, calls } of rows) {
      traceMetric("task.calls", calls, {
        market: task.market,
        kind: task.kind,
        route: route ?? undefined,
      });
    }
  });
}
