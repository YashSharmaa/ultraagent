/**
 * A total said beside its parts, re-added by our code (RPL6): the replay of 3 December's S12 said
 * "₹74,97,600" for three year lines that come to ₹75,00,600. Made-up figures of the same shapes.
 */
import { describe, expect, it } from "vitest";
import { totalsBesideParts } from "../work-out";

describe("a total said beside its parts (RPL6)", () => {
  it("finds a total added up wrong, and writes the right one as the total is written", () => {
    const text =
      "Rent alone over the 36-month lock-in: ₹62,47,500, before GST. That's ₹18,00,000 in year one, ₹20,70,000 in year two and ₹23,80,500 in year three.";
    const [found, more] = totalsBesideParts(text);
    expect(more).toBeUndefined();
    expect(found?.total.written).toBe("₹62,47,500");
    expect(found?.parts.map((part) => part.written)).toEqual([
      "₹18,00,000",
      "₹20,70,000",
      "₹23,80,500",
    ]);
    expect(found?.rewritten).toBe("₹62,50,500");
  });

  it("writes a sum in thousands where the total is, with its cents", () => {
    const text =
      "All in: $1,205.50 for the trip. Flights $640.25, hotel $480.00 and food $95.00.";
    expect(totalsBesideParts(text)[0]?.rewritten).toBe("$1,215.25");
  });

  it("leaves a total its parts add up to, and a figure no run comes near", () => {
    expect(
      totalsBesideParts(
        "Total ₹75,00,600: ₹21,60,000, ₹24,84,000 and ₹28,56,600."
      )
    ).toEqual([]);
    expect(
      totalsBesideParts(
        "Budget ₹90,000. Flights ₹21,000 and the hotel ₹24,000."
      )
    ).toEqual([]);
  });

  it("leaves a total its parts miss only by the rounding they are written to", () => {
    // A bill split three ways, and parts rounded from exact figures: the total is right as said.
    for (const text of [
      "Split three ways, the $100.00 bill is $33.33, $33.33 and $33.33 each.",
      "Total ₹1,00,000: ₹33,333, ₹33,333 and ₹33,333.",
      "Revenue came to $4.07M over the three years: $1.20M, $1.35M and $1.51M.",
      "Over 3 years you pay ₹75.0 lakh: ₹21.6 lakh, ₹24.8 lakh and ₹28.5 lakh.",
    ]) {
      expect(totalsBesideParts(text)).toEqual([]);
    }
  });

  it("writes a scaled total in its own scale", () => {
    expect(
      totalsBesideParts(
        "Over 3 years you pay ₹74.5 lakh: ₹21.6 lakh, ₹24.8 lakh and ₹28.6 lakh."
      )[0]?.rewritten
    ).toBe("₹75.0 lakh");
    expect(
      totalsBesideParts(
        "Revenue came to $4.10M over the three years: $1.20M, $1.35M and $1.51M."
      )[0]?.rewritten
    ).toBe("$4.06M");
  });

  it("never sums across currencies, periods or paragraphs", () => {
    expect(totalsBesideParts("Total $1,000. Parts: ₹500 and ₹499.")).toEqual(
      []
    );
    expect(
      totalsBesideParts(
        "Total $1,000 a year. Parts: $500 a month and $499 a month."
      )
    ).toEqual([]);
    expect(totalsBesideParts("Total $1,000.\n\nParts: $500 and $499.")).toEqual(
      []
    );
  });
});
