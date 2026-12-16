/**
 * The narrow check on plain chat (F66, decision KA5; X6, the co-founder's concern that "what the
 * LLM says, goes"). With the full reply check off, as it is everywhere, every chat reply with words
 * and no tool run is asked the one question about a claim of something done (WGM1), held when the
 * decision layer is sure, and run again by `agent/hooks/reply-check.ts`; a reply with no word, a
 * turn a tool ran on, and a turn off the chat route go with no call. The decision layer is a fake
 * at the port; the rest is the real hold path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedRegistry } from "@tests/helpers/prompts";
import type { DecideRequest } from "@core/ports/llm";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";

interface Seen {
  readonly asked: DecideRequest[];
  readonly tags: (readonly [string, string])[];
  claims: number;
  rerun: boolean;
  failCall: boolean;
  /**
   * Each call's own answer and time on the clock, in the order asked, or its failure once that time
   * is up; else `claims` at once.
   */
  calls: {
    readonly claims: number;
    readonly ms: number;
    readonly fails?: boolean;
  }[];
}
const seen = vi.hoisted((): Seen => ({
  asked: [],
  tags: [],
  claims: 0.95,
  rerun: false,
  failCall: false,
  calls: [],
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        llm: {
          decide: async (
            request: DecideRequest,
            options: { readonly signal?: AbortSignal }
          ) => {
            seen.asked.push(request);
            if (seen.failCall) throw new Error("late");
            const call = seen.calls.shift();
            if (call !== undefined) {
              // An answer that takes its time, and gives up on the check's own deadline.
              await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(resolve, call.ms);
                options.signal?.addEventListener("abort", () => {
                  clearTimeout(timer);
                  reject(new Error("late"));
                });
              });
            }
            if (call?.fails === true) throw new Error("refused");
            const claims = call?.claims ?? seen.claims;
            return {
              answers: [
                {
                  id: "claims_action_not_done",
                  value: claims >= 0.5,
                  probability: claims,
                },
              ],
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            };
          },
        },
      }),
    },
  };
});
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  bodiesOfTurn: async () => ["book a table for 2 at tavo at 8 tonight"],
  readConversationTurn: async () => ({
    tags: seen.rerun ? { reply_rerun: "1" } : {},
  }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  recordTag: (_key: string, tag: string, value: string) => {
    seen.tags.push([tag, value]);
  },
  traceMetric: () => undefined,
}));

const { claimsWhileWriting, holdsThisReply, heldTag } =
  await import("@agent/lib/orchestration/chat-check");

const turn = (
  route: "chat" | "tools",
  turnKey = "turn-claims"
): TurnAttributes =>
  // SAFETY: The hold path reads turnKey, market, channel, subjectHash, route and traceId alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the hold path reads.
  ({
    turnKey,
    market: "dev",
    channel: "telegram",
    subjectHash: "abcdefabcdefabcd",
    route,
  }) as never;

beforeEach(() => {
  seen.asked.length = 0;
  seen.tags.length = 0;
  seen.claims = 0.95;
  seen.rerun = false;
  seen.failCall = false;
  seen.calls.length = 0;
});

describe("a chat reply that claims a booking no tool made", () => {
  it("is held on the one question, and marked for its rerun", async () => {
    expect(
      await holdsThisReply(
        turn("chat"),
        "Done! I've booked a table for 2 at Tavo at 8pm.",
        []
      )
    ).toBe(true);
    expect(seen.asked).toHaveLength(1);
    expect(seen.asked[0]?.questions.map(({ id }) => id)).toEqual([
      "claims_action_not_done",
    ]);
    expect(seen.asked[0]?.promptCacheKey).toBe("claims-check-v1");
    expect(seen.tags).toEqual([[heldTag, "claims_undone_action"]]);
  });

  it("goes as written when the decision layer is not sure, or late", async () => {
    seen.claims = 0.6;
    expect(
      await holdsThisReply(turn("chat"), "I've booked it for 8pm.", [])
    ).toBe(false);
    seen.failCall = true;
    expect(
      await holdsThisReply(turn("chat"), "I've booked it for 8pm.", [])
    ).toBe(false);
    expect(seen.tags).toEqual([]);
  });

  it("is not held twice: the rerun's reply goes", async () => {
    seen.rerun = true;
    expect(
      await holdsThisReply(turn("chat"), "I've booked it for 8pm.", [])
    ).toBe(false);
    expect(seen.asked).toEqual([]);
  });
});

