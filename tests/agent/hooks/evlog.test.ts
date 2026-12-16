import type { Fact, SessionView, TurnSettled } from "eve/events";
import type * as Evlog from "evlog";
import type { DrainContext, WideEvent } from "evlog";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hookContextFor } from "@tests/helpers/hook-context";
import { viewOf } from "@tests/helpers/session-view";

// The hook initializes evlog for production on first use; keep the test's
// drain by leaving that call inert at evlog's boundary.
vi.mock("evlog", async (importOriginal) => ({
  ...(await importOriginal<typeof Evlog>()),
  initLogger: vi.fn<typeof Evlog.initLogger>(),
}));

import evlogHook from "@agent/hooks/evlog";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const capturedEvents: WideEvent[] = [];

beforeAll(async () => {
  const { initLogger } = await vi.importActual<typeof Evlog>("evlog");
  initLogger({
    drain({ event }: DrainContext) {
      capturedEvents.push(structuredClone(event));
    },
    env: { service: "agent-test" },
    redact: false,
    silent: true,
  });
});

beforeEach(() => {
  capturedEvents.length = 0;
});

describe("evlog hook", () => {
  it("logs how long messages were as a class, and never what they said, nor the session (A4)", async () => {
    const turnFacts = [
      ...turnLines("turn-1", null, {
        received: "email mason@example.com card 4111111111111111",
        response: "full response mason@example.com",
        tool: "web_search",
      }),
      ...turnLines("turn-2", "turn-1", {
        received: "next turn",
        response: "next response",
      }),
    ];
    const view = viewOf(
      turnFacts.map(({ facts }) => facts).filter((facts) => facts.length > 0)
    );

    await emitTurn(turnFacts[3]?.settled, view);
    await emitTurn(turnFacts[7]?.settled, view);

    expect(capturedEvents).toHaveLength(2);
    expect(capturedEvents[0]).toMatchObject({
      agent: { name: "root" },
      channel: { kind: "linq" },
      message: { received: "lt_1k", response: "lt_1k" },
      // The turn's own trace id, which its spans and failure lines carry too.
      requestId: "trace-1",
      tools: [{ name: "web_search", outcome: "completed" }],
      turn: { id: "turn-1", outcome: "completed" },
    });
    const logged = JSON.stringify(capturedEvents);
    expect(logged).not.toContain("mason@example.com");
    expect(logged).not.toContain("4111111111111111");
    expect(logged).not.toContain("next response");
    // No session id, and no exact length that could tell one message from another.
    expect(logged).not.toContain("session-1");
    expect(logged).not.toContain("Chars");
    expect(capturedEvents[1]).toMatchObject({
      message: { received: "lt_1k", response: "lt_1k" },
      requestId: "trace-1",
      tools: [],
      turn: { id: "turn-2", outcome: "completed" },
    });
  });

  it("names a failure by its code, because a message can quote the user", async () => {
    const view = viewOf(
      turnLines("turn-1", null, { received: "secret plan", response: "ok" })
        .map(({ facts }) => facts)
        .filter((facts) => facts.length > 0)
    );
    await emitTurn(
      {
        data: {
          outcome: "failed",
          turnId: "turn-1",
          error: { code: "MODEL_CALL_FAILED", message: "said secret plan" },
        },
        scope: { turnId: "turn-1" },
        type: "turn.settled",
      },
      view
    );
    const logged = JSON.stringify(capturedEvents);
    expect(logged).toContain("MODEL_CALL_FAILED");
    expect(logged).not.toContain("secret plan");
  });

  it("emits one session event when the session ends", async () => {
    const turnFacts = turnLines("turn-1", null, {
      received: "hello",
      response: "hi",
    });
    const view = viewOf(
      turnFacts.map(({ facts }) => facts).filter((facts) => facts.length > 0)
    );

    await evlogHook.events["session.ended"]?.(
      {
        data: {
          error: {
            code: "session_error",
            message: "Session crashed on secret.",
          },
          outcome: "failed",
        },
        type: "session.ended",
      },
      contextFor(view)
    );

    expect(capturedEvents).toHaveLength(1);
    expect(capturedEvents[0]).toMatchObject({
      requestId: "trace-1",
      session: { outcome: "failed", turns: 1 },
    });
    expect(JSON.stringify(capturedEvents)).not.toContain("secret");
    expect(JSON.stringify(capturedEvents)).not.toContain("session-1");
  });
});

function contextFor(view: SessionView) {
  return hookContextFor({
    agentName: "root",
    auth: {
      current: messagingAuth({
        userId: "user-1",
        channel: "imessage",
        conversationId: "conversation-1",
        conversation: { channel: "imessage", conversationId: "chat-1" },
        market: "us",
        route: "chat",
        turnKey: "turn-key-1",
        inboundId: 1n,
        subjectHash: "subject-1",
        traceId: "trace-1",
      }),
      initiator: null,
    },
    channel: { kind: "channel:linq", metadata: {} },
    sessionId: "session-1",
    view,
  });
}

async function emitTurn(event: TurnSettled | undefined, view: SessionView) {
  const handler = evlogHook.events["turn.settled"];
  if (!handler || !event) throw new Error("Evlog turn handler is missing.");
  await handler(event, contextFor(view));
}

/** One stored line per entry; the last entry carries the turn's settlement. */
function turnLines(
  turnId: string,
  follows: string | null,
  {
    received,
    response,
    tool,
  }: { received: string; response: string; tool?: string }
): { facts: Fact[]; settled?: TurnSettled }[] {
  const runId = `run-${turnId}`;
  const callId = `call-${turnId}`;
  const partId = `part-${turnId}`;
  const settled: TurnSettled = {
    data: { outcome: "completed", reply: [partId], turnId },
    scope: { turnId },
    type: "turn.settled",
  };
  return [
    {
      facts: [
        {
          data: { deliveryId: `delivery-${turnId}` },
          type: "delivery.admitted",
        },
        {
          data: {
            cause: { deliveryId: `delivery-${turnId}` },
            follows,
            turnId,
          },
          scope: { turnId },
          type: "turn.started",
        },
        {
          data: {
            deliveryId: `delivery-${turnId}`,
            parts: [{ kind: "text", text: received }],
            turnId,
          },
          scope: { turnId },
          type: "delivery.consumed",
        },
        {
          data: { owner: { turnId }, runId },
          scope: { runId, turnId },
          type: "model.requested",
        },
      ],
    },
    {
      facts: tool
        ? [
            {
              data: {
                callId,
                capability: { kind: "tool", name: tool },
                input: {},
                owner: { runId },
              },
              scope: { runId, turnId },
              type: "call.requested",
            },
            {
              data: { callId, outcome: "completed", output: {} },
              scope: { runId, turnId },
              type: "call.settled",
            },
          ]
        : [],
    },
    {
      facts: [
        {
          data: {
            kind: "text",
            partId,
            phase: "reply",
            runId,
            value: response,
          },
          scope: { runId, turnId },
          type: "content.completed",
        },
      ],
    },
    { facts: [settled], settled },
  ];
}
