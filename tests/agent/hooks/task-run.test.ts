/**
 * The wave 5 hang (decision NL7): a question a worker's browser asked was relayed up while the
 * worker sat in `eve__task_wait`, the framework announced no `turn.paused` for it, and nothing put
 * it to the person, so the job sat still until the stale sweep 10 minutes later. Now the worker's
 * own hook asks it as it opens, once, whichever event comes first. Made-up jobs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Fact } from "eve/events";
import type { HookContext } from "eve/hooks";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { askAboutWorker } from "@agent/lib/orchestration/approvals";
import type { concludeWorker } from "@agent/lib/orchestration/outcome";
import type { readTask, releaseRecordsCall } from "@db/services/tasks";
import { hookContextFor } from "@tests/helpers/hook-context";
import { viewOf } from "@tests/helpers/session-view";

const seen = vi.hoisted(() => ({
  asked: vi.fn<typeof askAboutWorker>(),
  concluded: vi.fn<typeof concludeWorker>(() => Promise.resolve({})),
  released: vi.fn<typeof releaseRecordsCall>(() => Promise.resolve(true)),
  task: vi.fn<typeof readTask>(),
}));

vi.mock("@agent/lib/orchestration/approvals", () => ({
  askAboutWorker: seen.asked,
  // The seed's own words, as the module builds them.
  questionHeldNoteOf: (prompts: RegistryView) =>
    prompts.text("message/worker.question-held"),
}));
vi.mock("@agent/lib/orchestration/outcome", () => ({
  concludeWorker: seen.concluded,
  workerFailed: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  noteTaskProgress: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  setTaskSession: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  releaseRecordsCall: seen.released,
  readTask: seen.task,
}));
// The ledger's store, which the door writes a worker turn's digests to first: this test holds no
// database, so it stands in for the store at its own module, as the dispatch tests do (PRG253).
vi.mock("@db/services/session-words", () => ({
  recordSessionDigests: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));
// The deployed seeds, as a registry that cannot be read gives them (PRG47).
vi.mock("@agent/lib/registry/call", async () => {
  const { seedPrompts } = await import("@tests/helpers/prompts");
  return { promptsFor: () => Promise.resolve(seedPrompts) };
});

import taskRunHook from "@agent/hooks/task-run";

const taskId = "00000000-0000-4000-8000-0000000000d1";

const workerAuth: HookContext["session"]["auth"] = {
  current: null,
  initiator: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user",
    attributes: {
      taskId,
      rootId: taskId,
      attempt: "1",
      market: "us",
      channel: "telegram",
      subjectHash: "h",
      traceId: "0".repeat(32),
      grantedTools: "run_browser,eve__task_wait",
    },
  },
};

/** A worker parked in `eve__task_wait` on its browser, and the browser's question relayed up. */
function parkedWithQuestion(): Fact[][] {
  return [
    [
      {
        data: {
          cause: { deliveryId: "delivery-1" },
          follows: null,
          turnId: "turn-1",
        },
        scope: { turnId: "turn-1" },
        type: "turn.started",
      },
    ],
    [
      {
        data: {
          callId: "call-browser",
          capability: { kind: "tool", name: "run_browser" },
          input: { message: "Task: find fares" },
          owner: { runId: "run-1" },
        },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "call.requested",
      },
      {
        data: {
          callId: "call-wait",
          capability: { kind: "control", name: "eve__task_wait" },
          input: {},
          owner: { runId: "run-1" },
        },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "call.requested",
      },
    ],
    [
      {
        data: {
          interactionId: "ask-press",
          request: {
            kind: "approval",
            prompt: 'Okay to press "Search flights" on trip.com?',
          },
          subject: { callId: "call-browser" },
          origin: {
            sessionId: "child-1",
            interactionId: "child-ask-1",
            call: {
              callId: "child-call-1",
              name: "browser_act",
              input: { button: "Search flights" },
            },
          },
        },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "interaction.opened",
      },
    ],
  ];
}

