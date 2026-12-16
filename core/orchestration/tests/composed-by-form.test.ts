/**
 * OWN186: the composer's written answer and a pick line asked for on its own are held by FORM, not
 * by value alone. "A 2-month warranty" never stands on "2-year", "12 weeks" never on "12 business
 * days", "1.5% p.a." never on "1.5% a month", "A$20 per person" never on "A$20 total": the findings
 * go as they stood. A true rephrase, the same values with other words around them, goes on the
 * decision layer's clear yes (`read`), and only on it. Made-up products and figures.
 */
import { describe, expect, it } from "vitest";
import { answerAsAsked, composedToRead } from "../fan-in";

const asked = (
  written: string | undefined,
  source: string,
  request: string,
  more: { readonly pick?: string; readonly read?: ReadonlySet<string> } = {}
) =>
  answerAsAsked({
    written,
    stood: [request, source],
    claims: [{ text: source, evidence: ["e1"] }],
    fallback: `• ${source}`,
    request,
    ...more,
  });

describe("the composer's words, held by form (OWN186)", () => {
  it.each([
    [
      "It has a 2-month warranty.",
      "Warranty: 2-year limited",
      "what warranty does it have",
    ],
    [
      "Delivery takes 12 weeks.",
      "Delivery: 12 business days",
      "how long does delivery take",
    ],
    [
      "The loan charges 1.5% p.a. in interest.",
      "Interest: 1.5% a month",
      "what interest does the loan charge",
    ],
    [
      "The tour costs A$20 per person.",
      "Walking tour: A$20 total",
      "what does the walking tour cost",
    ],
  ])(
    "gives the findings as they stood for %s over %s",
    (written, source, request) => {
      expect(asked(written, source, request)).toBe(`• ${source}`);
      // Never sent to be read either: the figure is the same value, and still not this one.
      expect(
        asked(written, source, request, { read: new Set() })
      ).not.toContain(written);
    }
  );

  it("keeps a true rephrase only on the decision layer's clear yes", () => {
    const request = "how much is the deposit";
    const source = "Deposit: A$200";
    const written = "You pay a A$200 deposit.";
    expect(asked(written, source, request)).toBe(`• ${source}`);
    expect(asked(written, source, request, { read: new Set([written]) })).toBe(
      written
    );
  });

  it("keeps words stated by form as they were, with nothing read", () => {
    const source = "Deposit: A$200";
    // The same words ahead of the figure as its source's: said with nothing read.
    expect(asked("Deposit: A$200.", source, "how much is the deposit")).toBe(
      "Deposit: A$200."
    );
    // Other words ahead of it ("The deposit is" of "Deposit:"), by form as before, are read
    // since figr5 (CF47-2 and F4): said on the reading's clear yes, the findings without it.
    expect(
      asked("The deposit is A$200.", source, "how much is the deposit")
    ).toBe(`• ${source}`);
    expect(
      asked("The deposit is A$200.", source, "how much is the deposit", {
        read: new Set(["The deposit is A$200."]),
      })
    ).toBe("The deposit is A$200.");
  });

  it("puts no pick line ahead of the findings that fails by form", () => {
    const request = "Which plan should I pick? Recommend one.";
    const source = "Plan B: A$20 total";
    const text = asked(undefined, source, request, {
      pick: "My pick: Plan B at A$20 per person.",
    });
    expect(text).not.toContain("My pick");
    expect(text).toBe(`• ${source}`);
    // The same line read clearly as stated goes ahead of them.
    expect(
      asked(undefined, source, request, {
        pick: "My pick: Plan B at A$20 total.",
        read: new Set(["My pick: Plan B at A$20 total."]),
      })
    ).toMatch(/^My pick: Plan B at A\$20 total\.\n/u);
  });

  it("sends to be read only a sentence every figure of which stood", () => {
    const stood = ["how much is the deposit", "Deposit: A$200"];
    expect(
      composedToRead(
        [
          "You pay a A$200 deposit. It also costs A$350 to cancel.",
          "The deposit is two hundred dollars.",
          undefined,
          "Deposit: A$200\nYou pay a A$200 deposit.",
        ],
        stood
      )
    ).toEqual(["You pay a A$200 deposit."]);
    // Words that hold by form with the same words ahead need no reading; by form with other words
    // ahead of the figure, they are read (figr5).
    expect(
      composedToRead(["Deposit: A$200", "The deposit is A$200."], stood)
    ).toEqual(["The deposit is A$200."]);
  });
});

describe("their own words are a figure's value, never its form (the cold check's CF47-3)", () => {
  const theirs = "I want a kettle with a 3-year warranty";
  const finding = "The Brava kettle has a 1-year warranty.";
  const said = "The Brava kettle has a 3-year warranty.";

  it("sends to be read a sentence whose figure only their words state", () => {
    expect(composedToRead([said], [theirs, finding], [finding])).toEqual([
      said,
    ]);
  });

  it("gives the findings unless that sentence was read as stated", () => {
    const answer = (read: ReadonlySet<string>) =>
      answerAsAsked({
        written: said,
        stood: [theirs, finding],
        formStood: [finding],
        claims: [{ text: finding, evidence: ["e1"] }],
        fallback: `• ${finding}`,
        request: theirs,
        read,
      });
    expect(answer(new Set())).toBe(`• ${finding}`);
    expect(answer(new Set([said]))).toBe(said);
  });
});
