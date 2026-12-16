/**
 * One code job, as a tool running in it sees it: its task row's own fields, and the worker identity
 * our code puts on every session that works for it (`agent/lib/orchestration/identity.ts`). For a
 * test that calls a code agent's tool directly, with the database faked at its edge.
 */
import type { ToolContext } from "eve/tools";
import type { TaskRow } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { toolContextFor } from "./tool-context";

/** The fields of a task row a code tool reads. */
export type CodeJobRow = Pick<
  TaskRow,
  | "id"
  | "rootId"
  | "conversationId"
  | "userId"
  | "market"
  | "channel"
  | "subjectHash"
  | "traceId"
  | "attempts"
  | "grantedTools"
  | "kind"
  | "status"
  | "deadlineAt"
>;

export function codeJob(overrides: Partial<CodeJobRow> = {}): CodeJobRow {
  return {
    id: "7d6f0e0e-1c8b-4a51-9a9c-0d5c6f2e9b10",
    rootId: "7d6f0e0e-1c8b-4a51-9a9c-0d5c6f2e9b10",
    conversationId: "0b0e1f6e-3c3a-4f6f-8c2e-9a1d2b3c4d5e",
    userId: "user-1",
    market: "in",
    channel: "telegram",
    subjectHash: "subject",
    traceId: "trace",
    attempts: 1,
    grantedTools: ["run_code"],
    kind: "code",
    status: "running",
    deadlineAt: new Date(Date.now() + 15 * 60_000),
    ...overrides,
  };
}

/** The worker identity our code gives every session working for this job. */
function workerIdentity(
  job: CodeJobRow
): NonNullable<ToolContext["session"]["auth"]["current"]> {
  const principalId = `better-auth:${job.userId}`;
  return {
    authenticator: "task-worker",
    principalId,
    principalType: "user",
    attributes: {
      taskId: job.id,
      rootId: job.rootId,
      attempt: String(job.attempts),
      market: job.market,
      channel: job.channel,
      subjectHash: job.subjectHash,
      traceId: job.traceId,
      grantedTools: job.grantedTools.join(","),
      kind: job.kind,
      workspaceId: accessScopeForUser(principalId).workspaceId,
    },
  };
}

/** A tool context inside this job. */
export function jobContext(job: CodeJobRow): ToolContext {
  return toolContextFor({
    auth: { current: workerIdentity(job), initiator: null },
  });
}
