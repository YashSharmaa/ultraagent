/**
 * The code agent's typed reply, settled by our code before the worker reads it (decisions HX20 and
 * HX40). Its money and health figures are held to our own recompute, its made files to the ones
 * this job really kept, and the job is marked as having read what it read: whatever code printed
 * came from someone's files, so it reaches the worker, and the conversation after it, as untrusted
 * (S-INJ-1). The settled claims, gaps and question are kept on the job's record as they are, so
 * the relay hands them back with `reply: "as_settled"` and copies nothing (CH-AS-SETTLED). Steps,
 * because they read the job's record, and run as often as the workflow needs. Nothing but steps
 * lives here: the workflow's bundle keeps a module's other code, and with it every import it
 * reaches.
 */
import { holdUnconfirmedFigures } from "@core/compute/figures";
import { noteFigureHolds } from "@agent/lib/compute/figure-holds";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import {
  noteWorkerRead,
  recordEvidence,
} from "@agent/lib/orchestration/worker";
import { codeRunStartedId } from "@core/orchestration/hand-back";
import { db } from "@db";
import { keepSettledReply } from "@db/services/code-jobs";
import { unsentFilesOfTasks } from "@db/services/files";
import { evidenceOfTask } from "@db/services/tasks";
import { failedCompletion } from "./completion";
import type { CodeCompletion } from "./completion";
import { failedRunLine, stoppedLines, unreadReplyLine } from "./stopped";
import { withoutOfflineClaims } from "./offline";

/**
 * The mark that `run_code` was called for this job (RPL30), once whatever its calls: a relay that
 * hands back before its reply is told to wait for the call at work, not to start another. A mark
 * that cannot be written costs only that: the relay is told to call it.
 */
export async function noteCodeStarted(
  auth: Parameters<typeof taskWorkerIdentity>[0]
): Promise<void> {
  "use step";
  await recordEvidence(
    { session: { auth } },
    {
      kind: "tool_result",
      source: "run_code",
      id: codeRunStartedId,
      text: "run_code was called for this job.",
    }
  ).catch((cause: unknown) => {
    logFailure("code started", cause);
  });
}

/**
 * The reply, read in the workflow's body against its schema: undefined when it was not in the
 * shape it was asked for.
 */
export async function settleCodeReply(
  auth: Parameters<typeof taskWorkerIdentity>[0],
  reply: CodeCompletion | undefined
): Promise<CodeCompletion> {
  "use step";
  await noteWorkerRead(auth, 0).catch((cause: unknown) => {
    logFailure("code taint", cause);
  });
  const worker = taskWorkerIdentity(auth);
  if (!reply) {
    const unread = failedCompletion(unreadReplyLine);
    if (worker) {
      await keepSettledReply(db, {
        taskId: worker.taskId,
        report: {
          claims: unread.claims,
          could_not_check: unread.could_not_check,
        },
      }).catch((cause: unknown) => {
        logFailure("settled reply", cause);
      });
    }
    return unread;
  }
  if (!worker) return reply;
  const [evidence, kept] = await Promise.all([
    evidenceOfTask(db, worker.taskId),
    unsentFilesOfTasks(db, [worker.taskId]),
  ]);
  const keptIds = new Set(kept.map(({ id }) => id));
  const onTheirJob = withoutOfflineClaims(
    reply,
    evidence,
    reply.made_files.filter((id) => keptIds.has(id)).length
  );
  const { report, reasons } = holdUnconfirmedFigures(
    {
      claims: onTheirJob.claims,
      could_not_check: onTheirJob.could_not_check,
      question: onTheirJob.question,
      ranking: onTheirJob.ranking,
    },
    evidence
  );
  noteFigureHolds(worker.market, reasons);
  // Kept as settled, for `finish_task`'s `reply: "as_settled"`. A record that cannot be kept costs
  // only the copy: the relay is told to hand the reply back itself.
  await keepSettledReply(db, { taskId: worker.taskId, report }).catch(
    (cause: unknown) => {
      logFailure("settled reply", cause);
    }
  );
  return {
    ...onTheirJob,
    claims: report.claims,
    could_not_check: report.could_not_check,
    ranking: report.ranking,
    made_files: onTheirJob.made_files.filter((id) => keptIds.has(id)),
  };
}

/** A run that failed or stopped: our own line for it, and the job marked as having read. */
export async function stoppedCodeReply(
  auth: Parameters<typeof taskWorkerIdentity>[0],
  message: string
): Promise<CodeCompletion> {
  "use step";
  await noteWorkerRead(auth, 0).catch((cause: unknown) => {
    logFailure("code taint", cause);
  });
  const ours = Object.values(stoppedLines).find((line) =>
    message.includes(line)
  );
  const failed = failedCompletion(ours ?? failedRunLine);
  // A held run says why as its gap, so the job ends as its own stop and never as an empty failure
  // that offers a retry the hold would refuse again (S18). The line is ours, never a model's.
  const stopped =
    ours === stoppedLines.screen_hold
      ? { ...failed, could_not_check: [stoppedLines.screen_hold] }
      : failed;
  const worker = taskWorkerIdentity(auth);
  if (worker) {
    await keepSettledReply(db, {
      taskId: worker.taskId,
      report: {
        claims: stopped.claims,
        could_not_check: stopped.could_not_check,
      },
    }).catch((cause: unknown) => {
      logFailure("settled reply", cause);
    });
  }
  return stopped;
}
