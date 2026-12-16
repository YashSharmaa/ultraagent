/**
 * The closed grammar that reads the numbers a code job's claim states (CH-NUMERAL-CITED; decision
 * CJ2): what it reads, how exactly each is stated, what it leaves out by shape, and the one
 * comparison the hold makes. Made-up sentences only.
 */
import { describe, expect, it } from "vitest";
import { readingEquals, statedNumbers } from "../numerals";

/** Each number a sentence states, as "value±step" per reading, so a case reads as it is written. */
function read(text: string) {
  return statedNumbers(text).map(({ readings }) =>
    readings
      .map(
        ({ scaled, step }) =>
          `${String(Number(scaled) / 1e6)}±${String(Number(step) / 1e6)}`
      )
      .join("|")
  );
}

describe("the numbers a claim states", () => {
  it("reads every grouping our markets write, to the place it is written", () => {
    expect(read("Your total spend was 48,210.50.")).toEqual(["48210.5±0.01"]);
    expect(read("Total: 1,23,456.00")).toEqual(["123456±0.01"]);
    expect(read("It came to 4,050.")).toEqual(["4050±1"]);
    expect(read("Paid 1.234,56 € in Berlin.")).toEqual(["1234.56±0.01"]);
    expect(read("Total 4.050,00 EUR")).toEqual(["4050±0.01"]);
    expect(read("12,5% of 1.234.567")).toEqual(["12.5±0.1", "1234567±1"]);
    expect(read("Billed CHF 1'234.50.")).toEqual(["1234.5±0.01"]);
  });

  it("reads a scale onto or after the number, and states it to that scale", () => {
    expect(read("That is 45k more than August.")).toEqual(["45000±1000"]);
    expect(read("about 4.05k")).toEqual(["4050±10"]);
    expect(read("That is 2 lakh rupees.")).toEqual(["200000±100000"]);
    expect(read("It sold for 1.5 crore.")).toEqual(["15000000±1000000"]);
    expect(read("Kosten 12 Tsd. EUR")).toEqual(["12000±1000"]);
    expect(read("2.5L and 3cr")).toEqual(["250000±10000", "30000000±10000000"]);
  });

  it("makes any number beside a currency, or a ledger's Dr or Cr, an amount whatever its size", () => {
    expect(read("Spent $25 on lunch.")).toEqual(["25±1"]);
    expect(read("Rs 30 for the auto.")).toEqual(["30±1"]);
    expect(read("A fee of 12 USD.")).toEqual(["12±1"]);
    expect(read("INR1200 and 4500USD")).toEqual(["1200±1", "4500±1"]);
    expect(read("25 Cr on the 3rd")).toEqual(["25±1"]);
    expect(read("Refund of -$45.00")).toEqual(["45±0.01"]);
    expect(read("Closing balance 18,402.11 Dr.")).toEqual(["18402.11±0.01"]);
    // A separate "Cr" is the statement's credit mark, never a crore: the word scales, the mark does not.
    expect(read("Salary credits came to 85,000.00 Cr.")).toEqual([
      "85000±0.01",
    ]);
  });

  it("reads the ways money and rates are written beside a number as the number", () => {
    expect(read("Total Rs. 4,500/- for the year.")).toEqual(["4500±1"]);
    expect(read("The 25/- fee")).toEqual(["25±1"]);
    expect(read("It costs $45/month, 1,234.56/yr.")).toEqual([
      "45±1",
      "1234.56±0.01",
    ]);
    expect(read("a 30-day window, a 90-day one and a 5-star stay")).toEqual([
      "90±1",
    ]);
    expect(read("about .5 of it")).toEqual(["0.5±0.1"]);
  });

  it("reads a token that reads two ways both ways, so it stands only if both do", () => {
    expect(read("It came to 4.050")).toEqual(["4.05±0.001|4050±1"]);
    expect(read("It came to 40.50")).toEqual(["40.5±0.01"]);
    expect(read("It came to 0.125")).toEqual(["0.125±0.001"]);
  });

  it("leaves out dates, times, years, ids and plain small numbers, by their shape alone", () => {
    for (const sentence of [
      "The statement covers 1 April 2026 to 30 June 2026.",
      "The last payment was on 2026-06-28, and 2026-04 was the first month.",
      "Rent is due on 05/07/2026, and 13/04 read day first.",
      "The export was made at 14:35, the call is at 3:30 pm, and the run at 10am.",
      "Invoice INV-2024-0042 and the GSTIN 27AAPFU0939F1ZV.",
      "Reference TXN88412907, order #48213, SKU-1009.jpg and IMG_4401.jpg.",
      "The 3rd and the 21st were late, in Q3 2026 and FY2025-26.",
      "14 duplicates, 3 near-duplicates and 9 pages, in H.264.",
    ]) {
      expect({ sentence, numbers: read(sentence) }).toEqual({
        sentence,
        numbers: [],
      });
    }
  });

  it("holds what it cannot place: a page number, a big plain count, a unit, a range", () => {
    expect(read("The summary is on page 47.")).toEqual(["47±1"]);
    expect(read("invoice 1147")).toEqual(["1147±1"]);
    expect(read("Cut to 720p, 1.5 MB.")).toEqual(["720±1", "1.5±0.1"]);
    expect(read("2160 × 2160, and 2400×2400")).toEqual([
      "2160±1",
      "2160±1",
      "2400±1",
      "2400±1",
    ]);
    // The grammar's stated price: a plain number from 1900 to 2099 reads as a year.
    expect(read("resized to 2000×2000")).toEqual([]);
    expect(read("100-150 items, 45/100")).toEqual([
      "100±1",
      "150±1",
      "45±1",
      "100±1",
    ]);
    expect(read("churn was 3.7%; a 45% share")).toEqual(["3.7±0.1", "45±1"]);
    // Shapes no person's figure takes are numbers nothing can match.
    expect(statedNumbers("It reached 1.2e6.")[0]?.readings).toEqual([]);
    expect(statedNumbers("It reached 1,2345.")[0]?.readings).toEqual([]);
  });

  it("reads digits of the Indian scripts as digits", () => {
    expect(read("कुल ₹४,५००")).toEqual(["4500±1"]);
    expect(read("মোট ১২,৩৪৫.৫০")).toEqual(["12345.5±0.01"]);
  });

  it("reads numbers written in words, and only adds them", () => {
    expect(read("Forty-five thousand dollars went on travel.")).toEqual([
      "45000±1000",
    ]);
    expect(read("two hundred and forty-five rows")).toEqual(["245±1"]);
    expect(read("a hundred rows")).toEqual(["100±100"]);
    expect(read("two lakh in a year")).toEqual(["200000±100000"]);
    expect(read("fifty and sixty")).toEqual(["50±1", "60±1"]);
    expect(read("one of the twenty-one files, and thousands of rows")).toEqual(
      []
    );
  });
});

