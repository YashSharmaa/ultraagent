/**
 * OWN51 and OWN46: two readings on the decision layer, in the registry's words. A worker's gap is
 * taken out of what they read only on a clear no that it is about their ask, so a failed reading
 * never hides what could not be confirmed of a need of theirs; and a suggestion the hold cut goes
 * as cut only on a clear yes that it reads whole. A stand-in port answers as told. Made-up asks.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { mintScreened } from "../../content-screen/outside";
import type {
  DecideAnswer,
  DecideRequest,
  DecideResult,
} from "../../ports/llm";
import { gapsNotOfTheirAsk, suggestionsReadingWhole } from "../lead-asks";

const ctl = {
  market: "dev",
  signal: AbortSignal.timeout(5000),
  correlationHash: "h",
};

function port(chances: Readonly<Record<string, number>>) {
  const asked: DecideRequest[] = [];
  return {
    asked,
    llm: {
      decide: async (request: DecideRequest): Promise<DecideResult> => {
        asked.push(request);
        return {
          answers: request.questions.flatMap(({ id }): DecideAnswer[] => {
            const chance = chances[id];
            return chance === undefined
              ? []
              : [{ id, value: chance >= 0.5, probability: chance }];
          }),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        };
      },
    },
  };
}

function screened(text: string) {
  return mintScreened({
    value: text,
    verdict: "clean",
    source: "tool_result",
    note: undefined,
  });
}

function handed(request: DecideRequest | undefined) {
  return (request?.input ?? [])
    .flatMap((message) =>
      message.content.flatMap((part) =>
        "text" in part ? [String(part.text)] : []
      )
    )
    .join("\n");
}

describe("which gaps name nothing they asked for (OWN51)", () => {
  const request =
    "We run Loomhand, a booking bot for pottery studios. Is the peanut-free cafe near the Leeds studio open on Sunday, and where do we find our first beta studios?";
  const gaps = [
    { at: 0, words: screened("Sunday opening hours of the cafe.") },
    {
      at: 1,
      words: screened(
        "Live waitlist fields, churn, demand, willingness to pay, and forum posting rules."
      ),
    },
    { at: 2, words: screened("Whether the cafe's kitchen is peanut-free.") },
  ];

  it("takes out only a gap read clearly as not of their ask", async () => {
    const { llm, asked } = port({
      gap_of_their_ask_1: 0.9,
      gap_of_their_ask_2: 0.04,
      gap_of_their_ask_3: 0.5,
    });
    const out = await gapsNotOfTheirAsk(llm, ctl, seedPrompts, {
      request,
      gaps,
    });
    expect([...out]).toEqual([1]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.questions.map(({ id }) => id)).toEqual([
      "gap_of_their_ask_1",
      "gap_of_their_ask_2",
      "gap_of_their_ask_3",
    ]);
    const words = handed(asked[0]);
    expect(words).toContain("<person_asked>");
    expect(words).toContain("2. Live waitlist fields");
  });

  it("keeps every gap where nothing was read, and asks nothing of none", async () => {
    const none = port({});
    expect([
      ...(await gapsNotOfTheirAsk(none.llm, ctl, seedPrompts, {
        request,
        gaps,
      })),
    ]).toEqual([]);
    const empty = port({});
    expect([
      ...(await gapsNotOfTheirAsk(empty.llm, ctl, seedPrompts, {
        request,
        gaps: [],
      })),
    ]).toEqual([]);
    expect(empty.asked).toHaveLength(0);
  });

  it("throws for its caller where the call fails, which keeps every gap", async () => {
    const llm = {
      decide: async (): Promise<DecideResult> => {
        throw new Error("down");
      },
    };
    await expect(
      gapsNotOfTheirAsk(llm, ctl, seedPrompts, { request, gaps })
    ).rejects.toThrow("down");
  });
});

describe("which cut suggestions still read whole (OWN46)", () => {
  const answers = [
    {
      at: 1,
      asked: screened("What should I ask?"),
      answer: screened("Ask whether the $18 a seat holds for all 40 seats"),
    },
    {
      at: 3,
      asked: screened("Today's first move"),
      answer: screened("Taking today as Monday"),
    },
  ];

  it("reads as whole only a clear yes, by the part's own place", async () => {
    const { llm, asked } = port({
      answer_reads_whole_1: 0.93,
      answer_reads_whole_2: 0.08,
    });
    expect([
      ...(await suggestionsReadingWhole(llm, ctl, seedPrompts, { answers })),
    ]).toEqual([1]);
    expect(handed(asked[0])).toContain(
      "2. <part>Today's first move</part> <answer>Taking today as Monday</answer>"
    );
  });

  it("reads none as whole where nothing was read, or a doubt was", async () => {
    expect([
      ...(await suggestionsReadingWhole(port({}).llm, ctl, seedPrompts, {
        answers,
      })),
    ]).toEqual([]);
    expect([
      ...(await suggestionsReadingWhole(
        port({ answer_reads_whole_1: 0.6, answer_reads_whole_2: 0.6 }).llm,
        ctl,
        seedPrompts,
        { answers }
      )),
    ]).toEqual([]);
  });
});
