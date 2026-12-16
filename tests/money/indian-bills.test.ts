/**
 * The bill check on 900 made-up bills (MM-INDIAN-BILLS, decision MD2): 450 correct and 450 with
 * one planted error, in 9 layouts, our own India invoice drawn and read back among them
 * (`bill-corpus.ts`). The bars are the plan's: no false finding on a correct bill (one-sided 95%
 * bound 0.66% on 0 of 450), at least 99% of planted errors found and none passed as correct, at
 * most 5% left unchecked, on the PDF's words and on a photo's reading alike; and every planted
 * rate misread that lands on no GST slab put down to the reading.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { moneyDesk } from "@config/money";
import { billArithmetic } from "@core/documents/invoice";
import type { BillSums } from "@core/documents/invoice";
import { billLinesSchema, billText } from "@core/turn/bills";
import {
  billCorpus,
  layoutNames,
  p16Labels,
  underOneLabel,
} from "./bill-corpus";
import type { CorpusBill } from "./bill-corpus";

const india = moneyDesk.invoiceTax.in;
const gstSlabsBp = india?.kind === "gst-india" ? india.ratesBp : undefined;

type Verdict =
  | "false finding"
  | "all-clear"
  | "found"
  | "passed as correct"
  | "unchecked";

function verdictOf(sums: BillSums | undefined, planted: boolean): Verdict {
  if (sums?.outcome !== "checked") return "unchecked";
  const flagged = sums.differences > 0 || sums.misread > 0;
  if (planted) return flagged ? "found" : "passed as correct";
  return flagged ? "false finding" : "all-clear";
}

const onText = (bill: CorpusBill) => billArithmetic(bill.text);
const onPhoto = (bill: CorpusBill) =>
  billArithmetic(billText(billLinesSchema.parse(bill.photo)), { gstSlabsBp });

let corpus: readonly CorpusBill[] = [];
beforeAll(async () => {
  corpus = await billCorpus();
}, 120_000);

function tally(
  bills: readonly CorpusBill[],
  check: (bill: CorpusBill) => BillSums | undefined
) {
  const counts: Record<Verdict, number> = {
    "false finding": 0,
    "all-clear": 0,
    found: 0,
    "passed as correct": 0,
    unchecked: 0,
  };
  for (const bill of bills)
    counts[verdictOf(check(bill), bill.planted !== undefined)] += 1;
  return counts;
}

describe("900 bills in 9 layouts", () => {
  it("holds 50 correct and 50 planted bills in each layout, ten of each planted kind", () => {
    expect(corpus).toHaveLength(900);
    for (let layout = 1; layout <= layoutNames.length; layout += 1) {
      const bills = corpus.filter((bill) => bill.layout === layout);
      expect(bills.filter((bill) => bill.planted === undefined)).toHaveLength(
        50
      );
      expect(bills.filter((bill) => bill.planted === "rate")).toHaveLength(10);
    }
  });

  it.each([
    ["the PDF's words", onText],
    ["a photo's reading", onPhoto],
  ] as const)("meets every bar on %s", (_path, check) => {
    const correct = corpus.filter((bill) => bill.planted === undefined);
    const planted = corpus.filter((bill) => bill.planted !== undefined);
    const right = tally(correct, check);
    const wrong = tally(planted, check);
    expect(right["false finding"]).toBe(0);
    expect(wrong["passed as correct"]).toBe(0);
    expect(wrong.found).toBeGreaterThanOrEqual(
      Math.ceil(planted.length * 0.99)
    );
    expect(right.unchecked + wrong.unchecked).toBeLessThanOrEqual(
      Math.floor(corpus.length * 0.05)
    );
    const byLayout = layoutNames.map((name, index) => ({
      name,
      falseFindings: tally(
        correct.filter((bill) => bill.layout === index + 1),
        check
      )["false finding"],
    }));
    expect(byLayout).toEqual(
      layoutNames.map((name) => ({ name, falseFindings: 0 }))
    );
  });

  it("puts every planted rate misread that lands on no slab down to the reading", () => {
    const offSlab = corpus.filter(
      (bill) => bill.planted === "rate" && bill.misprint === "off a slab"
    );
    expect(offSlab.length).toBeGreaterThan(30);
    expect(
      offSlab.filter((bill) => (onPhoto(bill)?.misread ?? 0) > 0)
    ).toHaveLength(offSlab.length);
  });

  it("finds no false finding on a correct bill read under any of P16's five labels", () => {
    const correct = corpus.filter((bill) => bill.planted === undefined);
    const byLabel = p16Labels.map((label) => ({
      label,
      falseFindings: tally(correct, (bill) =>
        billArithmetic(
          billText(billLinesSchema.parse(underOneLabel(bill.photo, label))),
          { gstSlabsBp }
        )
      )["false finding"],
    }));
    expect(byLabel).toEqual(
      p16Labels.map((label) => ({ label, falseFindings: 0 }))
    );
  });
});