/** The first number a text states, read its first way. */
function firstReading(text: string) {
  return statedNumbers(text)[0]?.readings[0];
}

/** Whether what is written equals the figure, by the hold's own comparison. */
function equalsFigure(
  written: string,
  figure: { readonly scaled: bigint; readonly step: bigint }
) {
  const reading = firstReading(written);
  return reading !== undefined && readingEquals(reading, figure);
}

describe("a number against a confirmed figure", () => {
  const figure = { scaled: 4_050_370_000n, step: 10_000n };

  it("equals it at the claim's own precision, rounded half away from zero", () => {
    for (const written of ["$4,050.37", "$4,050", "4.05k", "4,050.37 Dr"]) {
      expect({ written, equal: equalsFigure(written, figure) }).toEqual({
        written,
        equal: true,
      });
    }
    const travel = { scaled: 45_210_500_000n, step: 10_000n };
    expect(equalsFigure("45k", travel)).toBe(true);
  });

  it("does not equal it written wrong, rounded wrong, or more finely than it was confirmed", () => {
    for (const written of ["4,000", "4,500", "40.50", "405.00", "4,050.370"]) {
      expect({ written, equal: equalsFigure(written, figure) }).toEqual({
        written,
        equal: false,
      });
    }
  });

  it("compares magnitudes, so a debit written plainly is the same amount", () => {
    const refund = { scaled: -45_000_000n, step: 10_000n };
    expect(equalsFigure("45.00", refund)).toBe(true);
  });
});
