import { describe, expect, it } from "vitest";
import { itemQuestions, keptItems, keptParts, pageParts } from "../relevance";
import { seedPrompts } from "@tests/helpers/prompts";

const answer = (index: number, probability: number) => ({
  id: `item_${String(index)}`,
  value: probability >= 0.5,
  probability,
});

describe("reading only what bears on the job", () => {
  it("asks one question per item, each holding its item", () => {
    const questions = itemQuestions(seedPrompts, "search result", [
      "Bank A fees",
      "Cat videos",
    ]);
    expect(questions.map((question) => question.id)).toEqual([
      "item_0",
      "item_1",
    ]);
    expect(questions[1]?.prompt.text).toContain("Cat videos");
  });

  it("drops only a confident no, and keeps everything when the call failed", () => {
    expect(
      keptItems(3, [answer(0, 0.9), answer(1, 0.1), answer(2, 0.5)])
    ).toEqual([0, 2]);
    expect(keptItems(3, [answer(0, 0.9)])).toEqual([0, 1, 2]);
    expect(keptItems(2, undefined)).toEqual([0, 1]);
    expect(
      keptItems(2, [
        { id: "item_0", value: false, refused: true },
        answer(1, 0.05),
      ])
    ).toEqual([0]);
  });

  it("keeps the likeliest when every item read as off topic", () => {
    expect(
      keptItems(3, [answer(0, 0.05), answer(1, 0.2), answer(2, 0.1)])
    ).toEqual([1]);
  });

  it("keeps a page's first part whatever it was judged", () => {
    const parts = pageParts(
      ["Intro", "x".repeat(1500), "Fees: 5"].join("\n\n")
    );
    expect(parts.length).toBe(4);
    expect(
      keptParts(parts, [
        answer(0, 0.01),
        answer(1, 0.02),
        answer(2, 0.01),
        answer(3, 0.9),
      ])
    ).toEqual([parts[0], parts[3]]);
  });

  it("reads a four-line rates page as one part, so none of its lines is judged alone (F96)", () => {
    // Wave 6's live research filed North Bank's stated 4.25% as unverified: its page is one
    // screen, and a part of one is never asked about, so the worker reads every line of it.
    const page =
      "North Bank Easy Saver\nInterest: 4.25% a year, paid monthly.\nMonthly fee: none.\nMinimum to open: 100 dollars.";
    expect(pageParts(page)).toEqual([page]);
    expect(keptParts(pageParts(page), [answer(0, 0.01)])).toEqual([page]);
  });
});
