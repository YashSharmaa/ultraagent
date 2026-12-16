/**
 * Research that arrives (wave 6, 6E): sized from what it cost (decision PR8), and its words after
 * its page say only the answer (PR9).
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import {
  askedToCarry,
  asksForAChoice,
  composeMessages,
  statesOnlyWhatStood,
  owesAPick,
  answerAsAsked,
  composedToRead,
} from "../fan-in";
import { workerKinds, workerRouteOf } from "../kinds";

const claims = [
  { text: "Bhive HSR charges ₹600 a day.", evidence: ["e1"] },
  { text: "Awfis HSR has 300 Mbps Wi-Fi.", evidence: ["e2"] },
];

function systemOf(messages: ReturnType<typeof composeMessages>) {
  const [first] = messages;
  return first?.role === "system" ? (first.content[0]?.text.text ?? "") : "";
}

describe("research sized from what it costs (decision PR8)", () => {
  it("thinks on the background route until the cheaper one is judged, as every kind does", () => {
    for (const kind of ["research", "shopping", "browser", "flight"]) {
      expect(workerRouteOf(kind)).toBe("deep");
    }
    // A session from before the kind travelled with it, or a kind nobody knows.
    expect(workerRouteOf(undefined)).toBe("deep");
    expect(workerRouteOf("toString")).toBe("deep");
  });

  it("has room for a comparison of four at about 26k a step, where 150k stopped at 7 steps", () => {
    const research = workerKinds.research;
    expect(research.budgetMicros).toBeGreaterThanOrEqual(12 * 26_000);
    expect(research.stepLimit).toBeGreaterThanOrEqual(12);
    expect(research.firstStepMicros).toBeGreaterThanOrEqual(26_000);
    expect(research.deadlineMs).toBeLessThanOrEqual(6 * 60_000);
  });
});

describe("the words after research's page (PR9)", () => {
  it("are only the answer: the page with every finding and source goes with them (ahead, or after for research, W24)", () => {
    const text = systemOf(
      composeMessages(seedPrompts, {
        request: "best coworking in HSR",
        claims,
        withPage: true,
      })
    );
    expect(text).toContain(
      "Every finding and its source goes to them as a page with this"
    );
    expect(text).not.toContain("just seen every finding");
    expect(text).toContain("never repeat the page or a link");
    expect(text).not.toContain("in a file with this");
  });

  it("say a file goes with them only where a file does", () => {
    const text = systemOf(
      composeMessages(seedPrompts, {
        request: "best coworking in HSR",
        claims,
        withFile: true,
      })
    );
    expect(text).toContain("in a file with this");
    expect(text).not.toContain("as a page, its card");
  });
});

describe("what the composer may write (PR9)", () => {
  const stood = ["South Bank pays 3.80% a year.", "Its fee is $4 a month."];

  it("takes a figure written another way as the same figure", () => {
    expect(statesOnlyWhatStood("South Bank pays 3.8%, fee $4.", stood)).toBe(
      true
    );
    expect(statesOnlyWhatStood("A fee of $4.00 a month.", stood)).toBe(true);
  });

  it("never lets a new figure through, nor one that changes its unit", () => {
    expect(statesOnlyWhatStood("North Bank pays 4.25%.", stood)).toBe(false);
    expect(statesOnlyWhatStood("It pays 3.8 a year, £4.", stood)).toBe(false);
    expect(statesOnlyWhatStood("It pays 38%.", stood)).toBe(false);
  });
});

describe("an answer that carries what they asked it to (XB6, acceptance test 4)", () => {
  const request =
    "Compare the 5 best business bank accounts for a small software company in India that bills US clients. Give me a table with sources and your one pick.";
  const banks = [
    {
      text: "Wise Business charges 0.43% FX on USD to INR. Source: https://wise.com/in/business/pricing",
      evidence: ["e1"],
    },
    {
      text: "Payoneer charges up to 2% to withdraw to an Indian bank. Source: https://www.payoneer.com/fees/",
      evidence: ["e2"],
    },
    {
      text: "HDFC's current account costs ₹1,500 a month below its balance. Source: https://www.hdfcbank.com/sme/current-account",
      evidence: ["e3"],
    },
  ];
  const stood = [request, ...banks.map(({ text }) => text)];
  const fallback = banks.map(({ text }) => text).join("\n");

  it("reads sources and one pick from their own words", () => {
    expect(askedToCarry(request)).toEqual({ sources: true, pick: true });
    expect(askedToCarry("what's 17% of 2,340?")).toEqual({
      sources: false,
      pick: false,
    });
    expect(askedToCarry("which one should I go for?").pick).toBe(true);
  });

  // The y2 fold-in (SXSF-1): that no pick is named is said where a choice was asked, read wider
  // than the pick an answer must carry (XB6), and nowhere else.
  it("reads a question of which one or of the best as asking for a choice, and nothing else", () => {
    for (const asked of [
      request,
      "Which phone should I buy?",
      "which of these is better for a team of ten",
      "find the cheapest way to set up a US LLC from India",
      "Should we go with Otter or Fireflies?",
    ]) {
      expect({ asked, choice: asksForAChoice(asked) }).toEqual({
        asked,
        choice: true,
      });
    }
    for (const asked of [
      "what's 17% of 2,340?",
      "What do we file so we don't pay IGST, how often, and where? Give me the official sources.",
      "Cover FX fees, wire fees and monthly cost.",
    ]) {
      expect({ asked, choice: asksForAChoice(asked) }).toEqual({
        asked,
        choice: false,
      });
    }
    // The pick an answer must carry is still asked in so many words (XB6).
    expect(askedToCarry("Which phone should I buy?").pick).toBe(false);
  });

  it("puts the findings' links under words that kept the pick and dropped every link", () => {
    const text = answerAsAsked({
      written:
        "My pick: Wise Business, for its 0.43% FX on USD to INR.\nPayoneer costs up to 2% to withdraw, and HDFC ₹1,500 a month.",
      stood,
      claims: banks,
      fallback,
      request,
      // Its rephrased figures, each read clearly as stated on the decision layer (OWN186).
      read: new Set(
        composedToRead(
          [
            "My pick: Wise Business, for its 0.43% FX on USD to INR.\nPayoneer costs up to 2% to withdraw, and HDFC ₹1,500 a month.",
          ],
          stood
        )
      ),
    });
    expect(text).toMatch(/^My pick: Wise Business/u);
    expect(text).toContain(
      "Sources: https://wise.com/in/business/pricing https://www.payoneer.com/fees/ https://www.hdfcbank.com/sme/current-account"
    );
    expect(statesOnlyWhatStood(text, stood)).toBe(true);
    expect(owesAPick(request, text)).toBe(false);
  });

  it("keeps the pick the model opened with when the rest of what it wrote did not hold", () => {
    const text = answerAsAsked({
      // A figure nobody checked, in the second line: the words as a whole do not hold.
      written:
        "My pick: Wise Business, for its low FX on USD to INR.\nIt saves about ₹40,000 a year.",
      stood,
      claims: banks,
      fallback,
      request,
    });
    expect(text.split("\n")[0]).toBe(
      "My pick: Wise Business, for its low FX on USD to INR."
    );
    expect(text).not.toContain("40,000");
    expect(text).toContain("https://wise.com/in/business/pricing");
    expect(owesAPick(request, text)).toBe(false);
  });

  it("still owes a pick when nothing it wrote names one, and takes one asked for on its own", () => {
    const bare = answerAsAsked({
      written: undefined,
      stood,
      claims: banks,
      fallback,
      request,
    });
    expect(owesAPick(request, bare)).toBe(true);
    const picked = answerAsAsked({
      written: bare,
      stood,
      claims: banks,
      fallback,
      request,
      pick: "My pick: Wise Business, for its 0.43% FX.",
      // The pick's rephrased figure, read clearly as stated (OWN186).
      read: new Set(
        composedToRead(["My pick: Wise Business, for its 0.43% FX."], stood)
      ),
    });
    expect(picked.split("\n")[0]).toBe(
      "My pick: Wise Business, for its 0.43% FX."
    );
    // A pick with a figure that never stood is not said.
    const invented = answerAsAsked({
      written: undefined,
      stood,
      claims: banks,
      fallback,
      request,
      pick: "My pick: Wise Business, at 0.1% FX.",
    });
    expect(invented).not.toContain("0.1%");
  });

  it("adds nothing they did not ask for", () => {
    const text = answerAsAsked({
      written: "Wise has the lowest FX of the three, at 0.43%.",
      stood: ["which has the lowest fx?", ...stood.slice(1)],
      claims: banks,
      fallback,
      request: "which has the lowest fx?",
      // A rephrase of a kept figure, said on the decision layer's clear yes (OWN186).
      read: new Set(["Wise has the lowest FX of the three, at 0.43%."]),
    });
    expect(text).toBe("Wise has the lowest FX of the three, at 0.43%.");
  });
});
