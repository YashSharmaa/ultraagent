/**
 * The reads through the content screen TKC11 left (TKC12, now TKC13): a read made directly through
 * `readThroughScreen` (a person's message to another, A2A, the MCP server, agent mail, an errand's
 * reply) and a background read (`passedBackgroundRead`, and `backgroundReadOf` where its caller asks
 * for it). Before, each waited for one of the guard's slots only until `guardWaitMs` from when it
 * began and was read once: a guard that was late, or did not answer once, left the words unread.
 * Now such a read waits for a slot until its own budget and is read once more inside it where the
 * guard did not answer; one the screen held is never read again, and one still unread stays unread,
 * never clean. A stand-in guard that is late or unanswered on cue, the test's own clock (no real
 * sleep), made-up words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentScreenConfig } from "@config/settings";
import type { ScreenOutcome } from "@core/content-screen/screen";
import type { Ctl } from "@core/ports/common";
import { screenUnavailable } from "@core/ports/content-screen";
import type { ScreenLike } from "@agent/lib/messaging/screen";

interface World {
  /** How many reads, from the first, the guard fails on (no answer at all). */
  unanswered: number;
  /** How long the guard takes to answer each check; 0 at once. */
  lateMs: number;
  /** The guard holds every text. */
  held: boolean;
  readonly how: Parameters<ScreenLike["screen"]>[3][];
  readonly asked: string[];
}
const world = vi.hoisted((): World => ({
  unanswered: 0,
  lateMs: 0,
  held: false,
  how: [],
  asked: [],
}));

function outcomeOf(
  text: string,
  status: ScreenOutcome["status"],
  unreadBecause: readonly string[] = []
): ScreenOutcome {
  return {
    status,
    windows: [
      {
        start: 0,
        end: text.length,
        labels: [],
        verdict:
          status === "unscreened"
            ? "unread"
            : status === "injected"
              ? "injected"
              : "clean",
      },
    ],
    canonicalWindows: [],
    ms: 1,
    model: "guard-stand-in",
    unreadBecause,
  };
}

/**
 * The guard as the screen's queue meets it: a check whose slot comes later than `guardWaitMs` is
 * cut off there (`queued`) unless the read waits until its budget (`untilBudget`), and then it
 * answers when it answers, or is cut off by the budget (`aborted`).
 */
const guard: ScreenLike = {
  screen: (input, ctl, _now, how) => {
    world.how.push(how);
    world.asked.push(input.text);
    if (world.held) {
      return Promise.resolve(outcomeOf(input.text, "injected"));
    }
    if (world.unanswered > 0) {
      world.unanswered -= 1;
      return Promise.resolve(
        outcomeOf(input.text, "unscreened", [screenUnavailable])
      );
    }
    if (world.lateMs === 0) {
      return Promise.resolve(outcomeOf(input.text, "clean"));
    }
    if (
      how?.untilBudget !== true &&
      world.lateMs > contentScreenConfig.guardWaitMs
    ) {
      return Promise.resolve(outcomeOf(input.text, "unscreened", ["queued"]));
    }
    return new Promise((resolve) => {
      if (ctl.signal.aborted) {
        resolve(outcomeOf(input.text, "unscreened", ["aborted"]));
        return;
      }
      const timer = setTimeout(() => {
        resolve(outcomeOf(input.text, "clean"));
      }, world.lateMs);
      ctl.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve(outcomeOf(input.text, "unscreened", ["aborted"]));
        },
        { once: true }
      );
    });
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
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@db", () => ({ db: {} }));

const { backgroundReadOf, passedBackgroundRead, readThroughScreen } =
  await import("@agent/lib/messaging/screen");

const words =
  "Hi Priya, the Thursday stand-up moves to 10:30 in room 4. Bring the Q3 deck.";

/** A budget on the test's own clock: `ms` from now. */
function budget(ms: number): Ctl {
  const ended = new AbortController();
  setTimeout(() => {
    ended.abort();
  }, ms);
  return { market: "au", signal: ended.signal };
}

/** A direct read as the changed callers make it: its own budget, asked again inside it (TKC13). */
const direct = (ctl: Ctl, askAgain = true) =>
  readThroughScreen(
    guard,
    { text: words, source: "person_message" },
    ctl,
    Date.now,
    undefined,
    false,
    false,
    undefined,
    askAgain,
    askAgain
  );

/** Runs a read while the test's own clock moves on, past every wait it may take. */
async function withClock<T>(read: () => Promise<T>, ms = 30_000): Promise<T> {
  const pending = read();
  await vi.advanceTimersByTimeAsync(ms);
  return pending;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  world.unanswered = 0;
  world.lateMs = 0;
  world.held = false;
  world.how.length = 0;
  world.asked.length = 0;
});

