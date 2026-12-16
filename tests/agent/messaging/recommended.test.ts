/**
 * A coordinator's question with its own recommended choice (C3): the acceptance run's flight search
 * asked "Which currency is your $900 limit in?" with "US dollars (Recommended)" (28). Where one typed
 * read says it is not theirs alone to answer (their consent or their money), it goes ahead with that
 * choice and says so; anything else asks them as before. On the real registry's seeds and a fake
 * decision layer, at $0. Made-up words.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DecideRequest } from "@core/ports/llm";
import { messagingAuth } from "@agent/lib/messaging/attributes";

interface World {
  /** What the decision layer says of whether the question is theirs alone to answer. */
  answer: "yes" | "no" | "none" | "fails";
  /** Each request it was asked. */
  asked: DecideRequest[];
}
const world = vi.hoisted((): World => ({ answer: "no", asked: [] }));

vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string;
      readonly market: string;
    }) => seedRegistry.forTurn(turn.turnKey, { market: turn.market }),
  };
});
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      routing: { market: "in" },
      stack: {
        llm: {
          decide: (request: DecideRequest) => {
            world.asked.push(request);
            if (world.answer === "fails") {
              return Promise.reject(new Error("the decision layer is down"));
            }
            return Promise.resolve({
              answers:
                world.answer === "none"
                  ? []
                  : [
                      {
                        id: "needs_their_say",
                        value: world.answer === "yes",
                        probability: world.answer === "yes" ? 0.91 : 0.06,
                      },
                    ],
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            });
          },
        },
      },
      ctl: (signal?: AbortSignal) => ({
        market: "in",
        signal: signal ?? new AbortController().signal,
      }),
    }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));

const { recommendedGoesAhead } =
  await import("@agent/lib/messaging/recommended");
const { askedFirst, noteCallAsked } =
  await import("@agent/lib/messaging/asked-first");

let count = 0;
function aTurn(parent = false) {
  count += 1;
  const turnKey = `turn-recommended-${String(count)}`;
  const auth = {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "in",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "subject-1",
    }),
    initiator: null,
  };
  // SAFETY: the policy reads the session's auth and whether it has a parent, and nothing else.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a policy reads.
  const session = (
    parent
      ? { auth, id: "session-1", parent: { sessionId: "root-1" } }
      : { auth, id: "session-1" }
  ) as never;
  return { turnKey, session };
}

const currency = {
  question: "Which currency is your $900 limit in?",
  options: [
    {
      label: "US dollars (Recommended)",
      description: "Fares are compared in US dollars.",
    },
    {
      label: "Australian dollars",
      description: "Fares are compared in Australian dollars.",
    },
  ],
};

beforeEach(() => {
  world.answer = "no";
  world.asked = [];
});

describe("a question with the coordinator's own recommended choice (C3)", () => {
  it("goes ahead with that choice and says so, where it is not theirs alone to answer", async () => {
    const { session } = aTurn();
    const verdict = await recommendedGoesAhead({
      session,
      toolName: "ask_question",
      toolInput: currency,
      callId: "q-1",
    });
    expect(verdict).toEqual({
      type: "denied",
      reason:
        "Nothing was asked: this is not one only they can answer. Go ahead with your own recommended choice, US dollars, and say in one short line that you went with it and they can change it.",
    });
    // One typed question, with the question and its choices as the coordinator wrote them.
    expect(world.asked).toHaveLength(1);
    const [asked] = world.asked;
    expect(asked?.questions.map(({ id }) => id)).toEqual(["needs_their_say"]);
    expect(JSON.stringify(asked?.questions)).toContain(
      "Which currency is your $900 limit in?"
    );
  });

  it.each(["yes", "none", "fails"] as const)(
    "asks them as before where the read answers %s",
    async (answer) => {
      world.answer = answer;
      const { session } = aTurn();
      expect(
        await recommendedGoesAhead({
          session,
          toolName: "ask_question",
          toolInput: currency,
          callId: "q-2",
        })
      ).toBeUndefined();
    }
  );

  it("reads nothing for a question with no recommended choice, a worker's, or any other tool", () => {
    const { session } = aTurn();
    expect(
      recommendedGoesAhead({
        session,
        toolName: "ask_question",
        toolInput: {
          question: "Which currency is your $900 limit in?",
          options: [{ label: "US dollars" }, { label: "Australian dollars" }],
        },
        callId: "q-3",
      })
    ).toBeUndefined();
    expect(
      recommendedGoesAhead({
        session: aTurn(true).session,
        toolName: "ask_question",
        toolInput: currency,
        callId: "q-4",
      })
    ).toBeUndefined();
    expect(
      recommendedGoesAhead({
        session,
        toolName: "web_search",
        toolInput: currency,
        callId: "q-5",
      })
    ).toBeUndefined();
    expect(world.asked).toEqual([]);
  });

  it("holds nothing irreversible back on a question that went ahead and put nothing to them (LPA4)", async () => {
    const { turnKey, session } = aTurn();
    noteCallAsked({
      turnKey,
      callId: "q-6",
      toolName: "ask_question",
      runId: "run-6",
    });
    noteCallAsked({
      turnKey,
      callId: "erase-6",
      toolName: "delete_everything",
      runId: "run-6",
    });
    // Asked, the same step's erase waits for their answer (LPA4).
    expect(
      askedFirst({ session, toolName: "delete_everything", callId: "erase-6" })
    ).toMatchObject({ type: "denied" });
    expect(
      await recommendedGoesAhead({
        session,
        toolName: "ask_question",
        toolInput: currency,
        callId: "q-6",
      })
    ).toMatchObject({ type: "denied" });
    expect(
      askedFirst({ session, toolName: "delete_everything", callId: "erase-6" })
    ).toBeUndefined();
  });
});
