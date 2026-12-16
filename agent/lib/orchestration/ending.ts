/**
 * Work a person has put an end to, whichever way they did. Stop, a crisis, an age stop and a
 * deletion all come through here. It ends in the row first, so nothing can start in the gap and no step can follow,
 * and then whatever is running is told to stop. It never throws: none of those can wait on this.
 * False when the end could not be written, so a caller that must can try again.
 */
import { db } from "@db";
import { cancelOpenTasksOfConversations } from "@db/services/tasks";
import {
  dealFlowRunsReading,
  expireChasesOf,
  stopDealFlowRun,
} from "@db/services/investors";
import type { TaskStopReason } from "@core/orchestration/task";
import { logFailure } from "../messaging/trace";
import { retireWorkers } from "./control";
import { noteTaskEnded } from "./terminal";

export async function endWorkOf(input: {
  readonly conversationId?: string | undefined;
  readonly conversationIds?: readonly string[] | undefined;
  /** All of a person's work, for a stop that is about who they are. */
  readonly userIds?: readonly string[] | undefined;
  readonly reason: Extract<
    TaskStopReason,
    "stopped" | "crisis" | "age" | "erased"
  >;
}) {
  const conversationIds = [
    ...(input.conversationIds ?? []),
    ...(input.conversationId ? [input.conversationId] : []),
  ];
  try {
    const ended = await cancelOpenTasksOfConversations(db, {
      conversationIds,
      userIds: input.userIds,
      reason: input.reason,
      now: Date.now(),
    });
    for (const task of ended) noteTaskEnded(task);
    await retireWorkers(ended.filter(({ sessionId }) => sessionId !== null));
    if (input.userIds !== undefined) await stopDealFlowsOf(input.userIds);
    // Their open chases end too, but a crisis pause only holds them, since it ends (finding 42).
    if (input.reason !== "crisis") {
      await expireChasesOf(
        { userIds: input.userIds, conversationIds },
        Date.now()
      );
    }
    return true;
  } catch (cause) {
    logFailure("task end", cause);
    // Whether it ended, for a path that must try again, such as a crisis pause (A2B4).
    return false;
  }
}

/**
 * Deal flow runs still reading for these accounts, stopped: what was read stays on the card, and
 * no deck of theirs is read again (A2B5). A stop, a pause, a crisis and an age stop all end it.
 */
export async function stopDealFlowsOf(userIds: readonly string[]) {
  const theirs = new Set(userIds);
  const runs = (await dealFlowRunsReading()).filter((run) =>
    theirs.has(run.userId)
  );
  /* oxlint-disable eslint/no-await-in-loop -- One run after another, a handful at most. */
  for (const run of runs) await stopDealFlowRun(run.id);
  /* oxlint-enable eslint/no-await-in-loop */
  return runs.length;
}
