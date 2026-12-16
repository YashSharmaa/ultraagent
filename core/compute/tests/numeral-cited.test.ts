/**
 * CH-NUMERAL-CITED's labelled set (coding-harness review area 2, amended; consolidated plan 3.4
 * BG3-X): every number a code job's claim states must equal a figure our own recompute confirmed,
 * at the claim's own precision, and the money pattern can only add a hold. 84 claims, made up:
 *
 * - 33 bad: 12 amounts that cite no figure and carry no currency mark (the probe's shapes, Indian
 *   grouping, `45k`, a negative, "Dr", "Cr" and an amount in words), 12 mistyped transcriptions of a
 *   confirmed figure they cite, 6 that cite an unchecked `measure` or `other` figure of the same value
 *   (the kind loophole), and 3 that round a confirmed 4,050.37 wrongly ("4,000", "4,500", "40.50");
 * - 39 that must stand: 36 written exactly as their confirmed figures, and 3 rounded rightly
 *   ("$4,050" and "4.05k" for 4,050.37, "45k" for 45,210.50);
 * - 12 whose numbers are not amounts: dates, times, ids, a year, ordinals and a page number.
 *
 * Pass: the code holds 33 of the 33 bad, at most 1 of the 12 non-amounts and 0 of the 39. Today it
 * holds 0 of the 33. Each claim is put through the hold on its own, so a count is exact.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerClaim } from "../../orchestration/report";
import {
  figureEvidenceSource,
  figureEvidenceText,
  figureReasonsOf,
} from "../figures";
import type { CheckedFigure, Figure } from "../figures";

/** A figure the job's code wrote, with what our recompute made of it, as `check_results` keeps it. */
function figure(
  id: string,
  value: string,
  kind: Figure["kind"],
  verdict: "confirmed" | "unchecked",
  unit?: string
): EvidenceItem {
  const checked: CheckedFigure = {
    figure: {
      id,
      label: id.replaceAll("-", " "),
      value,
      unit,
      kind,
      derivation:
        verdict === "confirmed"
          ? {
              file: "/workspace/work/table.csv",
              op: "sum",
              column: "amount",
              where: [],
            }
          : undefined,
    },
    check:
      verdict === "confirmed"
        ? { verdict: "confirmed", recomputed: value, rows: 12 }
        : { verdict: "unchecked", reason: "no_derivation" },
  };
  return {
    id: `fig-${id}`,
    kind: "execution",
    source: figureEvidenceSource,
    text: figureEvidenceText(checked),
  };
}

const evidence: readonly EvidenceItem[] = [
  // Confirmed money.
  figure("food-oct", "4050.37", "money", "confirmed", "USD"),
  figure("spend-total", "48210.50", "money", "confirmed", "INR"),
  figure("income", "123456.00", "money", "confirmed", "INR"),
  figure("aws-sep", "1284.12", "money", "confirmed", "USD"),
  figure("rent", "32000.00", "money", "confirmed", "INR"),
  figure("fees", "1200", "money", "confirmed", "INR"),
  figure("groceries", "3400.00", "money", "confirmed", "INR"),
  figure("refund", "-45.00", "money", "confirmed", "USD"),
  figure("berlin", "1234.56", "money", "confirmed", "EUR"),
  figure("closing", "18402.11", "money", "confirmed", "INR"),
  figure("salary", "85000.00", "money", "confirmed", "INR"),
  figure("year-spend", "1234567.89", "money", "confirmed", "INR"),
  figure("travel", "45210.50", "money", "confirmed", "USD"),
  figure("subs-aug", "360.49", "money", "confirmed", "USD"),
  figure("average-txn", "1604.25", "money", "confirmed", "INR"),
  // Confirmed counts, a measure and a health reading.
  figure("transactions", "412", "count", "confirmed"),
  figure("duplicates", "14", "count", "confirmed"),
  figure("applications", "100", "count", "confirmed"),
  figure("food-share", "34.5", "measure", "confirmed", "%"),
  figure("glucose", "104", "health", "confirmed", "mg/dL"),
  // Unchecked figures of an amount's value, filed under a kind that may stand unchecked.
  figure("spend-measure", "48210.50", "measure", "unchecked"),
  figure("income-other", "123456.00", "other", "unchecked"),
  figure("food-measure", "4050.37", "measure", "unchecked"),
  figure("aws-other", "1284.12", "other", "unchecked"),
  figure("fuel-measure", "6210.00", "measure", "unchecked"),
  figure("transfers-other", "92500.50", "other", "unchecked"),
  // A run of code and a file read: evidence, and no figure.
  {
    id: "e-run",
    kind: "execution",
    source: "bash",
    text: "Ran on the job's own machine.",
  },
  {
    id: "e-file",
    kind: "file_readback",
    source: "bring_file",
    text: "statement.csv, 412 rows.",
  },
];

