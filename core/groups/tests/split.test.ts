import { describe, expect, it } from "vitest";
import { moneyIn } from "../cards";
import { figureIsIn, itemsOf, minorOf, splitBill } from "../split";

const sum = (shares: readonly { readonly amountMinor: number }[]) =>
  shares.reduce((total, { amountMinor }) => total + amountMinor, 0);

describe("splitBill", () => {
  it("splits a total to the paisa, the odd paisa going to those who owe before the one who paid (GR-02)", () => {
    const result = splitBill({
      people: [{ name: "Asha" }, { name: "Sam" }, { name: "Riya" }],
      payer: 1,
      totalMinor: 485_000,
    });
    if (!result.ok) throw new Error(result.reason);
    expect(
      result.shares.map(({ name, amountMinor, paid }) => [
        name,
        amountMinor,
        paid,
      ])
    ).toEqual([
      ["Asha", 161_667, false],
      ["Sam", 161_666, true],
      ["Riya", 161_667, false],
    ]);
    expect(sum(result.shares)).toBe(485_000);
  });

  it("leaves someone out of the lines they did not have, and shares tax by what each had (GR-06)", () => {
    const result = splitBill({
      people: [
        { name: "Asha" },
        { name: "Sam" },
        // "Riya didn't drink": the two drinks lines, by place.
        { name: "Riya", skips: [2, 3] },
      ],
      payer: 0,
      lines: [
        { description: "Paneer tikka", amountMinor: 42_000 },
        { description: "Dal makhani", amountMinor: 36_000 },
        { description: "Kingfisher x3", amountMinor: 75_000 },
        { description: "Old Monk", amountMinor: 30_000 },
      ],
      charges: [{ label: "GST 5%", amountMinor: 9150 }],
      totalMinor: 192_150,
    });
    if (!result.ok) throw new Error(result.reason);
    expect(sum(result.shares)).toBe(192_150);
    const [asha, sam, riya] = result.shares;
    // Riya: a third of the food (26,000) and her part of the tax, 26,000 / 183,000 of 9,150.
    expect(riya?.amountMinor).toBe(27_300);
    expect(riya?.lines).toEqual([0, 1]);
    // The two who drank share it equally, and the odd paisa goes to the one who owes.
    expect(asha?.paid).toBe(true);
    expect(
      (sam?.amountMinor ?? 0) - (asha?.amountMinor ?? 0)
    ).toBeGreaterThanOrEqual(0);
    expect(
      (sam?.amountMinor ?? 0) - (asha?.amountMinor ?? 0)
    ).toBeLessThanOrEqual(1);
  });

  it("refuses lines that do not come to the printed total, saying what they came to", () => {
    expect(
      splitBill({
        people: [{ name: "Asha" }, { name: "Sam" }],
        lines: [
          { description: "Pizza", amountMinor: 50_000 },
          { description: "Pizza", amountMinor: 50_000 },
        ],
        totalMinor: 120_000,
      })
    ).toEqual({ ok: false, reason: "lines_off_total", computedMinor: 100_000 });
  });

  it("refuses a line nobody had, and a split of one or of too many", () => {
    expect(
      splitBill({
        people: [
          { name: "Asha", skips: [0] },
          { name: "Sam", skips: [0] },
        ],
        lines: [{ description: "Wine", amountMinor: 3000 }],
      })
    ).toEqual({ ok: false, reason: "line_unshared", line: 0 });
    expect(splitBill({ people: [{ name: "Asha" }], totalMinor: 100 })).toEqual({
      ok: false,
      reason: "no_people",
    });
    expect(
      splitBill({
        people: Array.from({ length: 9 }, (_, index) => ({
          name: `P${String(index)}`,
        })),
        totalMinor: 900,
      })
    ).toEqual({ ok: false, reason: "too_many_people" });
  });

  it("shares a total that does not divide evenly so that it adds up exactly, every time", () => {
    for (const total of [1, 2, 99, 100, 101, 999_999, 1_000_000_000]) {
      for (const count of [2, 3, 7, 8]) {
        const result = splitBill({
          people: Array.from({ length: count }, (_, index) => ({
            name: `P${String(index)}`,
          })),
          totalMinor: total,
        });
        if (!result.ok) throw new Error(result.reason);
        expect(sum(result.shares)).toBe(total);
        const amounts = result.shares.map(({ amountMinor }) => amountMinor);
        expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(
          1
        );
      }
    }
  });
});

