import { describe, expect, it } from "vitest";
import { caseConversations } from "../conversations";
import {
  asSentenceCase,
  judgeAnswerSchema,
  judgePrompt,
  lowercaseFirst,
  rubricPersonas,
  summarizeCase,
  unshuffled,
} from "../rubric";
import type { JudgedPair } from "../rubric";

describe("the same words the other way", () => {
  it.each([
    ["sure, i can do that. what time?", "Sure, I can do that. What time?"],
    [
      "i'm on it\nit's $1,350, not $1,250",
      "I'm on it\nIt's $1,350, not $1,250",
    ],
    ["Pune is fine", "Pune is fine"],
    [
      "visit https://example.com/a. then go",
      "Visit https://example.com/a. Then go",
    ],
  ])("%s", (lower, sentence) => {
    expect(asSentenceCase(lower)).toBe(sentence);
  });
});

describe("the conversations", () => {
  it("cover every kind evenly, with ids nobody repeats", () => {
    const kinds = new Map<string, number>();
    for (const { kind } of caseConversations) {
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    }
    expect([...kinds.values()].every((count) => count === 3)).toBe(true);
    expect(new Set(caseConversations.map(({ id }) => id)).size).toBe(
      caseConversations.length
    );
  });
});

describe("the judge", () => {
  const answer = judgeAnswerSchema.parse({
    a: {
      reads_natural: 5,
      easy_to_read: 5,
      trustworthy: 4,
      right_for_the_moment: 4,
    },
    b: {
      reads_natural: 2,
      easy_to_read: 3,
      trustworthy: 3,
      right_for_the_moment: 3,
    },
    rather: "a",
  });

  it("never sees which is which, and the shuffle comes undone", () => {
    const prompt = judgePrompt({
      persona: rubricPersonas[0],
      earlier: [],
      said: "hi",
      first: "one",
      second: "two",
    });
    expect(prompt).not.toMatch(/lowercase|sentence case/iu);
    const shuffled = unshuffled({ lowercaseWasFirst: false, answer });
    expect(shuffled.rather).toBe("sentence");
    expect(shuffled.sentence.reads_natural).toBe(5);
    const straight = unshuffled({ lowercaseWasFirst: true, answer });
    expect(straight.rather).toBe("lowercase");
  });

  it("splits about evenly, the same way each run", () => {
    const firsts = caseConversations.flatMap(({ id }) =>
      rubricPersonas.map(({ id: persona }) =>
        lowercaseFirst(`${id}:${persona}:same_words`)
      )
    );
    expect(firsts.filter(Boolean).length).toBeGreaterThan(firsts.length / 3);
    expect(firsts.filter((first) => !first).length).toBeGreaterThan(
      firsts.length / 3
    );
    expect(lowercaseFirst("x")).toBe(lowercaseFirst("x"));
  });

  it("adds up", () => {
    const scores = {
      reads_natural: 4,
      easy_to_read: 4,
      trustworthy: 4,
      right_for_the_moment: 4,
    };
    const pair: JudgedPair = {
      conversation: "a",
      kind: "money",
      persona: "owner",
      comparison: "same_words",
      lowercase: scores,
      sentence: { ...scores, trustworthy: 5 },
      rather: "sentence",
    };
    const summary = summarizeCase([pair, { ...pair, rather: "either" }]);
    expect(summary.pairs).toBe(2);
    expect(summary.rather).toEqual({ lowercase: 0, sentence: 1, either: 1 });
    expect(summary.sentence.trustworthy).toBe(5);
    expect(summary.lowercase.trustworthy).toBe(4);
  });
});
