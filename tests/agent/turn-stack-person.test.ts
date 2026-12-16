/**
 * Whose a call is, as the quota window serves it (decision LQC7, the LQC cold check): the stack a
 * person's own chat turn builds marks its calls as a person waiting, and nothing a job builds does,
 * a job a chat turn started included, so a count's reads never go ahead of the person's own.
 */
import { describe, expect, it } from "vitest";
import { turnStack } from "@agent/lib/turn-stack";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import type { TaskRow } from "@db/services/tasks";
import { toolContextFor } from "@tests/helpers/tool-context";

const turn = messagingAuth({
  userId: "user-1",
  channel: "telegram",
  conversationId: "conversation-1",
  conversation: { channel: "telegram", conversationId: "chat-1" },
  market: "us",
  route: "tools",
  turnKey: "turn-1",
  inboundId: 1n,
  subjectHash: "subject-1",
});

/** The fields a job's auth is made of (`taskWorkerAuth`); the rest of its row is not read. */
const jobRow: Partial<TaskRow> = {
  id: "0b9a1f3e-6c2d-4e8f-9a1b-2c3d4e5f6a7b",
  rootId: "0b9a1f3e-6c2d-4e8f-9a1b-2c3d4e5f6a7b",
  attempts: 0,
  market: "us",
  channel: "telegram",
  subjectHash: "subject-1",
  traceId: "trace-1",
  grantedTools: ["tally"],
  kind: "connector",
  userId: "user-1",
};

// SAFETY: `taskWorkerAuth` reads only the fields `jobRow` holds, each of its row's own type.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As the SAFETY line says.
const worker = taskWorkerAuth(jobRow as TaskRow);

const ctlOf = async (
  auth: NonNullable<Parameters<typeof toolContextFor>[0]>["auth"]
) => (await turnStack(toolContextFor({ auth }))).ctl();

describe("a call's turn in the quota (LQC7)", () => {
  it("reads the job's own fixture as a job", async () => {
    const { taskWorkerIdentity } =
      await import("@agent/lib/orchestration/identity");
    expect(
      taskWorkerIdentity({ current: worker, initiator: null })
    ).toBeDefined();
  });

  it("is a person waiting on their own chat turn", async () => {
    expect(
      (await ctlOf({ current: turn, initiator: null })).personWaiting
    ).toBe(true);
  });

  it("is background work in a job, the one their chat turn started too", async () => {
    expect(
      (await ctlOf({ current: worker, initiator: null })).personWaiting
    ).toBeUndefined();
    expect(
      (await ctlOf({ current: worker, initiator: turn })).personWaiting
    ).toBeUndefined();
  });
});
