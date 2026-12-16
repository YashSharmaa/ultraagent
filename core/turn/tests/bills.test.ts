import { describe, expect, it } from "vitest";
import { invoiceArithmetic } from "../../documents/invoice";
import { asksAboutABill, billLinesSchema, billText } from "../bills";

describe("a bill read off a photo, with its sums redone in code (I-13, decision FI17)", () => {
  // The same planted mistakes as the PDF test's bill, read off a photo into lines by a model.
  const read = billLinesSchema.parse({
    lines: [
      { description: "Shop sign", quantity: 1, rate: 900, amount: 900 },
      { description: "Window decals", quantity: 4, rate: 37.5, amount: 140 },
      { description: "Fitting", quantity: 1, rate: 260, amount: 260 },
      { description: "Shop sign", quantity: 1, rate: 900, amount: 900 },
    ],
    subtotal: 2300,
    tax: { label: "VAT", percent: 20, amount: 440 },
    total: 2740,
    invoice_date: "5 March 2026",
    terms: "Net 14",
    due_date: "12 March 2026",
  });

  it("finds each mistake a PDF of it would, and counts the repeated line once", () => {
    const note = invoiceArithmetic(billText(read)) ?? "";
    expect(note).toContain('"Shop sign" is billed 2 times, 900.00 each.');
    expect(note).toContain("4 x 37.50 is 150.00, not 140.00");
    expect(note).toContain("not the stated subtotal of 2,300.00");
    expect(note).toContain("VAT at 20% of 2,300.00 is 460.00");
    expect(note).toContain("Net 14 from 5 Mar 2026 is 19 Mar 2026");
    // The duplicate counted once, and the cents kept: never "with both" sign charges.
    expect(note).toContain(
      "total 1,572.00, which is 1,168.00 less than the 2,740.00"
    );
  });

  it("takes a bill that shows only a total, whose sums code cannot redo", () => {
    // A PDF invoice with a total and a due date and no lines: refused, the model asked for the
    // file again (the sim lane, 2026-11-11).
    const onlyTotal = billLinesSchema.safeParse({
      lines: [],
      total: 42.5,
      due_date: "12 November",
    });
    expect(onlyTotal.success).toBe(true);
    expect(
      onlyTotal.success ? invoiceArithmetic(billText(onlyTotal.data)) : "x"
    ).toBeUndefined();
  });

  it("is asked for by the words that ask about a bill", () => {
    expect(asksAboutABill("what's this and is the total right?")).toBe(true);
    expect(asksAboutABill("Check this invoice before I pay it")).toBe(true);
    expect(asksAboutABill("what breed is this dog?")).toBe(false);
  });
});
