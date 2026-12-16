/**
 * The conversation what a memory recalls goes on the ledger under (the cold check on batch 7b,
 * decisions PRG256 and PRG257): the one the gate reads that session's calls against in
 * `agent/agent.ts`, so the recall the door handed is one the gate knows. A person's turn records
 * under its conversation, a task's worker under its task's, a routine's run under its chat, the
 * framework's own channel under none, and a record that cannot be read under none (fail closed).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionContext } from "eve/context";
import type * as Call from "@agent/lib/registry/call";

/** What the stores this reads hold, the views it asked for and the failures it logged. */
interface Store {
  task: { readonly conversationId: string } | undefined;
  taskFails: boolean;
  job:
    | {
        readonly market: string;
        readonly conversationChannel: string;
        readonly conversationId: string;
      }
    | undefined;
  readonly views: Parameters<typeof Call.promptsFor>[0][];
  readonly failures: string[];
}

const store = vi.hoisted((): Store => ({
  task: undefined,
  taskFails: false,
  job: undefined,
  views: [],
  failures: [],
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    store.taskFails
      ? Promise.reject(new Error("The store cannot be read."))
      : Promise.resolve(store.task),
}));
vi.mock("@db/services/scheduled-agent-jobs", () => ({
  jobOfRun: () => Promise.resolve(store.job),
}));
vi.mock("@agent/lib/registry/call", async () => {
  const { seedPrompts } = await import("@tests/helpers/prompts");
  return {
    promptsFor: (where: Parameters<typeof Call.promptsFor>[0]) => {
      store.views.push(where);
      return Promise.resolve(seedPrompts);
    },
  };
});
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: (where: string) => {
    store.failures.push(where);
  },
}));

const { recallSession } = await import("@agent/lib/memory/recall-words");
const { messagingAuth } = await import("@agent/lib/messaging/attributes");
const { taskWorkerAuth } = await import("@agent/lib/orchestration/identity");

type SessionAuth = SessionContext["session"]["auth"];

const conversation = "00000000-0000-4000-8000-0000000000a1";
const taskId = "00000000-0000-4000-8000-0000000000c1";
const runId = "00000000-0000-4000-8000-0000000000b1";
const lease = "00000000-0000-4000-8000-0000000000b2";

const turnAuth: SessionAuth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: conversation,
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "chat",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
  }),
  initiator: null,
};

const workerAuth = (): SessionAuth => ({
  current: taskWorkerAuth(
    // SAFETY: the worker's auth reads these fields of its task alone.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a worker's auth reads.
    {
      id: taskId,
      rootId: taskId,
      attempts: 1,
      market: "in",
      channel: "telegram",
      subjectHash: "b".repeat(32),
      traceId: "0".repeat(32),
      grantedTools: [],
      kind: "research",
      userId: "user-1",
    } as never
  ),
  initiator: null,
});

const runAuth: SessionAuth = {
  current: {
    attributes: {
      conversationChannel: "telegram",
      conversationId: conversation,
      market: "in",
      scheduleId: "job-1",
      scheduledRunLeaseToken: lease,
      scheduledRunId: runId,
      workspaceId: "workspace-1",
    },
    authenticator: "scheduled-worker",
    principalId: "user-1",
    principalType: "user",
  },
  initiator: null,
};

beforeEach(() => {
  store.task = undefined;
  store.taskFails = false;
  store.job = undefined;
  store.views.length = 0;
  store.failures.length = 0;
});

describe("the ledger a memory's recall goes on (PRG256, PRG257)", () => {
  it("records a person's turn's recall under their conversation, in the turn's own view", async () => {
    const session = await recallSession(turnAuth);
    expect(session.ledger).toEqual({ conversationId: conversation });
    expect(store.views).toEqual([{ market: "us", turnKey: "turn-1" }]);
  });

  it("records a task's worker's recall under its task's conversation, in the task's view", async () => {
    store.task = { conversationId: conversation };
    const session = await recallSession(workerAuth());
    expect(session.ledger).toEqual({ conversationId: conversation });
    expect(store.views).toEqual([{ market: "in", taskId }]);
  });

  it("records under none where the worker's task cannot be read, and says so", async () => {
    store.taskFails = true;
    const session = await recallSession(workerAuth());
    expect(session.ledger).toEqual({ conversationId: null });
    expect(store.failures).toEqual(["memory recall"]);
  });

  it("records a routine run's recall under its chat, and none on the framework's own channel", async () => {
    store.job = {
      market: "in",
      conversationChannel: "telegram",
      conversationId: conversation,
    };
    expect((await recallSession(runAuth)).ledger).toEqual({
      conversationId: conversation,
    });
    store.job = {
      market: "in",
      conversationChannel: "eve",
      conversationId: "eve-session-1",
    };
    expect((await recallSession(runAuth)).ledger).toEqual({
      conversationId: null,
    });
  });
});
