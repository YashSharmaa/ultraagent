/**
 * OWN87: what a figure is, read on the decision layer and never by a pattern: a rival's price, last
 * year's number and a per-seat price taken as a total all read as the same "A$12.50" to our code.
 * Only a clear yes stands; a no, a doubt, a refusal or no answer is no yes. A stand-in port answers
 * as told, in one call for the inputs and the workings. Made-up pages.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { mintScreened } from "../../content-screen/outside";
import type {
  DecideAnswer,
  DecideRequest,
  DecideResult,
} from "../../ports/llm";
import { figuresConfirmed } from "../meaning";

const ctl = {
  market: "dev",
  signal: AbortSignal.timeout(5000),
  correlationHash: "h",
};

/** The table's row for this question, as `armsCounted` in `config/settings.ts` holds it (ARM2). */
const armsCounted = {
  "question/work-out.working-holds": { arms: ["typesafe"] },
};

function port(
  answers: Readonly<Record<string, DecideAnswer["probability"] | "refused">>,
  { answeredBy }: { readonly answeredBy: string | undefined } = {
    answeredBy: "typesafe",
  }
) {
  const asked: DecideRequest[] = [];
  return {
    asked,
    llm: {
      decide: async (request: DecideRequest): Promise<DecideResult> => {
        asked.push(request);
        return {
          answers: request.questions.flatMap(({ id }): DecideAnswer[] => {
            const answer = answers[id];
            if (answer === undefined) return [];
            return answer === "refused"
              ? [{ id, value: false, refused: true }]
              : [{ id, value: answer >= 0.5, probability: answer }];
          }),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          answeredBy,
        };
      },
    },
  };
}

const screened = (text: string) =>
  mintScreened({
    value: text,
    verdict: "clean",
    source: "tool_result",
    note: undefined,
  });

const inputs = [
  {
    figure: "A$12.50",
    is: screened("Tallyhub's price per user per month"),
    per: "month",
    passage: screened("Tallyhub costs A$12.50 per user per month."),
    request: false,
  },
  {
    figure: "A$12.50",
    is: screened("Tallyhub's price per user per month"),
    per: "month",
    passage: screened("Our rival Ledgerly charges A$12.50 per user per month."),
    request: false,
  },
  {
    figure: "25",
    is: screened("how many users they have"),
    passage: screened("What would it cost us a year for our 25 users?"),
    request: true,
  },
];

describe("what each figure is, on the decision layer (OWN87)", () => {
  it("asks every input and working in one call, in the registry's words, with each one's words framed", async () => {
    const { llm, asked } = port({
      input_stated_1: 0.95,
      input_stated_2: 0.1,
      input_stated_3: 0.9,
    });
    const read = await figuresConfirmed(llm, ctl, seedPrompts, {
      inputs,
      armsCounted,
      workings: [
        {
          claim: screened("Tallyhub's cost a year for all their users"),
          target: "A$3,750",
          working:
            "A$12.50 × 25 = A$312.50; A$312.50 a month × 12 months a year = A$3,750",
          figures: [],
        },
      ],
    });
    expect([...read.inputs]).toEqual([0, 2]);
    expect([...read.workings]).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.questions.map(({ id }) => id)).toEqual([
      "input_stated_1",
      "input_stated_2",
      "input_stated_3",
      "working_holds_1",
    ]);
    const words = JSON.stringify(asked[0]?.input);
    expect(words).toContain("<passage>Our rival Ledgerly charges A$12.50");
    expect(words).toContain("<request>What would it cost us");
    expect(words).toContain("<claim_figure>A$3,750</claim_figure>");
  });

  it("takes only a clear yes: a doubt, a refusal or no answer refuses", async () => {
    const { llm } = port({
      input_stated_1: 0.79,
      input_stated_2: "refused",
      working_holds_1: 0.8,
    });
    const read = await figuresConfirmed(llm, ctl, seedPrompts, {
      inputs,
      armsCounted,
      workings: [
        {
          claim: screened("the cost"),
          target: "A$3,750",
          working: "A$12.50 × 25 × 12",
          figures: [],
        },
      ],
    });
    expect([...read.inputs]).toEqual([]);
    expect([...read.workings]).toEqual([0]);
  });

  it.each([
    ["the failover", "openai"],
    ["an arm the port cannot name", undefined],
  ])(
    "reads %s's answer on a working as no reading, and still weighs the inputs (ARM2)",
    async (_, answeredBy) => {
      // Failed before: the failover's yes kept a working whose figure is not the claim's. Live it
      // read "A$45 a month" from a first-month discount at 0.98 and "₹10 hazaar" of a ₹10 deposit
      // at 0.90, over the seed's 0.8, where its true workings read 0.99 to 1.00.
      const { llm } = port(
        { input_stated_1: 0.95, working_holds_1: 0.98 },
        { answeredBy }
      );
      const read = await figuresConfirmed(llm, ctl, seedPrompts, {
        inputs: inputs.slice(0, 1),
        armsCounted,
        workings: [
          {
            claim: screened("the cost"),
            target: "A$45 a month",
            working: "A$60 a month × 0.75 = A$45 a month",
            figures: [],
          },
        ],
      });
      expect([...read.workings]).toEqual([]);
      expect(read.workingsCounted).toBe(false);
      // A question the table does not name counts from every arm, as before.
      expect([...read.inputs]).toEqual([0]);
    }
  );

  it("asks nothing where there is nothing to ask", async () => {
    const { llm, asked } = port({});
    expect(
      await figuresConfirmed(llm, ctl, seedPrompts, {
        inputs: [],
        workings: [],
        armsCounted,
      })
    ).toEqual({
      inputs: new Set(),
      workings: new Set(),
      claims: new Set(),
      workingsCounted: true,
    });
    expect(asked).toEqual([]);
  });
});
