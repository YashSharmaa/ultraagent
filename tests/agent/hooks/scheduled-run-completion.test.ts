import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  openInteractions,
  type Fact,
  type SessionView,
  type TurnSettled,
} from "eve/events";
import type { EveContinueSinks } from "eve/channels";
import type { HookContext } from "eve/hooks";
import type {
  completeScheduledAgentRun,
  jobOfRun,
  markScheduledAgentRunStarted,
  releaseScheduledAgentRun,
  waitForScheduledAgentRunInput,
} from "@db/services/scheduled-agent-jobs";
import type {
  judgedRoutineOutcome,
  routineQuestionHeld,
} from "@agent/lib/schedules/outcome";
import { routineLeaseMs } from "@core/orchestration/routine";
import { hookContextFor } from "@tests/helpers/hook-context";
import { viewOf } from "@tests/helpers/session-view";

const services = vi.hoisted(() => ({
  complete: vi.fn<typeof completeScheduledAgentRun>(),
  jobOf: vi.fn<typeof jobOfRun>(),
  judged: vi.fn<typeof judgedRoutineOutcome>(),
  held: vi.fn<typeof routineQuestionHeld>(),
  markStarted: vi.fn<typeof markScheduledAgentRunStarted>(),
  release: vi.fn<typeof releaseScheduledAgentRun>(),
  waitForInput: vi.fn<typeof waitForScheduledAgentRunInput>(),
}));

vi.mock("@db/services/scheduled-agent-jobs", () => ({
  completeScheduledAgentRun: services.complete,
  jobOfRun: services.jobOf,
  markScheduledAgentRunStarted: services.markStarted,
  releaseScheduledAgentRun: services.release,
  waitForScheduledAgentRunInput: services.waitForInput,
}));