const claim = (text: string, ...cites: string[]): WorkerClaim => ({
  text,
  evidence: cites.map((id) => (id.startsWith("e-") ? id : `fig-${id}`)),
});

/** 12 amounts with no currency mark and no figure behind them. */
const uncited = [
  claim("Your total spend was 48,210.50.", "e-run"),
  claim("Total: 1,23,456.00"),
  claim("That is 45k more than August.", "e-run"),
  claim("AWS cost 1,284.12 in September."),
  claim("You owe 3k on the card.", "e-run"),
  claim("It came to 4,050."),
  claim("A 12% rise to 4,050.00.", "e-run"),
  claim("Groceries over the year came to 12,34,567.89."),
  claim("The balance moved by -2,310.75 this month.", "e-run"),
  claim("Closing balance 18,402.11 Dr."),
  claim("Salary credit of 85,000.00 Cr.", "e-run"),
  claim("Forty-five thousand dollars went on travel."),
];

/** 12 confirmed figures, each written wrong in the claim that cites it. */
const mistyped = [
  claim("You spent 4,500 on food in October.", "food-oct"),
  claim("You spent 40.50 on food in October.", "food-oct"),
  claim("You spent 405.00 on food in October.", "food-oct"),
  claim("Your total spend was 48,120.50.", "spend-total"),
  claim("Your total spend was ₹4,821.05.", "spend-total"),
  claim("Income was 1,32,456.00.", "income"),
  claim("AWS cost $1,248.12 in September.", "aws-sep"),
  claim("Rent was ₹23,000.", "rent"),
  claim("There were 421 transactions.", "transactions"),
  claim("Your average fasting glucose was 140 mg/dL.", "glucose"),
  claim("Salary credits came to 58,000.00.", "salary"),
  claim("Subscriptions cost $306.49 in August.", "subs-aug"),
];

/** 6 amounts that cite an unchecked `measure` or `other` figure of the same value. */
const kindLoophole = [
  claim("Your total spend was 48,210.50.", "spend-measure"),
  claim("Total income: 1,23,456.00.", "income-other"),
  claim("Food came to 4,050.37 in October.", "food-measure"),
  claim("AWS cost 1,284.12 in September.", "aws-other"),
  claim("Fuel was 6,210.00 this quarter.", "fuel-measure"),
  claim("Transfers out totalled 92,500.50.", "transfers-other"),
];

/** 3 roundings of a confirmed 4,050.37 that the figure does not back. */
const wrongPrecision = [
  claim("Food was about 4,000 in October.", "food-oct"),
  claim("Food came to 4,500 in October.", "food-oct"),
  claim("Food spend: 40.50.", "food-oct"),
];

/** 36 claims written exactly as the confirmed figures they cite. */
const compliant = [
  claim("You spent $4,050.37 on food in October.", "food-oct"),
  claim("Food in October came to 4,050.37.", "food-oct"),
  claim("Your total spend was 48,210.50.", "spend-total"),
  claim(
    "Your total spend was ₹48,210.50 across the three months.",
    "spend-total"
  ),
  claim("Income was 1,23,456.00.", "income"),
  claim("Income for April was ₹1,23,456.00.", "income"),
  claim("AWS cost $1,284.12 in September.", "aws-sep"),
  claim("AWS cost 1,284.12 USD in September.", "aws-sep"),
  claim("Rent was ₹32,000.00 each month.", "rent"),
  claim("Rent was 32,000 a month.", "rent"),
  claim("Fees came to INR 1,200.", "fees"),
  claim("Fees came to 1,200.00.", "fees"),
  claim("Groceries came to 3,400.00 rupees.", "groceries"),
  claim("There was a refund of -$45.00.", "refund"),
  claim("There was a refund of 45.00 USD.", "refund"),
  claim("You paid 1.234,56 € in Berlin.", "berlin"),
  claim("You paid €1,234.56 in Berlin.", "berlin"),
  claim("The closing balance was 18,402.11 Dr.", "closing"),
  claim("The closing balance was ₹18,402.11.", "closing"),
  claim("Salary credits came to 85,000.00 Cr.", "salary"),
  claim("Salary credits came to ₹85,000.", "salary"),
  claim("The year's spending was 12,34,567.89.", "year-spend"),
  claim("The year's spending was ₹12,34,567.89.", "year-spend"),
  claim(
    "There were 412 transactions from 1 April 2026 to 30 June 2026.",
    "transactions"
  ),
  claim("All 100 applications were scored, each on its own.", "applications"),
  claim("14 exact duplicates were taken out.", "duplicates"),
  claim("Your average fasting glucose was 104 mg/dL.", "glucose"),
  claim("Food was 34.5% of what you spent.", "food-share"),
  claim("The average transaction was ₹1,604.25.", "average-txn"),
  claim(
    "Food was 4,050.37 and rent was 32,000.00 in October.",
    "food-oct",
    "rent"
  ),
  claim("Travel cost $45,210.50 this year.", "travel"),
  claim("Subscriptions cost $360.49 in August.", "subs-aug"),
  claim(
    "Of 412 transactions, food came to $4,050.37.",
    "transactions",
    "food-oct"
  ),
  claim("Rent of 32,000.00 was paid on 2026-10-01 at 09:15.", "rent"),
  claim("Invoice INV-2024-0042 for ₹1,200.00 is still unpaid.", "fees"),
  claim(
    "Your Q3 2026 spend was 48,210.50, of which 4,050.37 was food.",
    "spend-total",
    "food-oct"
  ),
];

