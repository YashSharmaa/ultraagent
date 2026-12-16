/**
 * Whose job a code tool serves, and so whose files it may reach: read from the job's own row,
 * which our code wrote in `createTask`, and never from anything a model wrote (S-LEAK-5). A worker
 * is a channel session of its own, with no parent, so the framework's "root session" of a tool
 * running under it is the worker's and holds nothing of theirs (eve-integration F2). The job's row
 * names its conversation, so this is the one lookup every tool that brings their files in uses: the
 * code agent's, and the browser's upload when it runs under a worker.
 */
import type { SessionContext } from "eve/context";
import { db } from "@db";
import { readTask } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { taskWorkerIdentity } from "../orchestration/identity";
import type { TaskWorkerIdentity } from "../orchestration/identity";

type SessionAuth = SessionContext["session"]["auth"];

export interface JobScope {
  readonly worker: TaskWorkerIdentity;
  readonly task: TaskRow;
  /** Their conversation, from the job's row: the only conversation whose files it may read. */
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  /** The job's root, which its made files go with. */
  readonly rootId: string;
}

/**
 * The job this session works for, or undefined outside one. A row whose market is not the one the
 * session's own attributes carry is refused too: both were written by our code, and they agree.
 */
export async function jobScope(
  auth: SessionAuth
): Promise<JobScope | undefined> {
  const worker = taskWorkerIdentity(auth);
  if (!worker) return undefined;
  const task = await readTask(db, worker.taskId);
  if (!task || task.market !== worker.market) return undefined;
  return {
    worker,
    task,
    conversationId: task.conversationId,
    userId: task.userId,
    market: task.market,
    rootId: worker.rootId,
  };
}

/** Said when a tool that needs a job's files runs anywhere else. */
export const outsideAJob =
  "This works only inside a code job for someone, on their own conversation's files.";
