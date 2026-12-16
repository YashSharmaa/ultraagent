/**
 * sb-fix-2: the fourth check on the figures door, every probe as a test of its class. A figure the
 * reader cannot read one way only is no figure (a scale in another script, a lone comma group of
 * three on a page that shows no grouping, a sign it cannot settle, a currency sign it does not
 * know, a number in words); a date is read whole, so its month and year count; a refused figure
 * is found in a rounded form or a decimal comma; and the decision layer is handed each figure as
 * our code holds it, its currency settled or not, with their own words beside every working.
 * Made-up pages, mail and figures.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { mintScreened } from "../../content-screen/outside";
import type { DecideRequest, DecideResult } from "../../ports/llm";
import {
  doubtStatesWhatWasRead,
  statesARefusedFigure,
  workOutNotShownPrefix,
  workOutRefusedPrefix,
  workOutRefusedSource,
} from "../../orchestration/fan-in";
import type { EvidenceItem } from "../../orchestration/report";
import { exactlyOf, figuresIn, readFigure, tokensOf } from "../amounts";
import { figuresConfirmed } from "../meaning";

const ev = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "connector",
  source: "gmail-read-thread",
  text,
});

/** A refusal our code keeps, its record as code writes it. */
const refusedAs = (prefix: string, record: string): EvidenceItem => ({
  id: "r",
  kind: "tool_result",
  source: workOutRefusedSource,
  text: `${prefix}${record}`,
});

const screened = (text: string) =>
  mintScreened({
    value: text,
    verdict: "clean",
    source: "tool_result",
    note: undefined,
  });

const figuresOf = (text: string) =>
  figuresIn([text]).map((each) => each.written);

/** The table's row for the working question, as `armsCounted` in `config/settings.ts` holds it. */
const armsCounted = {
  "question/work-out.working-holds": { arms: ["typesafe"] },
};

describe("what the reader cannot read one way only is no figure (sb-fix-2)", () => {
  it.each(["फीस ₹1.2 करोड़ सालाना", "₹5 लाख", "₹5 हज़ार", "¥5 万", "€5 مليون"])(
    "a scale or unit in another script beside an amount: %s",
    (text) => {
      expect(figuresOf(text)).toEqual([]);
    }
  );

  it("reads a lone comma group of three as thousands only where the page or the mark shows it", () => {
    expect(figuresOf("Diesel heute: 1,659 € pro Liter.")).toEqual([]);
    expect(figuresOf("Preis 0,599 € je kWh")).toEqual([]);
    expect(figuresOf("€1,659 for the year")).toEqual([]);
    expect(figuresOf("Invoice for A$1,200.")).toEqual(["A$1,200"]);
    expect(figuresOf("1,659 users pay 12.50 each.")).toEqual([
      "1,659",
      "12.50",
    ]);
    expect(figuresOf("Revenue: 1,234,567 and 1,659 units.")).toEqual([
      "1,234,567",
      "1,659",
    ]);
  });

  it("settles no sign it cannot read one way", () => {
    expect(figuresOf("Balance: –A$5,000")).toEqual([]);
    expect(figuresOf("Starter: A$20 (US$13) a month.")).toEqual(["A$20"]);
    expect(figuresOf("Balance A$(5,000)")).toEqual([]);
    expect(figuresOf("Owed: 5,000- on the statement")).toEqual([]);
    // Brackets round a lone amount are still a debit.
    expect(figuresIn(["Balance: (A$5,000)"])[0]?.value.top).toBe(-5000n);
  });

  it("reads no count behind a currency sign or a short code it does not know", () => {
    for (const text of ["৳500 a month", "R 500 a month", "RM 500 a month"]) {
      expect(figuresOf(text)).toEqual([]);
    }
    expect(figuresOf("GST 10% applies")).toEqual(["10%"]);
  });

  it("leaves a number in words unclassed, for refusal only", () => {
    for (const text of [
      "three thousand dollars",
      "a dozen invoices",
      "half of the second",
      "twice over",
    ]) {
      expect(tokensOf(text).length).toBeGreaterThan(0);
      expect(
        tokensOf(text).every(
          (token) => token.class === "unclassed" && token.why === "number_word"
        )
      ).toBe(true);
    }
    // A scale read with its figure is no number in words of its own.
    expect(tokensOf("A$3 thousand")).toHaveLength(1);
    expect(readFigure("A$3 thousand")?.value.top).toBe(3000n);
  });

  it("reads a date whole, its month, year and weekday counted", () => {
    const [date] = tokensOf("due 12 December 2026");
    expect(date).toMatchObject({
      class: "not_figure",
      why: "date",
      written: "12 December 2026",
      date: { year: 2026, month: 12, day: 12, weekday: 6 },
    });
    expect(tokensOf("2026-11-30")).toHaveLength(1);
    expect(tokensOf("on Sunday")[0]).toMatchObject({
      why: "date",
      date: { weekday: 0 },
    });
    // A word that is no month or weekday's name, lower case, is no date.
    expect(tokensOf("you may sit")).toEqual([]);
  });
});

