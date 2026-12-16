/** A bill's sums redone in code, on a made-up invoice with five planted mistakes. */
import { describe, expect, it } from "vitest";
import { invoiceArithmetic } from "../invoice";

const bill = [
  "Juniper Signs",
  "Invoice 77",
  "Invoice date: 5 March 2026",
  "Payment terms: Net 14",
  "Due date: 12 March 2026",
  "Description Qty Rate Amount",
  "Shop sign 1 900.00 900.00",
  "Window decals 4 37.50 140.00",
  "Fitting 1 260.00 260.00",
  "Shop sign 1 900.00 900.00",
  "Subtotal 2,300.00",
  "VAT (20%) 440.00",
  "Total due 2,740.00",
].join("\n");

describe("a bill's sums, redone", () => {
  it("finds each planted mistake and keeps the corrected total's cents", () => {
    const note = invoiceArithmetic(bill) ?? "";
    expect(note).toContain(
      '"Window decals": 4 x 37.50 is 150.00, not 140.00 (10.00 less than it should be).'
    );
    expect(note).toContain('"Shop sign" is billed 2 times, 900.00 each.');
    expect(note).toContain(
      "The lines as billed add up to 2,200.00, not the stated subtotal of 2,300.00."
    );
    expect(note).toContain(
      "VAT at 20% of 2,300.00 is 460.00, but it says 440.00, which is 19.13%."
    );
    expect(note).toContain(
      "Net 14 from 5 Mar 2026 is 19 Mar 2026, not the stated due date of 12 Mar 2026."
    );
    expect(note).toContain(
      "lines 1,310.00, VAT at 20% 262.00, total 1,572.00, which is 1,168.00 less than the 2,740.00 it asks for."
    );
  });

  it("says the sums hold when they do, and stays out of what is not a bill", () => {
    expect(
      invoiceArithmetic(
        "Desc Qty Rate Amount\nA 2 10.50 21.00\nB 1 4.00 4.00\nSubtotal 25.00\nGST (10%) 2.50\nTotal 27.50"
      )
    ).toMatch(/add up as stated/u);
    expect(invoiceArithmetic("Dear Sam,\nThe rent is 2,450.00 a month.")).toBe(
      undefined
    );
  });
});