const rupees = (amount: number) => minorOf(amount, "INR");

describe("figureIsIn", () => {
  it("finds a total in the person's own words however they wrote it", () => {
    expect(
      figureIsIn("we were 3, ₹4,850 total, Sam paid", rupees(4850), "INR")
    ).toBe(true);
    expect(figureIsIn("it came to 4850.50", rupees(4850.5), "INR")).toBe(true);
    expect(figureIsIn("1,20,000 for the villa", rupees(120_000), "INR")).toBe(
      true
    );
    expect(
      figureIsIn("split this, Riya didn't drink", rupees(4850), "INR")
    ).toBe(false);
  });

  it("reads a figure in the currency's own smallest units", () => {
    expect(figureIsIn("10,000 won for the three of us", 10_000, "KRW")).toBe(
      true
    );
    expect(figureIsIn("¥1000 between us", 1000, "JPY")).toBe(true);
    // Half a won is no figure in won.
    expect(figureIsIn("it was 333.5", 334, "KRW")).toBe(false);
    expect(figureIsIn("KWD 10.125 in all", 10_125, "KWD")).toBe(true);
  });
});

describe("a split in a currency without cents (wave 8 fix stage, requirement 5)", () => {
  it("gives each person whole won or yen that add up to the total, never hundredths", () => {
    for (const [currency, total] of [
      ["KRW", 10_000],
      ["JPY", 1000],
    ] as const) {
      const totalMinor = minorOf(total, currency);
      expect(totalMinor).toBe(total);
      const result = splitBill({
        people: [{ name: "Ana" }, { name: "Ben" }, { name: "Cy" }],
        totalMinor,
      });
      if (!result.ok) throw new Error(result.reason);
      expect(sum(result.shares)).toBe(total);
      const shown = result.shares.map(({ amountMinor }) =>
        moneyIn(currency, amountMinor)
      );
      expect(shown).toEqual(
        total === 10_000
          ? ["KRW 3334", "KRW 3333", "KRW 3333"]
          : ["JPY 334", "JPY 333", "JPY 333"]
      );
    }
  });

  it("keeps three places for a dinar, and two for rupees and dollars", () => {
    expect(minorOf(10, "KWD")).toBe(10_000);
    expect(moneyIn("KWD", 3334)).toBe("KWD 3.334");
    expect(minorOf(4850.5, "INR")).toBe(485_050);
    expect(minorOf(100.01, "USD")).toBe(10_001);
  });
});

/** Acceptance scenario 27's bill, as printed: quantities and amounts in paise. */
const saffronLines = [
  { description: "Paneer Tikka", quantity: 1, amountMinor: 38_000 },
  { description: "Dal Makhani", quantity: 1, amountMinor: 34_000 },
  { description: "Butter Chicken", quantity: 1, amountMinor: 46_000 },
  { description: "Butter Naan", quantity: 4, amountMinor: 28_000 },
  { description: "Jeera Rice", quantity: 1, amountMinor: 22_000 },
  { description: "Mango Lassi", quantity: 3, amountMinor: 45_000 },
  { description: "Gulab Jamun (2 pc)", quantity: 2, amountMinor: 24_000 },
];
const saffronCharges = [
  { label: "Service charge 10%", amountMinor: 23_700 },
  { label: "GST 5%", amountMinor: 11_850 },
];

// W6: "Sam only had the butter chicken, 2 naan and a lassi. Rhea and I shared everything else
// equally. Split service and GST in proportion." Skips alone could not say "2 of the 4 naan", and
// the split sent said Sam owed 287.50.
/** Asha, and Sam who had only these. */
const people = (had: { line: number; quantity?: number }[]) => [
  { name: "Asha" },
  { name: "Sam", had },
];

