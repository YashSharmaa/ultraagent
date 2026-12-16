/**
 * Where a booking got to, as the browser's own code read it off its pages (decision VC2), for the
 * worker that sent it: a workflow step, since `run_browser` runs as a workflow whose body reads no
 * database. Null when there is none, or it cannot be read, so the result goes on without it.
 */
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import { lastOptions, lastStage } from "@core/orchestration/report";
import type { KeptOptions } from "@core/orchestration/report";
import type { StageOutcome } from "@core/browser/stage";
import { logFailure } from "../messaging/trace";
import { taskWorkerIdentity } from "./identity";

/** For the worker whose session this is; none for a turn that ran the browser itself. */
export async function stageOfTask(
  auth: Parameters<typeof taskWorkerIdentity>[0]
): Promise<StageOutcome | null> {
  "use step";
  try {
    const worker = taskWorkerIdentity(auth);
    if (!worker) return null;
    return lastStage(await evidenceOfTask(db, worker.taskId)) ?? null;
  } catch (cause) {
    logFailure("browser stage", cause);
    return null;
  }
}

/**
 * The options the browser read on this job, as code kept them off its pages (decision RV3), for
 * the worker that sent it. Null when there are none, or they cannot be read.
 */
export async function optionsOfTask(
  auth: Parameters<typeof taskWorkerIdentity>[0]
): Promise<KeptOptions | null> {
  "use step";
  try {
    const worker = taskWorkerIdentity(auth);
    if (!worker) return null;
    return lastOptions(await evidenceOfTask(db, worker.taskId)) ?? null;
  } catch (cause) {
    logFailure("browser options", cause);
    return null;
  }
}