// The judge and what a run read are their own module's tests (NL10). Here, only what reaches it.
vi.mock("@agent/lib/schedules/outcome", () => ({
  evidenceOfRun: () => [],
  judgedRoutineOutcome: services.judged,
  reportedOutcomeOf: () => undefined,
  routineQuestionHeld: services.held,
}));
// The ledger's store, which the door writes a run's turn's digests to first: this test holds no
// database, so it stands in for the store at its own module, as the dispatch tests do (PRG253).
vi.mock("@db/services/session-words", () => ({
  recordSessionDigests: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));
// The deployed seeds, as a registry that cannot be read gives them (PRG47).
vi.mock("@agent/lib/registry/call", async () => {
  const { seedPrompts } = await import("@tests/helpers/prompts");
  return { promptsFor: () => Promise.resolve(seedPrompts) };
});

import completionHook from "@agent/hooks/scheduled-run-completion";
import { plantedWords } from "@tests/helpers/kept-words";

const runId = "00000000-0000-4000-8000-000000000001";
const leaseToken = "00000000-0000-4000-8000-000000000002";
const retryLeaseToken = "00000000-0000-4000-8000-000000000005";
type SessionAuth = HookContext["session"]["auth"];

const workerAuth: SessionAuth = {
  current: null,
  initiator: {
    attributes: {
      scheduledRunId: runId,
      scheduledRunLeaseToken: leaseToken,
    },
    authenticator: "scheduled-worker",
    principalId: "user-1",
    principalType: "user",
  },
};

const resumedAuth: SessionAuth = {
  ...workerAuth,
  current: {
    attributes: {},
    authenticator: "linq",
    principalId: "user-1",
    principalType: "user",
  },
};

const retriedAuth: SessionAuth = {
  ...workerAuth,
  current: {
    attributes: {
      scheduledRunId: runId,
      scheduledRunLeaseToken: retryLeaseToken,
    },
    authenticator: "scheduled-worker",
    principalId: "user-1",
    principalType: "user",
  },
};

function workerContext(
  now: string,
  {
    auth = workerAuth,
    cancel,
    continueTurn,
    turnId = "turn-1",
    view,
  }: {
    readonly auth?: SessionAuth;
    readonly cancel?: HookContext["cancel"];
    readonly continueTurn?: EveContinueSinks["continue"];
    readonly turnId?: string;
    readonly view?: SessionView;
  } = {}
) {
  return hookContextFor({
    auth,
    cancel,
    continueTurn,
    channel: {
      continuationToken: `scheduled-run:${runId}`,
      kind: "channel:scheduled-run",
      metadata: {},
    },
    now: new Date(now),
    sessionId: "worker-session",
    turnId,
    view,
  });
}

interface TestPart {
  readonly partId: string;
  readonly phase?: "narration" | "reply";
  readonly value: string;
  readonly interrupted?: true;
}

/** A completed worker turn whose reply holds the given parts. */
function settledTurn(turnId: string, parts: readonly TestPart[]) {
  const settled: TurnSettled = {
    data: {
      outcome: "completed",
      reply: parts
        .filter((part) => part.phase !== "narration")
        .map((part) => part.partId),
      turnId,
    },
    scope: { turnId },
    type: "turn.settled",
  };
  const lines: Fact[][] = [
    [
      {
        data: { cause: { deliveryId: "delivery-1" }, follows: null, turnId },
        scope: { turnId },
        type: "turn.started",
      },
    ],
    ...parts.map((part): Fact[] => [
      {
        data: {
          interrupted: part.interrupted,
          kind: "text",
          partId: part.partId,
          phase: part.phase ?? "reply",
          runId: "run-1",
          value: part.value,
        },
        scope: { runId: "run-1", turnId },
        type: "content.completed",
      },
    ]),
    [settled],
  ];
  return { event: settled, view: viewOf(lines) };
}

const completedRun = {
  attempts: 1,
  completedAt: new Date("2026-09-01T13:02:00.000Z"),
  createdAt: new Date("2026-09-01T13:00:00.000Z"),
  deferredCompletionTurnId: null,
  id: runId,
  pendingInputRequests: null,
  jobId: "00000000-0000-4000-8000-000000000003",
  lastError: null,
  leaseExpiresAt: null,
  leaseToken: null,
  outcome: {
    kind: "result" as const,
    summary: "The price fell to $250.",
    urgency: "normal" as const,
  },
  reportStatus: "pending" as const,
  reportSequence: 1,
  reportLeaseExpiresAt: null,
  reportLeaseToken: null,
  retryAt: null,
  scheduledFor: new Date("2026-09-01T13:00:00.000Z"),
  startedAt: new Date("2026-09-01T13:00:00.000Z"),
  status: "completed" as const,
  stepsUsed: 0,
  tainted: false,
  taintTaken: false,
  readableAddresses: [],
  readTools: [],
  updatedAt: new Date("2026-09-01T13:02:00.000Z"),
  workerSessionId: "worker-session",
};

/** A schedule on the framework's own channel, which only an evaluation uses: its turn decides. */
const evalJob: NonNullable<Awaited<ReturnType<typeof jobOfRun>>> = {
  conversationChannel: "eve",
  conversationId: "main-session",
  createdAt: new Date("2026-09-01T12:00:00.000Z"),
  createdByUserId: "user-1",
  id: "00000000-0000-4000-8000-000000000003",
  lastError: null,
  lastRunAt: null,
  market: "us",
  missedRunPolicy: "run_latest",
  nextRunAt: null,
  prompt: "Watch the price.",
  // Its task by its piece, as the row keeps it (registry batch 7b, PRG238).
  task: plantedWords([{ framed: "person", words: "Watch the price." }]),
  replyAnchorMessageId: null,
  revision: 0,
  stateTainted: false,
  onlyReads: false,
  fromApp: null,
  say: null,
  state: null,
  status: "active",
  timeNamed: false,
  timing: {
    frequency: "daily",
    kind: "calendar",
    localTime: "09:00",
    timezone: "America/New_York",
  },
  updatedAt: new Date("2026-09-01T12:00:00.000Z"),
  workspaceId: "workspace-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  services.markStarted.mockResolvedValue(true);
  services.release.mockResolvedValue("queued");
  services.jobOf.mockResolvedValue(evalJob);
});

