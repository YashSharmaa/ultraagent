/**
 * An errand reply's body, where the guard did not answer (TKC13; TKC12's open row). Before, the
 * body was read through the screen once, and one the guard did not answer reached no model, so the
 * reply's line said its subject alone. Now it is read once more inside its own time; still unread
 * it reaches no model and the line says the subject, as before; one the guard held is never read
 * again. A stand-in guard unanswered or holding on cue, a stand-in model, a made-up reply.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import type { DecideRequest, DecideResult } from "@core/ports/llm";
import { screenUnavailable } from "@core/ports/content-screen";
import type { ScreenLike } from "@agent/lib/messaging/screen";
import { seedPrompts } from "@tests/helpers/prompts";

const world = vi.hoisted(() => ({
  unanswered: 0,
  held: false,
  /** How many times the reply's own body was put to the guard. */
  asked: 0,
  written: 0,
}));

const body = "Hi, thanks for asking. Deposit: A$200, due before the booking.";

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
  screen: (input) => {
    if (input.text.includes("Hi, thanks for asking.")) world.asked += 1;
    if (world.held) return Promise.resolve(outcomeOf("injected"));
    if (world.unanswered > 0) {
      world.unanswered -= 1;
      return Promise.resolve(outcomeOf("unscreened", [screenUnavailable]));
    }
    return Promise.resolve(outcomeOf("clean"));
  },
};

const llm = {
  complete: () => {
    world.written += 1;
    return Promise.resolve({
      text: "Deposit: A$200, due before the booking.",
    });
  },
  decide: (request: DecideRequest): Promise<DecideResult> =>
    Promise.resolve({
      answers: request.questions.map(({ id }) => ({
        id,
        value: true,
        probability: 0.95,
      })),
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    }),
};

vi.mock("@db", () => ({ db: {} }));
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
    stackFor: () => ({ contentScreen: guard, llm }),
  },
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  onConnectedAccount: () =>
    Promise.resolve({
      id: "thread",
      messages: [{ id: "r1", threadId: "thread", body }],
    }),
}));
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/registry/call", () => ({
  callPrompts: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
  auditLater: () => undefined,
}));

const { gistOf } = await import("@agent/lib/monitors/errand");

async function gist() {
  const pending = gistOf({
    // SAFETY: the stand-in has the two ports a gist uses.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stack's two ports alone.
    stack: { contentScreen: guard, llm } as never,
    market: "au",
    userId: "user-1",
    subject: "Re: Deposit for the hall",
    message: { id: "r1", threadId: "thread" },
  });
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
  world.written = 0;
});

describe("an errand reply's body, the guard unanswered (TKC13)", () => {
  it("is read once more and its gist said (was the subject alone)", async () => {
    world.unanswered = 1;
    expect(await gist()).toBe("Deposit: A$200, due before the booking.");
    // Read twice for the gist, then once more as the facts its line is read against.
    expect(world.asked).toBe(3);
    expect(world.written).toBe(1);
  });

  it("still unread, reaches no model", async () => {
    world.unanswered = 5;
    expect(await gist()).toBeUndefined();
    expect(world.asked).toBe(2);
    expect(world.written).toBe(0);
  });

  it("held by the guard, is read once and reaches no model", async () => {
    world.held = true;
    expect(await gist()).toBeUndefined();
    expect(world.asked).toBe(1);
    expect(world.written).toBe(0);
  });
});
