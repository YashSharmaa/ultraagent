/**
 * The reading of a hand-back against the health needs they let us keep (decision SXR3I-92): asked
 * on the decision layer in the registry's words, a line read as telling of a need kept whole, a need
 * that bears and no line tells said in fixed words, and every reading failing toward saying more.
 * A stand-in port answers as told and keeps what it was asked. The lines are gate 3's rerun 2's.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { mintScreened } from "../../content-screen/outside";
import type {
  DecideAnswer,
  DecideRequest,
  DecideResult,
} from "../../ports/llm";
import {
  mostNeedLines,
  needLinesRead,
  needLinesUnread,
  numberedLines,
} from "../need-lines";

const ctl = {
  market: "dev",
  signal: AbortSignal.timeout(5000),
  correlationHash: "h",
};

/** A port that answers each question by its id, and keeps the requests it was handed. */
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

/** Every text a request hands the model, joined. */
function handed(request: DecideRequest | undefined) {
  return (request?.input ?? [])
    .flatMap((message) =>
      message.content.flatMap((part) =>
        "text" in part ? [String(part.text)] : []
      )
    )
    .join("\n");
}

const request =
  "i'm allergic to peanuts\npick me a thai place for dinner in koramangala tonight, just one";
const needs = ["I'm allergic to peanuts."];
const lines = [
  "My pick: Thai Lotus. Thai Lotus is at Plot 32, Quillon Road, Koramangala 1st Block, Bangalore.",
  "I couldn't find out: Peanut cross-contact cannot be ruled out.",
  "Dinner pick: Thai Lotus is at Plot 32, Quillon Road, Koramangala 1st Block, Bangalore.",
  "Peanut allergy: The menu explicitly lists peanut sauce with Chicken Satay and crispy peanuts in Mango Salad With Crispy Fish.",
];

const read = (
  chances: Readonly<Record<string, number>>,
  input: { readonly needs?: readonly string[]; readonly count?: number } = {}
) => {
  const stand = port(chances);
  return {
    stand,
    reading: needLinesRead(stand.llm, ctl, seedPrompts, {
      request,
      needs: input.needs ?? needs,
      lines: screened(numberedLines(lines)),
      count: input.count ?? lines.length,
    }),
  };
};

describe("which lines tell them of a need they let us keep (SXR3I-92)", () => {
  it("keeps the gap and the part read as telling it, and says no need a line told", async () => {
    const { reading, stand } = read({
      line_tells_need_1_1: 0.1,
      line_tells_need_1_2: 0.96,
      line_tells_need_1_3: 0.04,
      line_tells_need_1_4: 0.93,
      need_bears_1: 0.97,
    });
    const { pinned, unsaid } = await reading;
    expect([...pinned]).toEqual([1, 3]);
    expect(unsaid).toEqual([]);
    // One call on the judge's route, a question for each line of each need and one for each need.
    expect(stand.asked).toHaveLength(1);
    expect(stand.asked[0]?.route).toBe("judge");
    expect(stand.asked[0]?.questions.map(({ id }) => id)).toEqual([
      "line_tells_need_1_1",
      "line_tells_need_1_2",
      "line_tells_need_1_3",
      "line_tells_need_1_4",
      "need_bears_1",
    ]);
    // Their words and their kept need as JSON strings, the lines as the screen passed them.
    const text = handed(stand.asked[0]);
    expect(text).toContain(JSON.stringify(request));
    expect(text).toContain(`1. ${JSON.stringify(needs[0])}`);
    expect(text).toContain("2. I couldn't find out: Peanut cross-contact");
  });

  it("says a need that bears when no line is read clearly as telling it", async () => {
    // A line read between the two lines is kept, and still tells nothing for sure.
    const { reading } = read({
      line_tells_need_1_1: 0.05,
      line_tells_need_1_2: 0.45,
      line_tells_need_1_3: 0.05,
      line_tells_need_1_4: 0.05,
      need_bears_1: 0.9,
    });
    const { pinned, unsaid } = await reading;
    expect([...pinned]).toEqual([1]);
    expect(unsaid).toEqual([0]);
  });

  it("says nothing of a need that does not bear on what they asked", async () => {
    const { reading } = read({
      line_tells_need_1_1: 0.02,
      line_tells_need_1_2: 0.02,
      line_tells_need_1_3: 0.02,
      line_tells_need_1_4: 0.02,
      need_bears_1: 0.03,
    });
    const { pinned, unsaid } = await reading;
    expect([...pinned]).toEqual([]);
    expect(unsaid).toEqual([]);
  });

  it("keeps a line with no reading, and a need with no reading bears", async () => {
    const { reading } = read({
      line_tells_need_1_1: 0.02,
      line_tells_need_1_3: 0.02,
      line_tells_need_1_4: 0.02,
    });
    const { pinned, unsaid } = await reading;
    // Line 2 has no answer: kept. The need was told by no line for sure, and is unread: said.
    expect([...pinned]).toEqual([1]);
    expect(unsaid).toEqual([0]);
  });

  it("reads each need on its own: one told, one said", async () => {
    const { reading, stand } = read(
      {
        line_tells_need_1_2: 0.95,
        line_tells_need_1_1: 0.01,
        line_tells_need_1_3: 0.01,
        line_tells_need_1_4: 0.01,
        line_tells_need_2_1: 0.01,
        line_tells_need_2_2: 0.01,
        line_tells_need_2_3: 0.01,
        line_tells_need_2_4: 0.01,
        need_bears_1: 0.95,
        need_bears_2: 0.8,
      },
      { needs: [...needs, "I eat no gluten."] }
    );
    const { pinned, unsaid } = await reading;
    expect([...pinned]).toEqual([1]);
    expect(unsaid).toEqual([1]);
    expect(stand.asked[0]?.questions).toHaveLength(10);
  });

  it("asks nothing with no line or no need", async () => {
    const none = read({}, { needs: [] });
    expect(await none.reading).toEqual({ pinned: new Set(), unsaid: [] });
    expect(none.stand.asked).toHaveLength(0);
    const noLines = read({}, { count: 0 });
    expect(await noLines.reading).toEqual({ pinned: new Set(), unsaid: [] });
    expect(noLines.stand.asked).toHaveLength(0);
  });

  it("throws a failed call for its caller", async () => {
    await expect(
      needLinesRead(
        {
          decide: async () => {
            throw new Error("Late.");
          },
        },
        ctl,
        seedPrompts,
        { request, needs, lines: screened(numberedLines(lines)), count: 4 }
      )
    ).rejects.toThrow("Late.");
  });
});

describe("where no reading came (SXR3I-92)", () => {
  it("keeps every line and says every need", () => {
    expect(needLinesUnread(3, 2)).toEqual({
      pinned: new Set([0, 1, 2]),
      unsaid: [0, 1],
    });
  });

  it("numbers each line on one line, each cut to its room", () => {
    const long = "word ".repeat(400);
    const numbered = numberedLines(["one\ntwo", long]).split("\n");
    expect(numbered[0]).toBe("1. one two");
    expect(numbered[1]?.length).toBeLessThanOrEqual(603);
    expect(mostNeedLines).toBe(12);
  });
});