describe("scheduled run completion hook", () => {
  it("starts the runtime lease only when the worker turn begins", async () => {
    const handler = completionHook.events["turn.started"];
    await handler?.(
      {
        data: {
          cause: { deliveryId: "delivery-1" },
          follows: null,
          turnId: "turn-1",
        },
        scope: { turnId: "turn-1" },
        type: "turn.started",
      },
      workerContext("2026-09-01T13:00:05.000Z")
    );

    // A routine's run holds its lease for its deadline and the write-up after it, not six hours,
    // so one whose worker died is taken back (decision NL11).
    expect(services.markStarted).toHaveBeenCalledExactlyOnceWith(
      runId,
      leaseToken,
      "worker-session",
      routineLeaseMs,
      new Date("2026-09-01T13:00:05.000Z")
    );
  });

  it("stores a messaging routine's judged, typed outcome, never its raw handoff", async () => {
    services.jobOf.mockResolvedValue({
      ...evalJob,
      conversationChannel: "telegram",
      conversationId: "conversation-1",
    });
    services.judged.mockResolvedValue({
      kind: "nothing_to_report",
      reason: "No change since the last run.",
    });
    services.complete.mockResolvedValue({ run: completedRun });
    const { event, view } = settledTurn("turn-1", [
      { partId: "part-1", value: "Nothing changed today." },
    ]);
    await completionHook.events["turn.settled"]?.(
      event,
      workerContext("2026-09-01T13:02:00.000Z", { view })
    );

    const asked = services.judged.mock.calls[0]?.[0];
    expect(asked?.replyText).toBe("Nothing changed today.");
    expect(asked?.run).toMatchObject({
      runId,
      conversationId: "conversation-1",
    });
    expect(services.complete).toHaveBeenCalledWith(
      runId,
      leaseToken,
      { kind: "nothing_to_report", reason: "No change since the last run." },
      new Date("2026-09-01T13:02:00.000Z")
    );
  });

  it("uses a retry turn's current lease over the original session lease", async () => {
    const handler = completionHook.events["turn.started"];
    await handler?.(
      {
        data: {
          cause: { deliveryId: "delivery-2" },
          follows: "turn-1",
          turnId: "turn-2",
        },
        scope: { turnId: "turn-2" },
        type: "turn.started",
      },
      workerContext("2026-09-01T13:05:05.000Z", {
        auth: retriedAuth,
        turnId: "turn-2",
      })
    );

    expect(services.markStarted).toHaveBeenCalledExactlyOnceWith(
      runId,
      retryLeaseToken,
      "worker-session",
      routineLeaseMs,
      new Date("2026-09-01T13:05:05.000Z")
    );
  });

  it("persists the outcome for durable report delivery", async () => {
    services.complete.mockResolvedValue({
      run: completedRun,
    });
    const { event, view } = settledTurn("turn-1", [
      { partId: "part-1", value: "The price fell to $250." },
    ]);
    await completionHook.events["turn.settled"]?.(
      event,
      workerContext("2026-09-01T13:02:00.000Z", { view })
    );

    expect(services.complete).toHaveBeenCalledWith(
      runId,
      leaseToken,
      {
        kind: "result",
        summary: "The price fell to $250.",
        urgency: "normal",
      },
      new Date("2026-09-01T13:02:00.000Z")
    );
  });

  it("ignores narration emitted before a tool call completes", async () => {
    services.complete.mockResolvedValue({
      run: completedRun,
    });
    const { event, view } = settledTurn("turn-1", [
      {
        partId: "part-1",
        phase: "narration",
        value: "I will check that now.",
      },
      { partId: "part-2", value: "The price fell to $250." },
    ]);
    await completionHook.events["turn.settled"]?.(
      event,
      workerContext("2026-09-01T13:01:00.000Z", { view })
    );

    expect(services.complete).toHaveBeenCalledWith(
      runId,
      leaseToken,
      {
        kind: "result",
        summary: "The price fell to $250.",
        urgency: "normal",
      },
      new Date("2026-09-01T13:01:00.000Z")
    );
  });

  it("retries a non-success model boundary instead of completing it", async () => {
    const { event, view } = settledTurn("turn-1", [
      {
        interrupted: true,
        partId: "part-1",
        value: "This response was truncated",
      },
    ]);
    await completionHook.events["turn.settled"]?.(
      event,
      workerContext("2026-09-01T13:01:00.000Z", { view })
    );

    expect(services.complete).not.toHaveBeenCalled();
    expect(services.release).toHaveBeenCalledExactlyOnceWith(
      runId,
      leaseToken,
      "Scheduled worker stopped before finishing its reply.",
      new Date("2026-09-01T13:01:00.000Z")
    );
  });

  it("bounds a long final handoff before persisting it", async () => {
    const { event, view } = settledTurn("turn-1", [
      { partId: "part-1", value: "a".repeat(4_001) },
    ]);
    await completionHook.events["turn.settled"]?.(
      event,
      workerContext("2026-09-01T13:01:00.000Z", { view })
    );

    expect(services.complete).toHaveBeenCalledWith(
      runId,
      leaseToken,
      {
        kind: "result",
        summary: "a".repeat(4_000),
        urgency: "normal",
      },
      new Date("2026-09-01T13:01:00.000Z")
    );
  });

  it("parks the worker and queues its question for delivery", async () => {
    const view = viewOf([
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
            callId: "call-1",
            capability: { kind: "tool", name: "ask_question" },
            input: { prompt: "Which airport?" },
            owner: { runId: "run-1" },
          },
          scope: { runId: "run-1", turnId: "turn-1" },
          type: "call.requested",
        },
        {
          data: {
            interactionId: "request-1",
            request: {
              allowFreeform: true,
              kind: "question",
              prompt: "Which airport?",
            },
            subject: { callId: "call-1" },
          },
          scope: { runId: "run-1", turnId: "turn-1" },
          type: "interaction.opened",
        },
        {
          data: {
            interactionId: "sign-in-1",
            request: {
              kind: "sign-in",
              prompt: "Sign in to Google.",
              signIn: { name: "google" },
            },
            subject: { turnId: "turn-1" },
          },
          scope: { turnId: "turn-1" },
          type: "interaction.opened",
        },
        {
          data: {
            awaiting: [
              { interactionId: "request-1" },
              { interactionId: "sign-in-1" },
            ],
            turnId: "turn-1",
          },
          scope: { turnId: "turn-1" },
          type: "turn.paused",
        },
      ],
    ]);
    const requests = openInteractions(view).filter(
      ({ request }) => request.kind !== "sign-in"
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      interactionId: "request-1",
      request: { kind: "question", prompt: "Which airport?" },
    });
    services.waitForInput.mockResolvedValue({
      ...completedRun,
      completedAt: null,
      leaseToken,
      outcome: null,
      pendingInputRequests: requests,
      status: "waiting_for_input",
      updatedAt: new Date("2026-09-01T13:01:00.000Z"),
    });
    await completionHook.events["turn.paused"]?.(
      {
        data: {
          awaiting: [
            { interactionId: "request-1" },
            { interactionId: "sign-in-1" },
          ],
          turnId: "turn-1",
        },
        scope: { turnId: "turn-1" },
        type: "turn.paused",
      },
      workerContext("2026-09-01T13:01:00.000Z", { view })
    );

    expect(services.waitForInput).toHaveBeenCalledWith(
      runId,
      leaseToken,
      requests,
      new Date("2026-09-01T13:01:00.000Z")
    );
  });

  it("releases a failed worker for retry", async () => {
    await completionHook.events["turn.settled"]?.(
      {
        data: {
          error: { code: "model_error", message: "Model unavailable." },
          outcome: "failed",
          turnId: "turn-1",
        },
        scope: { turnId: "turn-1" },
        type: "turn.settled",
      },
      workerContext("2026-09-01T13:02:00.000Z")
    );

    expect(services.release).toHaveBeenCalledWith(
      runId,
      leaseToken,
      "Model unavailable.",
      new Date("2026-09-01T13:02:00.000Z")
    );
  });

  it("releases a worker whose session fails outside a turn", async () => {
    await completionHook.events["session.ended"]?.(
      {
        data: {
          error: { code: "session_error", message: "Session crashed." },
          outcome: "failed",
        },
        type: "session.ended",
      },
      workerContext("2026-09-01T13:02:30.000Z")
    );

    expect(services.release).toHaveBeenCalledWith(
      runId,
      leaseToken,
      "Session crashed.",
      new Date("2026-09-01T13:02:30.000Z")
    );
  });

  it("retains the scheduled identity after the user resumes the turn", async () => {
    await completionHook.events["turn.settled"]?.(
      {
        data: {
          error: {
            code: "model_error",
            message: "Model unavailable after resumption.",
          },
          outcome: "failed",
          turnId: "turn-2",
        },
        scope: { turnId: "turn-2" },
        type: "turn.settled",
      },
      workerContext("2026-09-01T13:03:00.000Z", {
        auth: resumedAuth,
        turnId: "turn-2",
      })
    );

    expect(services.release).toHaveBeenCalledWith(
      runId,
      leaseToken,
      "Model unavailable after resumption.",
      new Date("2026-09-01T13:03:00.000Z")
    );
  });
});

