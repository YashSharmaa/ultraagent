/**
 * Another agent's request, where the guard did not answer (TKC13; TKC12's open row). Before, its
 * words were read through the screen once and one the guard did not answer was turned away as
 * `unscreened`, whatever time was left. Now it is read once more inside its own 20 s; still unread
 * it is turned away as before, and one the guard held is never read again. A stand-in guard
 * unanswered or holding on cue, a stand-in store, a made-up request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import { screenUnavailable } from "@core/ports/content-screen";
import type { ScreenLike } from "@agent/lib/messaging/screen";

const world = vi.hoisted(() => ({
  unanswered: 0,
  held: false,
  asked: 0,
  kept: 0,
}));

function outcomeOf(
  status: ScreenOutcome["status"],
  unreadBecause: readonly string[] = []
): ScreenOutcome {
  return {
    status,
    windows: [],
    canonicalWindows: [],
    ms: 1,
    model: "guard-stand-in",
    unreadBecause,
  };
}

const guard: ScreenLike = {
  screen: () => {
    world.asked += 1;
    if (world.held) return Promise.resolve(outcomeOf("injected"));
    if (world.unanswered > 0) {
      world.unanswered -= 1;
      return Promise.resolve(outcomeOf("unscreened", [screenUnavailable]));
    }
    return Promise.resolve(outcomeOf("clean"));
  },
};

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: {
            markets: {
              au: { status: "internal", features: { screenQueue: true } },
            },
          },
        }),
    },
    stackFor: () => ({ contentScreen: guard }),
  },
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/agent-peers", () => ({
  keepRequest: () => {
    world.kept += 1;
    return Promise.resolve({ taskId: "task-1", fresh: false });
  },
  noteRequestTold: () => Promise.resolve(),
  ownerOfHandle: () => Promise.resolve(undefined),
  spendTokenId: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));

const { takeRequest } = await import("@agent/lib/a2a/inbound");

async function taken() {
  const pending = takeRequest(
    {
      userId: "u1",
      market: "au",
      subjectHash: "subject-1",
      blocked: [],
      bots: [],
      handle: "maya",
    },
    "https://agent.example.test",
    {
      messageId: "msg-1",
      contextId: undefined,
      text: "Could Maya meet on Thursday afternoon about the venue booking?",
      skill: undefined,
    }
  );
  await vi.advanceTimersByTimeAsync(1000);
  return pending;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  world.unanswered = 0;
  world.held = false;
  world.asked = 0;
  world.kept = 0;
});

describe("another agent's request, the guard unanswered (TKC13)", () => {
  it("is read once more and taken (was turned away as unscreened)", async () => {
    world.unanswered = 1;
    expect((await taken()).outcome).toBe("task");
    expect(world.asked).toBe(2);
    expect(world.kept).toBe(1);
  });

  it("still unread, is turned away and nothing is kept", async () => {
    world.unanswered = 5;
    expect((await taken()).outcome).toBe("unscreened");
    expect(world.asked).toBe(2);
    expect(world.kept).toBe(0);
  });

  it("held by the guard, is read once and turned away", async () => {
    world.held = true;
    expect((await taken()).outcome).toBe("injected");
    expect(world.asked).toBe(1);
    expect(world.kept).toBe(0);
  });
});