describe("who had how many of a line (W6, S27)", () => {
  it("gives the S27 bill 862.50 / 931.50 / 931.50 to the paisa", () => {
    const result = splitBill({
      people: [
        { name: "Yash" },
        { name: "Rhea" },
        {
          name: "Sam",
          had: [
            { line: 2 },
            { line: 3, quantity: 2 },
            { line: 5, quantity: 1 },
          ],
        },
      ],
      payer: 0,
      lines: saffronLines,
      charges: saffronCharges,
      totalMinor: 272_550,
    });
    if (!result.ok) throw new Error(result.reason);
    expect(
      result.shares.map(({ name, amountMinor }) => [name, amountMinor])
    ).toEqual([
      ["Yash", 93_150],
      ["Rhea", 93_150],
      ["Sam", 86_250],
    ]);
    expect(sum(result.shares)).toBe(272_550);
    expect(result.checked).toBe(true);
  });

  it("names each person's items, as many as each had", () => {
    const result = splitBill({
      people: [
        { name: "Yash" },
        { name: "Rhea" },
        {
          name: "Sam",
          had: [
            { line: 2 },
            { line: 3, quantity: 2 },
            { line: 5, quantity: 1 },
          ],
        },
      ],
      lines: saffronLines,
      charges: saffronCharges,
      totalMinor: 272_550,
    });
    if (!result.ok) throw new Error(result.reason);
    const [you, , sam] = result.shares;
    expect(sam && itemsOf(sam, saffronLines)).toEqual([
      "Butter Chicken",
      "2 Butter Naan",
      "1 Mango Lassi",
    ]);
    expect(you && itemsOf(you, saffronLines)).toEqual([
      "half the Paneer Tikka",
      "half the Dal Makhani",
      "1 Butter Naan",
      "half the Jeera Rice",
      "1 Mango Lassi",
      "1 Gulab Jamun (2 pc)",
    ]);
  });

  it("refuses a count on a line with no quantity, more than the line had, or a line not on the bill", () => {
    expect(
      splitBill({
        people: people([{ line: 0, quantity: 1 }]),
        lines: [{ description: "Naan", amountMinor: 28_000 }],
      })
    ).toEqual({ ok: false, reason: "quantity_unknown", line: 0 });
    expect(
      splitBill({
        people: people([{ line: 0, quantity: 5 }]),
        lines: [{ description: "Naan", quantity: 4, amountMinor: 28_000 }],
      })
    ).toEqual({ ok: false, reason: "quantity_over", line: 0 });
    expect(
      splitBill({
        people: people([{ line: 3 }]),
        lines: [{ description: "Naan", quantity: 4, amountMinor: 28_000 }],
      })
    ).toEqual({ ok: false, reason: "had_unknown_line", line: 3 });
  });

  it("refuses the rest of a line that nobody is left to have", () => {
    expect(
      splitBill({
        people: [
          { name: "Asha", had: [{ line: 1 }] },
          { name: "Sam", had: [{ line: 0, quantity: 2 }] },
        ],
        lines: [
          { description: "Naan", quantity: 4, amountMinor: 28_000 },
          { description: "Rice", amountMinor: 22_000 },
        ],
      })
    ).toEqual({ ok: false, reason: "line_unshared", line: 0 });
  });

  it("does not say the total checks out when no total was stated", () => {
    const result = splitBill({
      people: [{ name: "Asha" }, { name: "Sam" }],
      lines: [{ description: "Naan", quantity: 4, amountMinor: 28_000 }],
    });
    if (!result.ok) throw new Error(result.reason);
    expect(result.checked).toBe(false);
  });
});

// The bill-split ruling: where someone "had" a line the bill counts more than one of, and
// no quantity came with it, code never guesses; it goes back to the model to fill from their words
// (cold verifier v1: "Sam only had a lassi" on "Lassi 3" charged Sam all three; decision SX21).
describe("a counted line someone had, with no quantity", () => {
  it("goes back for the quantity, and never charges the whole line", () => {
    const result = splitBill({
      people: people([{ line: 5 }]),
      lines: saffronLines,
      charges: saffronCharges,
      totalMinor: 272_550,
    });
    expect(result).toMatchObject({
      ok: false,
      reason: "quantity_needed",
      line: 5,
    });
  });

  it("takes a line of one, had with no quantity, whole", () => {
    const result = splitBill({
      people: people([{ line: 2 }]),
      lines: saffronLines,
      charges: saffronCharges,
      totalMinor: 272_550,
    });
    expect(result.ok).toBe(true);
  });

  it("shares a counted line whole among those who each give its full count", () => {
    const result = splitBill({
      people: [
        { name: "Asha", had: [{ line: 0, quantity: 3 }] },
        { name: "Sam", had: [{ line: 0, quantity: 3 }] },
        { name: "Rhea", skips: [0] },
      ],
      lines: [{ description: "Mango Lassi", quantity: 3, amountMinor: 45_000 }],
      totalMinor: 45_000,
    });
    if (!result.ok) throw new Error(result.reason);
    expect(result.shares.map(({ amountMinor }) => amountMinor)).toEqual([
      22_500, 22_500, 0,
    ]);
  });
});
