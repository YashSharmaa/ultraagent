/**
 * Who a worker is. A worker's session belongs to its own channel and is not the conversation, so
 * none of the messaging channel's handlers run for it and nothing it writes can reach a person.
 * What it is allowed to hold travels with each message it is sent, as attributes nobody writes but
 * this file, because the code that reads them can run in a different process.
 */
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { channelIdSchema } from "@core/control-plane/types";
import type { TaskRow } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";

const taskWorkerAuthenticator = "task-worker";

const workerAttributesSchema = z.object({
  taskId: formats.uuid(),
  rootId: formats.uuid(),
  attempt: z.string().regex(/^\d+$/u),
  market: z.string().min(1),
  channel: channelIdSchema,
  subjectHash: z.string().min(1),
  traceId: z.string().min(1),
  grantedTools: z.string(),
  // Its task's kind, so its model route follows it (PR8). A session older than that has none.
  kind: z.string().optional(),
});

type SessionAuth = SessionContext["session"]["auth"];

export interface TaskWorkerIdentity {
  readonly taskId: string;
  readonly rootId: string;
  /** Which try this session is. A later one has taken over from any earlier one still going. */
  readonly attempt: number;
  readonly market: string;
  readonly channel: z.infer<typeof channelIdSchema>;
  readonly subjectHash: string;
  readonly traceId: string;
  readonly grantedTools: readonly string[];
  /** Its task's kind, for the route it thinks on (PR8). */
  readonly kind?: string | undefined;
}

/** The worker this session is, whether it runs as the worker or as a child of one. */
export function taskWorkerIdentity(
  auth: SessionAuth
): TaskWorkerIdentity | undefined {
  const caller = [auth.current, auth.initiator].find(
    (candidate) => candidate?.authenticator === taskWorkerAuthenticator
  );
  if (!caller) return undefined;
  const parsed = workerAttributesSchema.safeParse(caller.attributes);
  if (!parsed.success) return undefined;
  const { grantedTools, attempt, ...rest } = parsed.data;
  return {
    ...rest,
    attempt: Number(attempt),
    grantedTools: grantedTools === "" ? [] : grantedTools.split(","),
  };
}

/** What a worker's messages are sent as. Its principal is the person, and it has no way to them. */
export function taskWorkerAuth(task: TaskRow) {
  const principalId = `better-auth:${task.userId}`;
  return {
    authenticator: taskWorkerAuthenticator,
    principalId,
    principalType: "user" as const,
    attributes: {
      taskId: task.id,
      rootId: task.rootId,
      attempt: String(task.attempts),
      market: task.market,
      channel: task.channel,
      subjectHash: task.subjectHash,
      traceId: task.traceId,
      grantedTools: task.grantedTools.join(","),
      kind: task.kind,
      workspaceId: accessScopeForUser(principalId).workspaceId,
    },
  };
}