describe("a direct read through the screen, inside its own budget (TKC13)", () => {
  it("waits for a late guard until its budget and passes (was cut off at guardWaitMs, unread)", async () => {
    world.lateMs = contentScreenConfig.guardWaitMs + 1000;
    const before = await withClock(() => direct(budget(15_000), false));
    expect(before.read.status).toBe("unscreened");
    world.how.length = 0;
    const { read } = await withClock(() => direct(budget(15_000)));
    expect(world.how[0]).toMatchObject({ queued: true, untilBudget: true });
    expect(read.status).toBe("clean");
    expect(read.text).toBe(words);
  });

  it("a guard later than the whole budget leaves it unread, never clean, and it is not read again", async () => {
    world.lateMs = 20_000;
    const { read } = await withClock(() => direct(budget(15_000)));
    expect(world.asked).toHaveLength(1);
    expect(read.status).toBe("unscreened");
  });

  it("is read once more where the guard did not answer, and passes (was unread)", async () => {
    world.unanswered = 1;
    const { read } = await withClock(() => direct(budget(15_000)));
    expect(world.asked).toEqual([words, words]);
    expect(read.status).toBe("clean");
  });

  it("still unanswered after the second read, stays unread, asked exactly twice", async () => {
    world.unanswered = 5;
    const { read } = await withClock(() => direct(budget(15_000)));
    expect(world.asked).toHaveLength(2);
    expect(read.status).toBe("unscreened");
  });

  it("held by the guard, is never read again and stays held", async () => {
    world.held = true;
    const { read } = await withClock(() => direct(budget(15_000)));
    expect(world.asked).toHaveLength(1);
    expect(read.status).toBe("injected");
    expect(read.text).not.toContain("stand-up");
  });

  it("with its budget already spent, is not read again", async () => {
    world.unanswered = 1;
    const spent = new AbortController();
    spent.abort();
    const { read } = await withClock(() =>
      direct({ market: "au", signal: spent.signal })
    );
    expect(world.asked).toHaveLength(1);
    expect(read.status).toBe("unscreened");
  });

  it("left as it was, is read once, as before", async () => {
    world.unanswered = 1;
    const { read } = await withClock(() => direct(budget(15_000), false));
    expect(world.asked).toHaveLength(1);
    expect(read.status).toBe("unscreened");
  });
});

describe("a background read through the screen (TKC13)", () => {
  it("passedBackgroundRead reads an unanswered text once more and hands it on (was undefined)", async () => {
    world.unanswered = 1;
    const passed = await withClock(() =>
      passedBackgroundRead(guard, words, "email", budget(20_000))
    );
    expect(world.asked).toHaveLength(2);
    expect(world.how[0]).toMatchObject({
      queued: true,
      background: true,
      untilBudget: true,
    });
    expect(passed?.status).toBe("clean");
  });

  it("passedBackgroundRead waits for a late guard inside its budget (was cut off at guardWaitMs)", async () => {
    world.lateMs = contentScreenConfig.guardWaitMs + 2000;
    const passed = await withClock(() =>
      passedBackgroundRead(guard, words, "email", budget(20_000))
    );
    expect(passed?.status).toBe("clean");
  });

  it("passedBackgroundRead hands on nothing the guard held, read once", async () => {
    world.held = true;
    const passed = await withClock(() =>
      passedBackgroundRead(guard, words, "email", budget(20_000))
    );
    expect(world.asked).toHaveLength(1);
    expect(passed).toBeUndefined();
  });

  it("passedBackgroundRead hands on nothing still unread", async () => {
    world.unanswered = 5;
    const passed = await withClock(() =>
      passedBackgroundRead(guard, words, "email", budget(20_000))
    );
    expect(world.asked).toHaveLength(2);
    expect(passed).toBeUndefined();
  });

  it("backgroundReadOf asks again only where its caller asks, so TKC1's own once-more is not doubled", async () => {
    world.unanswered = 1;
    const once = await withClock(() =>
      backgroundReadOf(guard, words, "tool_result", budget(20_000))
    );
    expect(world.asked).toHaveLength(1);
    expect(once.status).toBe("unscreened");
    world.asked.length = 0;
    world.unanswered = 1;
    const again = await withClock(() =>
      backgroundReadOf(guard, words, "tool_result", budget(20_000), true)
    );
    expect(world.asked).toHaveLength(2);
    expect(again.status).toBe("clean");
  });
});