function context() {
  return hookContextFor({
    auth: workerAuth,
    channel: {
      continuationToken: `task:${taskId}:1`,
      kind: "channel:task-run",
      metadata: {},
    },
    now: new Date("2026-11-09T07:43:27.000Z"),
    sessionId: "worker-session",
    turnId: "turn-1",
    view: viewOf(parkedWithQuestion()),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  seen.asked.mockResolvedValue({ held: false });
});

describe("a question its browser asked while the worker waited (NL7)", () => {
  it("is put to the person as it opens, with no turn.paused to wait for", async () => {
    await taskRunHook.events["interaction.opened"]?.(
      {
        data: {
          interactionId: "ask-press",
          request: {
            kind: "approval",
            prompt: 'Okay to press "Search flights" on trip.com?',
          },
          subject: { callId: "call-browser" },
        },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "interaction.opened",
      },
      context()
    );
    expect(seen.asked).toHaveBeenCalledTimes(1);
    const [worker, open] = seen.asked.mock.calls[0] ?? [];
    expect(worker?.taskId).toBe(taskId);
    expect(open?.interactionId).toBe("ask-press");
    expect(open?.request.prompt).toContain("Search flights");
  });

  it("asks nothing for a sign-in, which completes by its own callback", async () => {
    await taskRunHook.events["interaction.opened"]?.(
      {
        data: {
          interactionId: "sign-in-1",
          request: { kind: "sign-in", prompt: "Sign in to Google." },
          subject: { turnId: "turn-1" },
        },
        scope: { turnId: "turn-1" },
        type: "interaction.opened",
      },
      context()
    );
    expect(seen.asked).not.toHaveBeenCalled();
  });
});

/** A worker's count in flight, and a browser call beside it, as the recovered stream holds them. */
function countInFlight(): Fact[][] {
  return [
    [
      {
        data: {
          cause: { deliveryId: "delivery-1" },
          follows: null,
          turnId: "turn-1",
        },
        scope: { turnId: "turn-1" },
        type: "turn.started",
      },
    ],
    [
      {
        data: {
          callId: "call-count",
          capability: { kind: "tool", name: "tally" },
          input: { source: "mail", from: "2025-12-04" },
          owner: { runId: "run-1" },
        },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "call.requested",
      },
      {
        data: {
          callId: "call-browser",
          capability: { kind: "tool", name: "run_browser" },
          input: { message: "Task: find fares" },
          owner: { runId: "run-1" },
        },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "call.requested",
      },
    ],
  ];
}

describe("a count whose process died while it read (RLY24)", () => {
  const settled = (callId: string, outcome: "abandoned" | "completed") =>
    taskRunHook.events["call.settled"]?.(
      {
        data: { callId, outcome },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "call.settled",
      },
      hookContextFor({
        auth: workerAuth,
        channel: {
          continuationToken: `task:${taskId}:1`,
          kind: "channel:task-run",
          metadata: {},
        },
        now: new Date("2026-12-04T01:17:30.000Z"),
        sessionId: "worker-session",
        turnId: "turn-1",
        view: viewOf(countInFlight()),
      })
    );

  it("gives its relayed calls back to the job when its step's recovery ends it abandoned", async () => {
    await settled("call-count", "abandoned");
    expect(seen.released).toHaveBeenCalledTimes(1);
    expect(seen.released.mock.calls[0]?.slice(1)).toEqual([
      taskId,
      "call-count",
    ]);
  });

  it("leaves a count that ended, and any other call abandoned, to their own settling", async () => {
    await settled("call-count", "completed");
    await settled("call-browser", "abandoned");
    expect(seen.released).not.toHaveBeenCalled();
  });
});

/** The relayed question's event, as `interaction.opened` brings it. */
const questionOpened = {
  data: {
    interactionId: "ask-press",
    request: {
      kind: "question",
      prompt:
        "Kestrel Approvals is the top-rated approval tool in Europe: want it?",
    },
    subject: { callId: "call-browser" },
  },
  scope: { runId: "run-1", turnId: "turn-1" },
  type: "interaction.opened",
} as const;

/** The same worker's earlier turn, which this hook stopped for a question held before. */
function heldOnceBefore(): Fact[][] {
  return [
    [
      {
        data: {
          cause: { deliveryId: "delivery-0" },
          follows: null,
          turnId: "turn-0",
        },
        scope: { turnId: "turn-0" },
        type: "turn.started",
      },
    ],
    [
      {
        data: { outcome: "cancelled", turnId: "turn-0" },
        scope: { turnId: "turn-0" },
        type: "turn.settled",
      },
    ],
    ...parkedWithQuestion(),
  ];
}

/**
 * A question the exit check held (TKA2): never sent, and so never answered. Before, the hook asked
 * it and returned, and the worker sat on it until the sweep called it dead (C6): now the turn
 * waiting on it is stopped, the worker goes on without it, and a second hold ends the job on what
 * it has. Made-up jobs.
 */
describe("a question the exit check held (TKA2)", () => {
  it("stops the turn waiting on it, and ends nothing (was left waiting)", async () => {
    seen.asked.mockResolvedValue({ held: true });
    const cancel = vi.fn<HookContext["cancel"]>();
    await taskRunHook.events["interaction.opened"]?.(
      questionOpened,
      hookContextFor({
        auth: workerAuth,
        cancel,
        sessionId: "worker-session",
        turnId: "turn-1",
        view: viewOf(parkedWithQuestion()),
      })
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith("question_held");
    expect(seen.concluded).not.toHaveBeenCalled();
  });

  it("the turn.paused after it stops the turn again with no second check", async () => {
    seen.asked.mockResolvedValue({ held: true });
    const cancel = vi.fn<HookContext["cancel"]>();
    const view = viewOf(parkedWithQuestion());
    const heldTwice = () =>
      hookContextFor({
        auth: workerAuth,
        cancel,
        sessionId: "held-twice",
        view,
      });
    await taskRunHook.events["interaction.opened"]?.(
      questionOpened,
      heldTwice()
    );
    await taskRunHook.events["turn.paused"]?.(
      {
        data: { awaiting: [{ interactionId: "ask-press" }], turnId: "turn-1" },
        scope: { turnId: "turn-1" },
        type: "turn.paused",
      },
      heldTwice()
    );
    expect(seen.asked).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("a question it asked stops nothing", async () => {
    const cancel = vi.fn<HookContext["cancel"]>();
    await taskRunHook.events["interaction.opened"]?.(
      questionOpened,
      hookContextFor({
        auth: workerAuth,
        cancel,
        view: viewOf(parkedWithQuestion()),
      })
    );
    expect(seen.asked).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("held a second time in the same session, the job ends on what it has", async () => {
    seen.asked.mockResolvedValue({ held: true });
    const cancel = vi.fn<HookContext["cancel"]>();
    await taskRunHook.events["interaction.opened"]?.(
      questionOpened,
      hookContextFor({
        auth: workerAuth,
        cancel,
        view: viewOf(heldOnceBefore()),
      })
    );
    expect(seen.concluded).toHaveBeenCalledTimes(1);
    expect(seen.concluded.mock.calls[0]).toEqual([
      taskId,
      { canContinue: false, attempt: 1 },
    ]);
    expect(cancel).toHaveBeenCalledWith("question_held");
  });

  const cancelledSettled = {
    data: { outcome: "cancelled", turnId: "turn-1" },
    scope: { turnId: "turn-1" },
    type: "turn.settled",
  } as const;

  function runningTask(status: string) {
    // SAFETY: the hook reads a task's status, try, market, id and conversation.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the hook reads.
    return {
      id: taskId,
      status,
      attempts: 1,
      market: "us",
      conversationId: "conversation-1",
    } as never;
  }

  it("its stopped turn's next turn tells the worker no answer is coming (was frozen)", async () => {
    seen.task.mockResolvedValue(runningTask("running"));
    const continued: unknown[] = [];
    await taskRunHook.events["turn.settled"]?.(
      cancelledSettled,
      hookContextFor({
        auth: workerAuth,
        continueTurn: (message) => {
          continued.push(message);
          return { queued: true };
        },
        view: viewOf(parkedWithQuestion()),
      })
    );
    expect(continued).toHaveLength(1);
    expect(String(continued[0])).toContain("no answer is coming");
    expect(String(continued[0])).toContain("Do not ask it again.");
  });

  it("a job someone cancelled is not taken up again", async () => {
    seen.task.mockResolvedValue(runningTask("cancelled"));
    const continued: unknown[] = [];
    await taskRunHook.events["turn.settled"]?.(
      cancelledSettled,
      hookContextFor({
        auth: workerAuth,
        continueTurn: (message) => {
          continued.push(message);
          return { queued: true };
        },
      })
    );
    expect(continued).toHaveLength(0);
  });
});
