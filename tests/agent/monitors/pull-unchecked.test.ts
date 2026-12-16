/**
 * A subject watch's read-out where the guard did not answer (TKC13; TKC12's open row). Before, the
 * mail that set it off was read through the screen once, and one the guard did not answer reached
 * no model and the alert said "Couldn't find in it", which was not true: nobody had read it. Now it
 * is read once more inside its own time, and still unread every thing asked for comes back marked
 * `unchecked`, so the alert says it could not be checked just now. A mail the guard held stays
 * held, as before. A stand-in guard unanswered or holding on cue, a stand-in model, a made-up mail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import { screenUnavailable } from "@core/ports/content-screen";
import type { ScreenLike } from "@agent/lib/messaging/screen";
import { seedPrompts } from "@tests/helpers/prompts";

const world = vi.hoisted(() => ({
  /** How many reads, from the first, the guard does not answer. */
  unanswered: 0,
  held: false,
  asked: 0,
  modelCalls: 0,
}));

const body =
  "Hi, thanks for asking. 500 flyers come to A$120, ready by Friday. Cheers, Apex Printers";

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
    stackFor: () => ({
      contentScreen: guard,
      llm: {
        complete: () => {
          world.modelCalls += 1;
          return Promise.resolve({ text: '{"values":["A$120"]}' });
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  onConnectedAccount: () =>
    Promise.resolve({
      id: "t1",
      messages: [{ id: "m1", threadId: "t1", subject: "Quote", body }],
    }),
}));
vi.mock("@agent/lib/registry/call", () => ({
  promptsFor: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@db", () => ({ db: {} }));

const { pullFromMail } = await import("@agent/lib/monitors/pull");

async function pulled() {
  const pending = pullFromMail({
    market: "au",
    userId: "u1",
    mailbox: "google",
    fields: ["price"],
    message: { id: "m1", threadId: "t1" },
    correlationHash: "subject-1",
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
  world.modelCalls = 0;
});

describe("a subject watch's read-out, the guard unanswered (TKC13)", () => {
  it("reads the mail once more and tells the price (was: couldn't find it)", async () => {
    world.unanswered = 1;
    expect(await pulled()).toEqual([{ field: "price", value: "A$120" }]);
    expect(world.asked).toBe(2);
  });

  it("still unread, says each thing as not checked, and no model reads the mail", async () => {
    world.unanswered = 5;
    expect(await pulled()).toEqual([
      { field: "price", value: undefined, unchecked: true },
    ]);
    expect(world.asked).toBe(2);
    expect(world.modelCalls).toBe(0);
  });

  it("held by the guard, is read once, reaches no model, and is never said as unchecked", async () => {
    world.held = true;
    expect(await pulled()).toEqual([{ field: "price", value: undefined }]);
    expect(world.asked).toBe(1);
    expect(world.modelCalls).toBe(0);
  });
});
