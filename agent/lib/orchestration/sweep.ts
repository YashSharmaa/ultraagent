/**
 * What happens when the process running a worker died, each minute and from any replica. Each step
 * is one atomic claim, so they can all run this. Read-only work starts again, once, with a fresh
 * deadline. A browser job is taken up again once from where code read it had got to, unless a
 * press that commits went through or might have (decision NL2): work that can change something is
 * never done twice on a guess. Anything else gets one honest line.
 */
import type { ScheduleToFn } from "eve/schedules";
import { workerKinds } from "@core/orchestration/kinds";
import { taskKindSchema } from "@core/orchestration/kinds";
import {
  browserProgressOf,
  mayResumeBrowser,
  pendingPressStage,
} from "@core/orchestration/recovery";
import type { ConcludeStage } from "@core/telemetry/counters";
import { taskRecovery } from "@config/settings";
import { db } from "@db";
import {
  claimConclusion,
  deleteEvidenceOfEnded,
  evidenceOfTask,
  listPastDeadline,
  listSessionsToRetire,
  listSilentTasks,
  listStaleWorkers,
  listUndelivered,
  requeueWorker,
  saveEvidence,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { logFailure, traceMetric, withTrace } from "../messaging/trace";
import type { FailurePlace } from "@core/telemetry/failure-places";
import {
  closeBrowsersOfTask,
  noteTo,
  retireWorker,
  startQueued,
} from "./control";
import { deliverIfFinished } from "./fan-in";
import {
  deliverSecondLooks,
  endStuckSecondLooks,
  startSecondLooks,
} from "./second-look";
import { concludeWorker, endFailedWorker, stopWorker } from "./outcome";
import { mostStatusLines, saySilence, silenceMs } from "./status";

const batch = 25;
const unansweredAfterMs = 24 * 60 * 60 * 1000;
/** The tries a dead read-only worker gets, the first of them included. */
const mostAttempts = 2;
/** The longest one recovery may hold the tick (RSA24): `taskRecovery` in config/settings.ts. */
const { recoveryMostMs } = taskRecovery;

/**
 * The tries a worker has had that a death could end: its claims, less those a pause took back
 * (OR-RESUME-RECORDS (b)). A resumed pause is no crash, so it never spends the crash retry.
 */
function triesOf(task: Pick<TaskRow, "attempts" | "pauses">) {
  return task.attempts - task.pauses;
}

export interface TaskSweepLimits {
  /** Treat any worker as dead with no progress for this long, for a test that cannot wait. */
  readonly staleAfterMs?: number | undefined;
  readonly silentAfterMs?: number | undefined;
  /** `recoveryMostMs`, shorter, for a test that cannot wait. */
  readonly recoveryMostMs?: number | undefined;
}

function staleAfterOf(task: Pick<TaskRow, "kind">) {
  const kind = taskKindSchema.safeParse(task.kind);
  return kind.success ? workerKinds[kind.data].staleAfterMs : 180_000;
}

/** The soonest any kind's worker can be called dead, so the sweep reads all of those. */
const soonestStaleMs = Math.min(
  ...Object.values(workerKinds).map((kind) => kind.staleAfterMs)
);

/**
 * The longest any kind's worker may go quiet: the sweep's own try at a conclusion is spent only
 * once it has shown nothing for this long (cold check of RSA21). A try cut at `recoveryMostMs` runs
 * on, and a browser job's 30 s stale time would else end it as lost at the next tick (the cron's or
 * a `tickSoon`'s) while it was still running and about to answer.
 */
const longestStaleMs = Math.max(
  ...Object.values(workerKinds).map((kind) => kind.staleAfterMs)
);

function deadlineOf(task: Pick<TaskRow, "kind">, now: number) {
  const kind = taskKindSchema.safeParse(task.kind);
  return new Date(
    now +
      (kind.success
        ? workerKinds[kind.data].deadlineMs
        : workerKinds.research.deadlineMs)
  );
}

/**
 * Whether a worker's process has gone: no progress of its own or of its child for its kind's
 * time. Waiting on the person is not counted against it, because every move of the task sets
 * its progress, the answer that resumes it included.
 */
export function workerIsStale(
  task: Pick<TaskRow, "kind" | "progressAt">,
  now: number,
  limit?: number
) {
  return (
    now - (task.progressAt?.getTime() ?? 0) >= (limit ?? staleAfterOf(task))
  );
}

/**
 * A browser job whose worker died is taken up again, once, when nothing that commits them was
 * pressed or might have been (NL2). Its old browsers close first, so nothing of the old try is left
 * to press anything; its session is retired once the next try has the task (`startWorker`), which
 * is told how far the old one got (`resumeNote`).
 */
async function resumeBrowserJob(task: TaskRow, now: number) {
  const progress = browserProgressOf(await evidenceOfTask(db, task.id));
  const decision = mayResumeBrowser({
    progress,
    attempts: triesOf(task),
    mostAttempts,
  });
  traceMetric("task.resume", 1, {
    market: task.market,
    outcome: decision.resume ? "resumed" : decision.why,
  });
  if (!decision.resume) {
    // Died in a press's window: what it may have pressed is kept as a stage nothing confirmed, so
    // the one honest line names it and says to check before trying again (NL2, VC1).
    if (progress.pressed && progress.stage?.stage !== "confirmed") {
      await saveEvidence(db, {
        taskId: task.id,
        items: [
          {
            id: `stage-${progress.pressed.evidenceId}`,
            kind: "stage",
            source: "browser_stage",
            url: progress.pressed.url,
            text: JSON.stringify(pendingPressStage(progress.pressed)),
          },
        ],
      });
    }
    return stopWorker(task, "failed", "worker_died");
  }
  await closeBrowsersOfTask(task.id).catch((cause: unknown) => {
    logFailure("task resume browsers", cause);
  });
  return (
    (await requeueWorker(db, {
      taskId: task.id,
      now,
      deadlineAt: deadlineOf(task, now),
    })) !== undefined
  );
}

/** How far the sweep's own try at a conclusion got, read when its time limit cuts it (RSA23). */
interface Reached {
  last?: ConcludeStage | undefined;
}

function countConclusion(
  task: Pick<TaskRow, "market" | "kind">,
  outcome: "conclude" | "concluded" | "cut" | "spent" | "late",
  stage?: ConcludeStage
) {
  traceMetric("task.requeue", 1, {
    market: task.market,
    kind: task.kind,
    outcome,
    stage,
  });
}

/**
 * Ends a job whose conclusion never ended as failed (RSA20, RSA22): its worker finished but nothing
 * could be checked and said, so the person hears it did not finish and may start it again, never
 * silence. Counted only where this move is the one that ended it.
 */
async function endUnconcluded(task: TaskRow, outcome: "spent" | "late") {
  const ended = await stopWorker(task, "failed", "worker_died");
  if (ended) countConclusion(task, outcome);
  return ended;
}

/**
 * A worker that finished and whose conclusion never ended: the report is on its row, so the judge's
 * part can be redone, once (RSA20, RSA21). Its first try was its own; the sweep takes it for one
 * more, counted on its row before it starts, so a try that never returns or a process lost inside
 * it still counts. Once that one is spent too, it ends as failed and the person is told it did not
 * finish, never left to be concluded again on every tick.
 */
async function concludeAgain(
  task: TaskRow,
  now: number,
  quietMs: number,
  reached: Reached
) {
  // Stale by its kind, and never sooner than a try's own limit: a browser job's 30 s would else
  // read the sweep's own try, still within its time, as spent.
  const claimed = await claimConclusion(db, {
    taskId: task.id,
    now: Date.now(),
    staleBefore: new Date(now - quietMs),
    spentBefore: new Date(now - Math.max(quietMs, longestStaleMs)),
  });
  if (claimed === undefined) return false;
  if (claimed === "spent") return endUnconcluded(task, "spent");
  await concludeWorker(task.id, {
    canContinue: false,
    reached: (stage) => {
      reached.last = stage;
      countConclusion(task, "conclude", stage);
    },
  });
  countConclusion(task, "concluded", reached.last);
  return true;
}

async function recoverWorker(
  task: TaskRow,
  now: number,
  limits: TaskSweepLimits,
  reached: Reached
) {
  const limit = limits.staleAfterMs;
  if (!workerIsStale(task, now, limit)) return false;
  if (task.status === "judging") {
    return concludeAgain(
      task,
      now,
      Math.max(
        limit ?? staleAfterOf(task),
        limits.recoveryMostMs ?? recoveryMostMs
      ),
      reached
    );
  }
  if (task.readOnly && triesOf(task) < mostAttempts) {
    const requeued =
      (await requeueWorker(db, {
        taskId: task.id,
        now,
        deadlineAt: deadlineOf(task, now),
      })) !== undefined;
    // A dead read-only worker taken up again, which nothing counted (OR-INSTRUMENTS, IN17).
    if (requeued) {
      traceMetric("task.requeue", 1, {
        market: task.market,
        kind: task.kind,
        outcome: "died",
      });
    }
    return requeued;
  }
  // A shopping job holds a browser too (SXSY3-1), so it is taken up again as a browser job is.
  if (
    task.kind === "browser" ||
    task.kind === "flight" ||
    task.kind === "shopping"
  ) {
    return resumeBrowserJob(task, now);
  }
  // What our code kept of a code job's work goes, before it is called died (MDF1).
  return endFailedWorker(task, "worker_died");
}

/**
 * One recovery, under its own time limit (RSA24): one that has not ended by then goes on by itself
 * (its moves are conditional, so whatever it does still lands once), and the tick goes on. Counted
 * as cut, with the last stage its conclusion reached, and as a failure of its own place, so /ops
 * shows a tick that was held. A failure inside it is logged as recovery's, never left unhandled.
 */
async function recoverWithin(
  task: TaskRow,
  now: number,
  limits: TaskSweepLimits
) {
  const reached: Reached = {};
  const run = recoverWorker(task, now, limits, reached).catch(
    (cause: unknown) => {
      logFailure("task recovery", cause);
      return false;
    }
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = new Promise<"cut">((resolve) => {
    timer = setTimeout(() => {
      resolve("cut");
    }, limits.recoveryMostMs ?? recoveryMostMs);
  });
  const ended = await Promise.race([run, cut]).finally(() => {
    clearTimeout(timer);
  });
  if (ended !== "cut") return ended;
  countConclusion(task, "cut", reached.last);
  logFailure(
    "task recovery cut",
    new DOMException("A recovery ran past its time.", "TimeoutError")
  );
  return false;
}

/** One at a time keeps a backlog after an outage from arriving as a spike. */
async function oneByOne<TItem, TResult>(
  items: readonly TItem[],
  // One of the closed list's places, so `ops.failure` can count it by name (F9).
  what: FailurePlace,
  work: (item: TItem) => Promise<TResult>
) {
  /* oxlint-disable eslint/no-await-in-loop -- Each of these is a message to a person, or a session stopped. */
  for (const item of items) {
    await work(item).catch((cause: unknown) => {
      logFailure(what, cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

export async function sweepTasks(
  to: ScheduleToFn,
  limits: TaskSweepLimits = {}
) {
  noteTo(to);
  const now = Date.now();
  const stale = await listStaleWorkers(db, {
    before: new Date(now - (limits.staleAfterMs ?? soonestStaleMs)),
    limit: batch,
  });
  // Each under its own limit, and none started once the limit has passed since the first began:
  // the rest stay stale and are the next tick's (RSA24).
  const recoveryEnds = Date.now() + (limits.recoveryMostMs ?? recoveryMostMs);
  await oneByOne(stale, "task recovery", (task) =>
    Date.now() >= recoveryEnds
      ? Promise.resolve(false)
      : withTrace({ traceId: task.traceId }, () =>
          recoverWithin(task, now, limits)
        )
  );
  const late = await listPastDeadline(db, {
    now: new Date(now),
    limit: batch,
    judgingQuietMs: taskRecovery.judgingQuietMs,
  });
  await oneByOne(late, "task deadline", (task) =>
    withTrace({ traceId: task.traceId }, () => {
      // A question nobody answered is theirs to leave, and nothing broke to tell them about.
      if (task.status === "waiting_approval") {
        return now - task.deadlineAt.getTime() > unansweredAfterMs
          ? stopWorker(task, "cancelled", "no_answer")
          : Promise.resolve(false);
      }
      // Its work finished and its conclusion stalled past its time with nothing concluding it
      // (RSA22): it did not finish, and they are told so, as for a worker lost partway through.
      if (task.status === "judging") return endUnconcluded(task, "late");
      return stopWorker(task, "failed", "deadline");
    })
  );
  // Second looks start only behind their real work, and their held messages go when due (SLK4); one
  // still running past its whole time ends as failed (SLK17).
  await endStuckSecondLooks(now, to);
  await startSecondLooks(now);
  await deliverSecondLooks(now);
  const started = await startQueued(to);
  const silent = await listSilentTasks(db, {
    before: new Date(now - (limits.silentAfterMs ?? silenceMs)),
    mostLines: mostStatusLines,
    limit: batch,
  });
  await oneByOne(silent, "task status", (task) =>
    withTrace({ traceId: task.traceId }, () => saySilence(task, now))
  );
  const undelivered = await listUndelivered(db, {
    now: new Date(now),
    limit: batch,
  });
  await oneByOne(undelivered, "task delivery", (task) =>
    deliverIfFinished(task.id)
  );
  const toRetire = await listSessionsToRetire(db, batch);
  await oneByOne(toRetire, "task stop", (task) => retireWorker(to, task));
  await deleteEvidenceOfEnded(db, new Date(now - 60 * 60 * 1000));
  return {
    recovered: stale.length,
    started,
    silent: silent.length,
    delivered: undelivered.length,
    retired: toRetire.length,
  };
}
