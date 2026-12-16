/**
 * A tag a worker puts on its own claim never reaches the person (decision DDD4): the founder's deep
 * dive of 2026-12-02 said "Decision input (inference): ..." and "Reasons (inference): ..." word for
 * word. The shape only finds what to ask; the decision layer's clear yes takes a tag off, and a part
 * of the claim such as a plan and its period stays. The answers here are the stand-in's.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { mintScreened } from "../../content-screen/outside";
import { tagCandidates, withTagsOff } from "../../orchestration/claim-labels";
import type { DecideRequest } from "../../ports/llm";
import { claimsTagged } from "../lead-asks";

function screened(text: string) {
  return mintScreened({
    value: text,
    verdict: "clean",
    source: "tool_result",
    note: undefined,
  });
}

const claims = [
  {
    text: "Decision input (inference): Product Hunt is a good first public launch if visitors can try it at once.",
    evidence: ["e1"],
  },
  { text: "Pro plan (annual): $10 a month, billed yearly.", evidence: ["e2"] },
  {
    text: "Show HN is for things people can try now; waitlists are out.",
    evidence: ["e3"],
  },
  {
    text: "Reasons (inference): reach on Product Hunt is not assured, since editors pick what is featured.",
    evidence: ["e1"],
  },
];

describe("a tag a worker put on its own claim (DDD4)", () => {
  it("asks only about claims that open with words and a bracket before a colon", () => {
    expect(tagCandidates(claims).map(({ at }) => at)).toEqual([0, 1, 3]);
  });

  it("asks of each candidate whether it is a tag and whether the tag says it is the writer's own judgement", async () => {
    const asked: DecideRequest[] = [];
    const tagged = await claimsTagged(
      {
        decide: (request) => {
          asked.push(request);
          return Promise.resolve({
            answers: [
              { id: "is_label_0", value: true, probability: 0.94 },
              { id: "is_own_read_0", value: true, probability: 0.9 },
              { id: "is_label_1", value: false, probability: 0.06 },
              { id: "is_label_2", value: true, probability: 0.6 },
            ],
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          });
        },
      },
      { market: "dev", signal: new AbortController().signal },
      seedPrompts,
      {
        claims: tagCandidates(claims).map(({ at, text }) => ({
          at,
          words: screened(text),
        })),
      }
    );
    expect(asked[0]?.questions.map(({ id }) => id)).toEqual([
      "is_label_0",
      "is_own_read_0",
      "is_label_1",
      "is_own_read_1",
      "is_label_2",
      "is_own_read_2",
    ]);
    // The unsure third is kept as written: positive proof, or the words stand.
    expect([...tagged]).toEqual([[0, "own_read"]]);
  });

  it("never leaves a tag that says the claim is the writer's own judgement as a bare fact", async () => {
    // The tag is clearly a tag, and the reading of what kind is missing, unsure or a clear yes: in
    // each the claim is said as ours. Only a clear no takes the tag off and leaves the claim alone.
    const kinds = await Promise.all(
      [undefined, 0.5, 0.9, 0.05].map(async (own) =>
        claimsTagged(
          {
            decide: () =>
              Promise.resolve({
                answers: [
                  { id: "is_label_0", value: true, probability: 0.95 },
                  ...(own === undefined
                    ? []
                    : [
                        {
                          id: "is_own_read_0",
                          value: own >= 0.5,
                          probability: own,
                        },
                      ]),
                ],
                usage: {
                  inputTokens: 0,
                  cachedInputTokens: 0,
                  outputTokens: 0,
                },
              }),
          },
          { market: "dev", signal: new AbortController().signal },
          seedPrompts,
          { claims: [{ at: 0, words: screened(claims[0]?.text ?? "") }] }
        )
      )
    );
    expect(kinds.map((tags) => tags.get(0))).toEqual([
      "own_read",
      "own_read",
      "own_read",
      "off",
    ]);
  });

  it("says an own read as ours and takes a plain tag off, keeping every claim's evidence", () => {
    const told = withTagsOff(
      claims,
      new Map([
        [0, "own_read"],
        [3, "off"],
      ] as const),
      "My read: {{claim}}"
    );
    expect(told.map(({ text }) => text)).toEqual([
      "My read: Product Hunt is a good first public launch if visitors can try it at once.",
      "Pro plan (annual): $10 a month, billed yearly.",
      "Show HN is for things people can try now; waitlists are out.",
      "Reach on Product Hunt is not assured, since editors pick what is featured.",
    ]);
    expect(told[0]?.evidence).toEqual(["e1"]);
  });
});
