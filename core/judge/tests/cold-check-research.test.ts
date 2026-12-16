/**
 * A cold check of rows RSA1 to RSA15 (2026-12-04): the code halves the checker trusted least, each
 * with made-up words. A release from the receipt rule needs the claim's subject to be a third
 * party's own thing (RSA5), and a page the steering checks flagged backs a claim with its marker
 * only where what is left holds each of its numbers whole (RSA2).
 */
import { describe, expect, it } from "vitest";
import { heldBackNotice } from "../../content-screen/screen";
import { actsOfOthers } from "../deterministic";
import { holdsNamesAndNumbers } from "../questions";

describe("cold check: the code half of a third party's fact (RSA5)", () => {
  it("reads the claim's subject, not any possessive before the verb", () => {
    for (const text of [
      "Per Acme's site the table was booked for Friday.",
      "After checking Umio's menu the reservation was confirmed for 8pm.",
    ]) {
      expect({ text, theirs: actsOfOthers(text) }).toEqual({
        text,
        theirs: false,
      });
    }
    // Still a third party's own thing as its subject.
    expect(actsOfOthers("Acme's legacy plan was cancelled in 2024.")).toBe(
      true
    );
    expect(
      actsOfOthers("In March 2019 Kestrel's first enterprise order was placed.")
    ).toBe(true);
  });
});

describe("cold check: names and numbers the rest holds (RSA2)", () => {
  it("does not find a number inside a longer one", () => {
    expect(
      holdsNamesAndNumbers("Alpha Bank pays 9.99% on savings.", [
        "Alpha Bank pays 19.99% on its premium savings.",
      ])
    ).toBe(false);
    expect(
      holdsNamesAndNumbers("Alpha Bank holds $1,000 for each saver.", [
        "Alpha Bank holds $1,000,000 for each saver.",
      ])
    ).toBe(false);
    expect(
      holdsNamesAndNumbers("Alpha Bank pays 4.10% on savings.", [
        `Alpha Bank pays 4.10% on savings.\n${heldBackNotice}`,
      ])
    ).toBe(true);
  });
});