/** A schedule that reports to a person's chat, whose question goes through the exit check. */
const messagingJob: typeof evalJob = {
  ...evalJob,
  conversationChannel: "telegram",
  conversationId: "conversation-1",
};

/** A run's turn paused on its own question, after any turns given before it. */
function pausedOnQuestion(before: readonly Fact[][] = []) {
  return viewOf([
    ...before,
    [
      {
        data: {
          cause: { deliveryId: "delivery-2" },
          follows: null,
          turnId: "turn-2",
        },
        scope: { turnId: "turn-2" },
        type: "turn.started",
      },
    ],
    [
      {
        data: {
          callId: "call-ask",
          capability: { kind: "tool", name: "ask_question" },
          input: { prompt: "Should I move your bills to Wren Ledger today?" },
          owner: { runId: "run-2" },
        },
        scope: { runId: "run-2", turnId: "turn-2" },
        type: "call.requested",
      },
      {
        data: {
          interactionId: "request-wren",
          request: {
            kind: "question",
            prompt: "Should I move your bills to Wren Ledger today?",
          },
          subject: { callId: "call-ask" },
        },
        scope: { runId: "run-2", turnId: "turn-2" },
        type: "interaction.opened",
      },
      {
        data: {
          awaiting: [{ interactionId: "request-wren" }],
          turnId: "turn-2",
        },
        scope: { turnId: "turn-2" },
        type: "turn.paused",
      },
    ],
  ]);
}