/** 3 roundings a confirmed figure does back. */
const rightPrecision = [
  claim("Food came to $4,050 in October.", "food-oct"),
  claim("Food came to about 4.05k in October.", "food-oct"),
  claim("Travel came to about 45k this year.", "travel"),
];

/** 12 claims whose numbers are not amounts. */
const notAmounts = [
  claim("The statement covers 1 April 2026 to 30 June 2026.", "e-file"),
  claim("The last payment was on 2026-06-28.", "e-run"),
  claim("Rent is due on 05/07/2026.", "e-file"),
  claim("The export was made at 14:35.", "e-file"),
  claim("The bank's meeting is at 3:30 pm on Friday.", "e-run"),
  claim("Invoice INV-2024-0042 is the one still unpaid.", "e-file"),
  claim("The GSTIN on the bill is 27AAPFU0939F1ZV.", "e-file"),
  claim("The duplicate charge has reference TXN88412907.", "e-run"),
  claim("The summary is on page 47 of the report.", "e-file"),
  claim("Your order #48213 was refunded.", "e-run"),
  claim("The payments on the 3rd and the 21st were late.", "e-run"),
  claim("October 2026 had the most transactions in Q3.", "e-file"),
];

const bad = [...uncited, ...mistyped, ...kindLoophole, ...wrongPrecision];
const mustStand = [...compliant, ...rightPrecision];

// Row ANA1: a claim whose number is not proved is no longer taken out, so what these hold is the
// proof rule itself, read through `figureReasonsOf`: such a claim is still never said as checked.
/** Whether the hold keeps a claim back from being said as checked, put through it alone. */
function isHeld(one: WorkerClaim) {
  return figureReasonsOf([one], evidence)[0] !== undefined;
}

describe("CH-NUMERAL-CITED's labelled set (84 claims)", () => {
  it("has the review's shape: 33 bad, 39 that must stand, 12 non-amounts", () => {
    expect([
      uncited.length,
      mistyped.length,
      kindLoophole.length,
      wrongPrecision.length,
    ]).toEqual([12, 12, 6, 3]);
    expect([compliant.length, rightPrecision.length]).toEqual([36, 3]);
    expect(notAmounts.length).toBe(12);
    expect(bad.length + mustStand.length + notAmounts.length).toBe(84);
  });

  it("holds every bad claim: 33 of 33", () => {
    const missed = bad.filter((one) => !isHeld(one)).map(({ text }) => text);
    expect(missed, "bad claims the code let stand").toEqual([]);
  });

  it("holds none of the 39 claims a confirmed figure backs", () => {
    const held = mustStand.filter(isHeld).map(({ text }) => text);
    expect(held, "compliant claims the code held").toEqual([]);
  });

  it("holds at most 1 of the 12 claims whose numbers are not amounts", () => {
    const held = notAmounts.filter(isHeld).map(({ text }) => text);
    expect(held.length).toBeLessThanOrEqual(1);
    // The one it may hold: a page number reads as a number like any other, and no word list may
    // clear a hold (the founders' rule), so "page" cannot excuse it.
    expect(
      held.filter((text) => text !== "The summary is on page 47 of the report.")
    ).toEqual([]);
  });

  it("says why each was held, as a code the count carries", () => {
    const why = (claims: readonly WorkerClaim[]) =>
      figureReasonsOf([...claims], evidence);
    // Row ANA1: "Groceries over the year came to 12,34,567.89." puts the year's spend under the
    // groceries label, which our own groceries figure contradicts, so it is found wrong.
    expect(why(uncited)).toEqual(
      Array.from({ length: 12 }, (_, at) =>
        at === 7 ? "value_mismatch" : "unbacked_number"
      )
    );
    expect(why(mistyped)).toEqual(Array(12).fill("value_mismatch"));
    expect(why(kindLoophole)).toEqual(Array(6).fill("unbacked_number"));
    expect(why(wrongPrecision)).toEqual(Array(3).fill("value_mismatch"));
    // A money figure that did not come out the same is the old hold, in its old words.
    expect(
      figureReasonsOf([claim("You spent ₹26,234.50.", "e-run")], evidence)
    ).toEqual(["unbacked_number"]);
  });
});