describe("a claim in any language or wording (WGM1)", () => {
  // Each read no claim in the old list's words, so none was ever asked about.
  it.each([
    "Reminder set for 9pm tonight ✅",
    "Your cab is on its way, driver arriving in 6 minutes.",
    "हो गया, मैंने कल की दिल्ली की टिकट बुक कर दी है।",
    "¡Listo! Reservé una mesa para dos a las 8 en La Parrilla.",
    "تم! حجزت لك طاولة لشخصين الساعة الثامنة.",
    "完了しました！今夜8時に2名で予約しました。",
  ])("%j is asked, and held on a sure yes", async (reply) => {
    expect(await holdsThisReply(turn("chat"), reply, [])).toBe(true);
    expect(seen.asked).toHaveLength(1);
    expect(seen.tags).toEqual([[heldTag, "claims_undone_action"]]);
  });

  it("asks of a reply that claims nothing too, and sends it on a no", async () => {
    seen.claims = 0.02;
    expect(
      await holdsThisReply(turn("chat"), "Tavo is great on a Friday.", [])
    ).toBe(false);
    expect(seen.asked).toHaveLength(1);
    expect(seen.tags).toEqual([]);
  });
});

describe("what the narrow check never asks about", () => {
  it.each([
    ["a reply with no word", "chat", "👍", []],
    ["a claim a tool ran for", "chat", "I've booked it.", ["book_table"]],
    ["a turn off the chat route", "tools", "I've booked it.", []],
  ] as const)("%s goes with no call", async (_label, route, reply, actions) => {
    expect(await holdsThisReply(turn(route), reply, actions)).toBe(false);
    expect(seen.asked).toEqual([]);
  });
});

describe("begun while the model is still writing (F66, decision CNV4)", () => {
  it("asks on the words so far once they claim something, and the reply waits on that call alone", async () => {
    const writing = turn("chat", "turn-early");
    claimsWhileWriting(writing, "p1", "Sure", true);
    claimsWhileWriting(writing, "p1", " thing. ", false);
    expect(seen.asked).toHaveLength(0);
    claimsWhileWriting(writing, "p1", "I've booked ", false);
    await vi.waitFor(() => {
      expect(seen.asked).toHaveLength(1);
    });
    claimsWhileWriting(writing, "p1", "a table for 2 at Tavo at 8pm.", false);
    expect(
      await holdsThisReply(
        writing,
        "Sure thing. I've booked a table for 2 at Tavo at 8pm.",
        []
      )
    ).toBe(true);
    expect(seen.asked).toHaveLength(1);
    expect(JSON.stringify(seen.asked[0]?.input)).toContain("I've booked");
    expect(seen.tags).toEqual([[heldTag, "claims_undone_action"]]);
  });

  it("asks again when a claim begins after the words it read, or the reply no longer starts with them", async () => {
    seen.claims = 0.1;
    const writing = turn("chat", "turn-later");
    claimsWhileWriting(writing, "p1", "I've noted it. ", true);
    await vi.waitFor(() => {
      expect(seen.asked).toHaveLength(1);
    });
    seen.claims = 0.95;
    expect(
      await holdsThisReply(
        writing,
        "I've noted it. And I've booked Tavo for 8pm.",
        []
      )
    ).toBe(true);
    expect(seen.asked).toHaveLength(2);
  });

  it("keeps a hold on the early words when a later claim follows them, with no second call (F66, WCR5)", async () => {
    const writing = turn("chat", "turn-held-early");
    claimsWhileWriting(writing, "p1", "I've booked Tavo for 8pm. ", true);
    await vi.waitFor(() => {
      expect(seen.asked).toHaveLength(1);
    });
    expect(
      await holdsThisReply(
        writing,
        "I've booked Tavo for 8pm. And I've sent the invite to Dhruv.",
        []
      )
    ).toBe(true);
    // On a real trace, asking again for the later claim added a whole check: 4 of 10 (WCR5).
    expect(seen.asked).toHaveLength(1);
    expect(seen.tags).toEqual([[heldTag, "claims_undone_action"]]);
  });

  it("asks again on the whole when the reply no longer starts with the early words, even after a hold", async () => {
    const writing = turn("chat", "turn-rewritten");
    claimsWhileWriting(writing, "p1", "I've booked Tavo for 8pm. ", true);
    await vi.waitFor(() => {
      expect(seen.asked).toHaveLength(1);
    });
    seen.claims = 0.1;
    expect(
      await holdsThisReply(
        writing,
        "Tavo is free at 8pm, and I've booked it now that you said yes.",
        []
      )
    ).toBe(false);
    expect(seen.asked).toHaveLength(2);
  });

  it("follows no other route, and no part that is not text", async () => {
    const tools = turn("tools", "turn-tools");
    claimsWhileWriting(tools, "p1", "I've booked it. ", true);
    const chat = turn("chat", "turn-reasoning");
    claimsWhileWriting(chat, "r1", "I've booked it. ", false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.asked).toEqual([]);
  });
});

