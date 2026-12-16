/**
 * What they keep with us about themselves and their work, read for a strategy or a plan of theirs
 * as its worker was told it (decision OWN47, `keptFactsOf`): what a plan of ours and a suggestion
 * may state beside their request when code holds them (`settleLead`'s `told`). Only for a research
 * job whose brief reads its answer as a plan; none for any other, or where it cannot be read.
 * Never throws.
 */
import { briefOf } from "@core/orchestration/brief";
import { keptFactsOf } from "@core/orchestration/kept-facts";
import { memoryEntries, memoryToday } from "@core/rights/memory";
import { db } from "@db";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import type { TaskRow } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { logFailure } from "../messaging/trace";
import { pageZoneOf } from "../pages/zone";

/** Whether this job is a strategy or a plan for them, by its brief (OWN46). */
export function plannedJob(task: Pick<TaskRow, "kind" | "derivedBrief">) {
  return (
    task.kind === "research" && briefOf(task.derivedBrief)?.answer === "plan"
  );
}

export async function keptFactsFor(
  task: Pick<TaskRow, "kind" | "derivedBrief" | "userId" | "conversationId">,
  now = Date.now()
): Promise<readonly string[]> {
  if (!plannedJob(task)) return [];
  try {
    const [documents, zone] = await Promise.all([
      memoryOfWorkspace(
        db,
        accessScopeForUser(`better-auth:${task.userId}`).workspaceId
      ),
      pageZoneOf(task.conversationId),
    ]);
    return keptFactsOf(
      documents.flatMap((content) => memoryEntries(content)),
      memoryToday(now, zone)
    );
  } catch (cause) {
    logFailure("kept facts", cause);
    return [];
  }
}
