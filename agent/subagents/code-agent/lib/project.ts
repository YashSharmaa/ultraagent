/**
 * What a code job's machine starts from (HX-D's project per conversation, HX24 and AD10), asked by
 * the code agent's sandbox as the machine is made. The conversation comes from the job's own task
 * row, which our code wrote, never from anything a model said (S-LEAK-5); a job that continues an
 * earlier one names it only through our own mark. Where no project can be had, the machine starts
 * with only its template's files, and nothing it makes is saved as the project's.
 */
import { codeKind } from "@core/orchestration/kinds";
import { projectForJob } from "@agent/lib/compute/snapshot";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { db } from "@db";
import { noteContinues } from "@db/services/compute-projects";
import { readTask } from "@db/services/tasks";
import { continuedTaskOf } from "./continues";

export async function projectOfJob(input: {
  readonly auth: Parameters<typeof taskWorkerIdentity>[0];
  readonly market: string;
}) {
  const worker = taskWorkerIdentity(input.auth);
  if (worker?.kind !== codeKind) return undefined;
  try {
    const task = await readTask(db, worker.taskId);
    if (!task) return undefined;
    const earlier = continuedTaskOf(task.assignment);
    if (earlier !== undefined) {
      // Before the machine's base is chosen, so it starts from what that job left. Once only: a
      // job's own row keeps the first choice, and one of another conversation is refused there.
      await noteContinues(db, {
        taskId: task.id,
        conversationId: task.conversationId,
        continues: earlier,
        at: Date.now(),
      }).catch((cause: unknown) => {
        logFailure("code continues", cause);
      });
    }
    // Whole, so the machine's session records what its save is offered against, and the project
    // keeps what this job made when the session ends (the compare-and-swap). Its spec alone would
    // only put the project back, and nothing a job made would ever reach the next one.
    return await projectForJob({
      conversationId: task.conversationId,
      market: input.market,
      taskId: task.id,
    });
  } catch (cause) {
    logFailure("code project", cause);
    return undefined;
  }
}