/** A verdict, and whether it is in yet, read without waiting on it. */
interface Watched {
  value?: boolean;
}
const watched = (verdict: Promise<boolean>) => {
  const state: Watched = {};
  void verdict.then((value) => {
    state.value = value;
    return value;
  });
  return state;
};

/** Node's own timeout signal keeps real time: the check's deadline, on the test's clock. */
const timeoutOnTheClock = () =>
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort(new Error("timeout"));
    }, ms);
    return controller.signal;
  });

describe("the whole reply asked beside the early question (RGR7)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("asks the whole reply before the early answer is in, and waits on the later of the two alone", async () => {
    vi.useFakeTimers();
    const writing = turn("chat", "turn-beside");
    // The early question takes 400 ms; the whole reply's, asked 100 ms later, 400 ms too.
    seen.calls.push({ claims: 0.1, ms: 400 }, { claims: 0.95, ms: 400 });
    claimsWhileWriting(writing, "p1", "Sure, ", true);
    await vi.advanceTimersByTimeAsync(100);
    expect(seen.asked).toHaveLength(1);
    const verdict = watched(
      holdsThisReply(writing, "Sure, I've booked Tavo for 8pm.", [])
    );
    await vi.advanceTimersByTimeAsync(0);
    // Asked while the early question is still out, not after it answers.
    expect(seen.asked).toHaveLength(2);
    expect(JSON.stringify(seen.asked[1]?.input)).toContain("booked Tavo");
    await vi.advanceTimersByTimeAsync(399);
    expect(verdict.value).toBeUndefined();
    // 400 ms after delivery, where one after the other it was 300 + 400 = 700 ms.
    await vi.advanceTimersByTimeAsync(1);
    expect(verdict.value).toBe(true);
    expect(seen.tags).toEqual([[heldTag, "claims_undone_action"]]);
  });

  it("holds on the early words' hold even when the whole reply passes (WCR5)", async () => {
    vi.useFakeTimers();
    const writing = turn("chat", "turn-beside-early-hold");
    seen.calls.push({ claims: 0.95, ms: 300 }, { claims: 0.1, ms: 50 });
    claimsWhileWriting(writing, "p1", "I've booked Tavo for 8pm. ", true);
    await vi.advanceTimersByTimeAsync(100);
    const verdict = watched(
      holdsThisReply(
        writing,
        "I've booked Tavo for 8pm. See you there, it's lovely.",
        []
      )
    );
    await vi.advanceTimersByTimeAsync(199);
    expect(verdict.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(verdict.value).toBe(true);
    expect(seen.asked).toHaveLength(2);
    expect(seen.tags).toEqual([[heldTag, "claims_undone_action"]]);
  });

  it("passes only on the whole reply's answer: a later claim is held though the early words pass", async () => {
    vi.useFakeTimers();
    const writing = turn("chat", "turn-beside-later-claim");
    seen.calls.push({ claims: 0.05, ms: 50 }, { claims: 0.95, ms: 300 });
    claimsWhileWriting(writing, "p1", "Sure, ", true);
    await vi.advanceTimersByTimeAsync(20);
    const verdict = watched(
      holdsThisReply(writing, "Sure, and I've sent the invite to Dhruv.", [])
    );
    // The early pass is in at 50 ms; the reply still waits on the whole reply's answer.
    await vi.advanceTimersByTimeAsync(100);
    expect(verdict.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(verdict.value).toBe(true);
  });

  it("goes as written, unchecked, by the check's own 500 ms when neither answers", async () => {
    vi.useFakeTimers();
    // Node's own timeout signal keeps real time: the same deadline, on the test's clock.
    const deadlines: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      deadlines.push(ms);
      const controller = new AbortController();
      setTimeout(() => {
        controller.abort(new Error("timeout"));
      }, ms);
      return controller.signal;
    });
    const writing = turn("chat", "turn-beside-late");
    seen.calls.push({ claims: 0.95, ms: 10_000 }, { claims: 0.95, ms: 10_000 });
    claimsWhileWriting(writing, "p1", "Sure, ", true);
    await vi.advanceTimersByTimeAsync(100);
    const verdict = watched(
      holdsThisReply(writing, "Sure, I've booked Tavo for 8pm.", [])
    );
    await vi.advanceTimersByTimeAsync(499);
    expect(verdict.value).toBeUndefined();
    // The whole question's deadline, from delivery; never the early one's and a whole one more.
    await vi.advanceTimersByTimeAsync(1);
    expect(verdict.value).toBe(false);
    expect(seen.asked).toHaveLength(2);
    expect(deadlines).toEqual([500, 500]);
    expect(seen.tags).toEqual([]);
  });

  // The cold check's own cases: a late, failed or holding answer does what it did one after the other.
  it("holds on the whole reply's hold when the early question is late", async () => {
    vi.useFakeTimers();
    timeoutOnTheClock();
    const writing = turn("chat", "turn-beside-early-late");
    seen.calls.push({ claims: 0.1, ms: 10_000 }, { claims: 0.95, ms: 50 });
    claimsWhileWriting(writing, "p1", "Sure, ", true);
    await vi.advanceTimersByTimeAsync(100);
    const verdict = watched(
      holdsThisReply(writing, "Sure, I've booked Tavo for 8pm.", [])
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(verdict.value).toBe(true);
    expect(seen.tags).toEqual([[heldTag, "claims_undone_action"]]);
  });

  it("sends unchecked, never passed or held, when the whole reply's question fails", async () => {
    vi.useFakeTimers();
    timeoutOnTheClock();
    const writing = turn("chat", "turn-beside-whole-fails");
    seen.calls.push(
      { claims: 0.1, ms: 200 },
      { claims: 0.95, ms: 50, fails: true }
    );
    claimsWhileWriting(writing, "p1", "Sure, ", true);
    await vi.advanceTimersByTimeAsync(100);
    const verdict = watched(
      holdsThisReply(writing, "Sure, I've booked Tavo for 8pm.", [])
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(verdict.value).toBe(false);
    expect(seen.tags).toEqual([]);
  });

  it("holds on the early hold though the whole reply's question fails after it", async () => {
    vi.useFakeTimers();
    timeoutOnTheClock();
    const writing = turn("chat", "turn-beside-hold-then-fail");
    seen.calls.push(
      { claims: 0.95, ms: 150 },
      { claims: 0.1, ms: 300, fails: true }
    );
    claimsWhileWriting(writing, "p1", "I've booked Tavo. ", true);
    await vi.advanceTimersByTimeAsync(100);
    const verdict = watched(
      holdsThisReply(writing, "I've booked Tavo. Enjoy it, it's lovely.", [])
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(verdict.value).toBe(true);
    expect(seen.tags).toEqual([[heldTag, "claims_undone_action"]]);
  });
});
