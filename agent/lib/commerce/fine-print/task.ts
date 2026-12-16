/**
 * What the fine-print check found on the stores the browser read (decision FP5), for the worker
 * that sent it: a workflow step, since `run_browser` runs as a workflow whose body reads no
 * database. Empty when there is none, or it cannot be read, so the result goes on without it.
 */
import type { SessionContext } from "eve/context";
import { finePrintNote, finePrintsOf } from "@core/commerce/fine-print";
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import { logFailure } from "../../messaging/trace";
import { taskWorkerIdentity } from "../../orchestration/identity";

/** For the worker whose session this is; none for a turn that ran the browser itself. */
export async function finePrintOfTask(
  auth: SessionContext["session"]["auth"]
): Promise<readonly ReturnType<typeof finePrintNote>[]> {
  "use step";
  try {
    const worker = taskWorkerIdentity(auth);
    if (!worker) return [];
    return finePrintsOf(await evidenceOfTask(db, worker.taskId)).map(
      finePrintNote
    );
  } catch (cause) {
    logFailure("fine print", cause);
    return [];
  }
}
