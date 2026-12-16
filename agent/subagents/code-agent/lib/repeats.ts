/**
 * Count a failed command or cell that failed the same way before in this job (CH-REPEAT-COUNT's
 * count, decision CJ4): read the job's own run records, key each failure as
 * `core/compute/repeat-failure.ts` does, and count `tool.repeat_failure` by how many there are now.
 * A first failure counts nothing. Counting never changes what the tool hands back, and a count that
 * cannot be made is lost in the logs, never in the run.
 */
import {
  cellFailureKey,
  commandFailureKey,
  repeatBucketOf,
} from "@core/compute/repeat-failure";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import type { recordEvidence } from "@agent/lib/orchestration/worker";
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";

const keyOf = {
  bash: commandFailureKey,
  python_session: cellFailureKey,
} as const;

export async function noteRepeatFailure(
  context: Parameters<typeof recordEvidence>[0],
  tool: keyof typeof keyOf,
  evidenceId: string | undefined
) {
  const worker = taskWorkerIdentity(context.session.auth);
  if (!worker || evidenceId === undefined) return;
  try {
    const evidence = await evidenceOfTask(db, worker.taskId);
    const own = evidence.find((item) => item.id === evidenceId);
    const key = own === undefined ? undefined : keyOf[tool](own.text);
    if (key === undefined) return;
    const same = evidence.filter(
      (item) =>
        item.kind === "execution" &&
        item.source === tool &&
        keyOf[tool](item.text) === key
    ).length;
    const state = repeatBucketOf(same);
    if (state === undefined) return;
    traceMetric("tool.repeat_failure", 1, {
      market: worker.market,
      kind: tool,
      state,
    });
  } catch (cause) {
    logFailure("repeat failure count", cause);
  }
}