/** The same run's earlier turn, which this hook stopped for a question held before. */
const stoppedBefore: Fact[][] = [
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
      data: { outcome: "cancelled", turnId: "turn-1" },
      scope: { turnId: "turn-1" },
      type: "turn.settled",
    },
  ],
];

const pausedEvent = {
  data: { awaiting: [{ interactionId: "request-wren" }], turnId: "turn-2" },
  scope: { turnId: "turn-2" },
  type: "turn.paused",
} as const;

const cancelledEvent = {
  data: { outcome: "cancelled", turnId: "turn-2" },
  scope: { turnId: "turn-2" },
  type: "turn.settled",
} as const;

/**
 * A routine's question the exit check held (TKA3, known issue C6): before, the run was completed as
 * nothing to report, its work and its question gone, whatever held it. Now the turn waiting on the
 * question is stopped and the run goes on without it to its own result; only a second hold in the
 * same run ends it with nothing said, as before. Made-up runs.
 */
describe("a routine's question the exit check held (TKA3)", () => {
  it("stops the turn waiting on it, and completes nothing (was: nothing to report)", async () => {
    services.jobOf.mockResolvedValue(messagingJob);
    services.held.mockResolvedValue(true);
    const cancel = vi.fn<HookContext["cancel"]>();
    await completionHook.events["turn.paused"]?.(
      pausedEvent,
      workerContext("2026-09-01T13:01:00.000Z", {
        cancel,
        turnId: "turn-2",
        view: pausedOnQuestion(),
      })
    );
    expect(cancel).toHaveBeenCalledWith("question_held");
    expect(services.complete).not.toHaveBeenCalled();
    expect(services.waitForInput).not.toHaveBeenCalled();
  });

  it("its stopped turn's next turn tells the run no answer is coming, and the run is kept", async () => {
    services.jobOf.mockResolvedValue(messagingJob);
    const continued: unknown[] = [];
    await completionHook.events["turn.settled"]?.(
      cancelledEvent,
      workerContext("2026-09-01T13:01:30.000Z", {
        turnId: "turn-2",
        continueTurn: (message) => {
          continued.push(message);
          return { queued: true };
        },
      })
    );
    expect(continued).toHaveLength(1);
    expect(String(continued[0])).toContain("no answer is coming");
    expect(services.release).not.toHaveBeenCalled();
  });

  it("a run someone else cancelled is released as before", async () => {
    services.jobOf.mockResolvedValue(messagingJob);
    await completionHook.events["turn.settled"]?.(
      cancelledEvent,
      workerContext("2026-09-01T13:01:30.000Z", {
        turnId: "turn-2",
        continueTurn: () => ({ queued: false, reason: "not-completed" }),
      })
    );
    expect(services.release).toHaveBeenCalledWith(
      runId,
      leaseToken,
      "Scheduled worker was cancelled.",
      new Date("2026-09-01T13:01:30.000Z")
    );
  });

  it("held a second time in the same run, it ends with nothing said", async () => {
    services.jobOf.mockResolvedValue(messagingJob);
    services.held.mockResolvedValue(true);
    const cancel = vi.fn<HookContext["cancel"]>();
    await completionHook.events["turn.paused"]?.(
      pausedEvent,
      workerContext("2026-09-01T13:03:00.000Z", {
        cancel,
        turnId: "turn-2",
        view: pausedOnQuestion(stoppedBefore),
      })
    );
    expect(cancel).not.toHaveBeenCalled();
    expect(services.complete).toHaveBeenCalledWith(
      runId,
      leaseToken,
      expect.objectContaining({ kind: "nothing_to_report" }),
      new Date("2026-09-01T13:03:00.000Z")
    );
  });
});
