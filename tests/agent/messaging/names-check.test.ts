/**
 * A plain chat reply that names someone or something of theirs with a name nothing on the turn
 * shows is held and written once more (cause 9 of the 2026-11-22 replay, decision QW5). The
 * decision layer is a fake at the port and the stores are fakes at their services; the rest is the
 * real hold path. Every situation is made up, and none is from the acceptance tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedRegistry } from "@tests/helpers/prompts";
import type { DecideRequest } from "@core/ports/llm";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";

interface Seen {
  readonly asked: DecideRequest[];
  readonly tags: (readonly [string, string])[];
  claimsAsked: number;
  chance: number;
  /** The arm the gate's port names as having answered. */
  arm: string | undefined;
  failCall: boolean;
  rerun: boolean;
  transcript: string[];
  kept: string[];
  said: string[];
  failRecord: boolean;
}
const seen = vi.hoisted((): Seen => ({
  asked: [],
  tags: [],
  claimsAsked: 0,
  chance: 0.9,
  arm: "typesafe",
  failCall: false,
  rerun: false,
  transcript: [],
  kept: [],
  said: [],
  failRecord: false,
}));

vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  const dev = file.markets.dev;
  if (!dev) throw new Error("no dev market");
  const plane = {
    ...file,
    markets: {
      ...file.markets,
      dev: { ...dev, features: { ...dev.features, replyNamesCheck: true } },
    },
  };
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        llm: {
          decide: async (request: DecideRequest) => {
            // Since WGM1 every plain reply is asked the claims question too: answered no and kept
            // apart, so `asked` counts the names check alone.
            if (request.promptCacheKey === "claims-check-v1") {
              seen.claimsAsked += 1;
              return {
                answers: [
                  {
                    id: "claims_action_not_done",
                    value: false,
                    probability: 0.02,
                  },
                ],
                usage: {
                  inputTokens: 0,
                  cachedInputTokens: 0,
                  outputTokens: 0,
                },
              };
            }
            seen.asked.push(request);
            if (seen.failCall) throw new Error("late");
            return {
              answers: request.questions.map(({ id }) => ({
                id,
                value: seen.chance >= 0.5,
                probability: seen.chance,
              })),
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
              answeredBy: seen.arm,
            };
          },
        },
      }),
    },
  };
});
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  bodiesOfTurn: async () => ["the whole week has been rubbish"],
  readConversationTurn: async () => ({
    tags: seen.rerun ? { reply_rerun: "1" } : {},
  }),
  conversationOwner: async () => "user-1",
  recentTranscript: async () => seen.transcript.map((body) => ({ body })),
  recordsOfConversation: async () => ["+15550100123", "Robin"],
}));
vi.mock("@db/services/memory-documents", () => ({
  memoryOfWorkspace: async () => seen.kept,
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  wordsOnRecordOfTurn: async () => {
    if (seen.failRecord) throw new Error("unreadable");
    return { said: seen.said, inRead: () => false };
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  recordTag: (_key: string, tag: string, value: string) => {
    seen.tags.push([tag, value]);
  },
  traceMetric: () => undefined,
}));

const { holdsThisReply, heldTag } =
  await import("@agent/lib/orchestration/chat-check");

const turn = (
  route: "chat" | "tools" = "chat",
  market = "dev"
): TurnAttributes =>
  // SAFETY: The hold path reads these fields alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the hold path reads.
  ({
    turnKey: "turn-names",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market,
    channel: "telegram",
    subjectHash: "abcdefabcdefabcd",
    route,
  }) as never;

const madeUp =
  "I'm so sorry. Losing Biscuit on top of a week like that is a lot.";

beforeEach(() => {
  seen.asked.length = 0;
  seen.tags.length = 0;
  seen.claimsAsked = 0;
  seen.chance = 0.9;
  seen.arm = "typesafe";
  seen.failCall = false;
  seen.rerun = false;
  seen.transcript = [
    "we had to say goodbye to our rabbit this morning",
    "I'm so sorry. How old was he?",
  ];
  seen.kept = [];
  seen.said = ["we had to say goodbye to our rabbit this morning"];
  seen.failRecord = false;
});

describe("a name for something of theirs that nobody gave", () => {
  it("is held on the decision layer's yes, and marked for its rerun", async () => {
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(true);
    expect(seen.asked).toHaveLength(1);
    expect(seen.asked[0]?.promptCacheKey).toBe("names-check-v1");
    expect(seen.asked[0]?.questions[0]?.prompt.text).toContain('"Biscuit"');
    expect(seen.tags).toEqual([[heldTag, "names_unsaid"]]);
  });

  it("fails closed: a late or failed reading holds", async () => {
    seen.failCall = true;
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(true);
    expect(seen.tags).toEqual([[heldTag, "names_unsaid"]]);
  });

  it("fails closed on a record it cannot read: nothing is shown, so the word is asked about", async () => {
    seen.failRecord = true;
    seen.transcript = ["Biscuit was our rabbit"];
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(true);
    expect(seen.asked).toHaveLength(1);
  });

  it("is not held twice: the rerun's reply goes", async () => {
    seen.rerun = true;
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(false);
    expect(seen.asked).toEqual([]);
  });
});

describe("a name the turn shows, or a public one", () => {
  it.each([
    ["said earlier in the chat", () => seen.transcript.push("biscuit was 9")],
    ["kept about them", () => seen.kept.push("0: Our rabbit is Biscuit.")],
    ["in their own words in context", () => seen.said.push("Biscuit")],
  ])("goes with no call when it was %s", async (_label, add) => {
    add();
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(false);
    expect(seen.asked).toEqual([]);
    expect(seen.tags).toEqual([]);
  });

  it("goes, with their own name from their records, and the clock's words", async () => {
    expect(
      await holdsThisReply(
        turn(),
        "Hang in there, Robin. Friday is close and December is closer.",
        []
      )
    ).toBe(false);
    expect(seen.asked).toEqual([]);
  });

  it("goes when the decision layer reads it as public", async () => {
    seen.chance = 0.05;
    expect(
      await holdsThisReply(turn(), "Easiest is the morning train to Porto.", [])
    ).toBe(false);
    expect(seen.asked).toHaveLength(1);
    expect(seen.tags).toEqual([]);
  });
});

describe("the failover's reading, at a line of its own (ARM3)", () => {
  // Live, twice, OpenAI Decisions read every public name at 0.00 and every made-up name of theirs
  // at 0.09 or more: 'Paris from finance' 0.09 and 'Rahul' in a LinkedIn bio 0.32, which the
  // seed's 0.5 let go. Failed before: both went at the seed's line, and 'Paris' at 0.15 too.
  it.each([
    ["holds the made-up name it read at 0.32", 0.32, true],
    ["holds the colleague named like a city it read at 0.09", 0.09, true],
    ["holds one at its own line", 0.05, true],
    ["lets go one under its own line", 0.04, false],
    ["lets go the public name it read at 0.00", 0, false],
  ])("%s", async (_label, chance, held) => {
    seen.arm = "openai";
    seen.chance = chance;
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(held);
    expect(seen.asked).toHaveLength(1);
  });

  it("weighs the first arm at the seed's 0.5, as before", async () => {
    seen.chance = 0.32;
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(false);
    seen.chance = 0.5;
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(true);
  });

  it("holds on an answer that names no arm, as on no answer", async () => {
    seen.arm = undefined;
    seen.chance = 0;
    expect(await holdsThisReply(turn(), madeUp, [])).toBe(true);
    expect(seen.tags).toEqual([[heldTag, "names_unsaid"]]);
  });
});

describe("where the names check never runs", () => {
  it.each([
    [
      "a turn where a tool ran, which may have given it",
      turn(),
      ["web_search"],
    ],
    ["a turn off the chat route", turn("tools"), []],
    ["a market with the switch off", turn("chat", "us"), []],
  ] as const)("%s", async (_label, at, actions) => {
    await holdsThisReply(at, madeUp, actions);
    expect(
      seen.asked.filter(
        ({ promptCacheKey }) => promptCacheKey === "names-check-v1"
      )
    ).toEqual([]);
  });
});