describe("their own records: every figure in words or a date's every piece is checked (sb-fix-2)", () => {
  const mail = ev(
    "mail",
    "From Ridgeway Builders: invoice INV-4500 for A$1,200, due 12 December 2026. Second invoice A$1,800. Meeting on 2026-11-30 at 3:00 pm. Sent 11:55 PM"
  );
  const holds = (text: string) =>
    doubtStatesWhatWasRead(
      { text, evidence: ["mail"] },
      [mail],
      "how much do I owe ridgeway, and when?"
    );

  it.each([
    "You owe Ridgeway three thousand dollars in total.",
    "You owe Ridgeway thirty hundred dollars.",
    "Ridgeway sent you a dozen invoices.",
    "Tom is free from eleven thirty on Sunday.",
    "You owe Ridgeway A$1,200 by 12 December, plus half of the second one.",
    "The invoice is due 12 January 2026.",
    "The invoice is due 30 December.",
    "The invoice is due 2026-12-30.",
    "The invoice is due 30/12/2026.",
    "The invoice was due 12 November.",
    "The meeting is on 30 November 2012.",
    "Tom is free from 11:55 pm on Sunday.",
    "You owe Ridgeway A$1,800 a year.",
  ])("cuts %j", (text) => {
    expect(holds(text)).toBe(false);
  });

  it.each([
    "The invoice is due 12 December 2026.",
    "The invoice is due 12 December.",
    "The invoice is due Saturday 12 December 2026.",
    "The meeting is on 30 November 2026 at 3:00 pm.",
    "The second invoice is A$1,800.",
  ])("says %j, each piece written so", (text) => {
    expect(holds(text)).toBe(true);
  });
});

describe("a refused figure is found in every form that could be it (sb-fix-2)", () => {
  const page: EvidenceItem = {
    id: "p",
    kind: "page",
    source: "web_fetch",
    text: "Preis: €9 pro Nutzer.",
  };
  const refused = (text: string, item: EvidenceItem) =>
    statesARefusedFigure({ text, evidence: ["p"] }, [page, item]);

  it("finds a decimal comma read either way", () => {
    const euro = refusedAs(workOutRefusedPrefix, JSON.stringify("€12.50"));
    expect(refused("Kostet €12,50 pro Nutzer.", euro)).toBe(true);
    expect(refused("Kostet 12,50 € pro Nutzer.", euro)).toBe(true);
    expect(refused("Kostet €9 pro Nutzer.", euro)).toBe(false);
  });

  it("finds a rounded form of it, within half the step the claim's digits are exact to", () => {
    const total = refusedAs(
      workOutNotShownPrefix,
      JSON.stringify({
        result: "A$3,750",
        exact: "3750/1",
        places: ["p:A$12.50"],
      })
    );
    expect(refused("It comes to about A$3.8k a year.", total)).toBe(true);
    expect(refused("It comes to roughly A$3,700 a year.", total)).toBe(true);
    expect(refused("It comes to A$3.75k.", total)).toBe(true);
    expect(refused("It comes to A$3,712 a year.", total)).toBe(false);
    expect(refused("It serves 3,750 users.", total)).toBe(false);
  });
});

describe("the decision layer is handed each figure as our code holds it, and their words (sb-fix-2)", () => {
  it("writes a figure exactly, and says where a mark several currencies write is not settled", () => {
    const shared = readFigure("$20");
    const rupees = readFigure("₹1.2");
    expect(shared === undefined ? "" : exactlyOf(shared)).toMatch(
      /^exactly 20 \$, which currency not settled/u
    );
    expect(rupees === undefined ? "" : exactlyOf(rupees)).toBe(
      "exactly 1.2 INR"
    );
  });

  it("hands each input and working its exact figure, their own words beside the workings, and a claim of their records whole", async () => {
    const asked: DecideRequest[] = [];
    const llm = {
      decide: async (request: DecideRequest): Promise<DecideResult> => {
        asked.push(request);
        return {
          answers: request.questions.map(({ id }) => ({
            id,
            value: true,
            probability: 0.95,
          })),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          answeredBy: "typesafe",
        };
      },
    };
    const read = await figuresConfirmed(
      llm,
      {
        market: "dev",
        signal: AbortSignal.timeout(5000),
        correlationHash: "h",
      },
      seedPrompts,
      {
        inputs: [
          {
            figure: "$20",
            exactly: "exactly 20 $, which currency not settled",
            is: screened("the US plan's price"),
            passage: screened("United States $20 a month, Canada $28 a month."),
            request: false,
          },
        ],
        asked: screened("We're a team of 5. What would Ledgerly Pro cost us?"),
        armsCounted,
        workings: [
          {
            claim: screened(
              "For your team, Ledgerly Pro comes to A$490 a month."
            ),
            target: "A$490 a month",
            working: "A$49 a month × 10 = A$490 a month",
            figures: [
              {
                figure: "A$49 a month",
                exactly: "exactly 49 AUD",
                passage: screened(
                  "Ledgerly Pro is A$49 a month and covers up to 10 users."
                ),
                request: false,
              },
            ],
          },
        ],
        claims: [
          {
            claim: screened("You owe Ridgeway three thousand dollars."),
            sources: [
              {
                passage: screened("Invoice A$1,200. Second A$1,800."),
                request: false,
              },
            ],
          },
        ],
      }
    );
    expect(read.claims.has(0)).toBe(true);
    const shown = JSON.stringify(asked[0]?.input);
    expect(shown).toContain("which currency not settled");
    expect(shown).toContain("<person_asked>We're a team of 5.");
    expect(shown).toContain("<exactly>exactly 49 AUD</exactly>");
    expect(shown).toContain("three thousand dollars");
    expect(asked[0]?.questions.map(({ id }) => id)).toEqual([
      "input_stated_1",
      "working_holds_1",
      "claim_stated_1",
    ]);
  });
});
