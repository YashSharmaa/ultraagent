/**
 * Indian bills, checked right (MM-INDIAN-BILLS, decision MD2): "Rs." and lakh grouping, each tax
 * on its own line at its own rate, a discount, a round-off, tax by line, prices that hold the tax,
 * whole rupees, and a rate misread off a photo put down to the reading. Each case is one the
 * review reproduced on main (R1 to R12, P2, P16, Q9) or our own invoice's read-back. Made-up bills.
 */
import { describe, expect, it } from "vitest";
import {
  billAbstainedNote,
  billArithmetic,
  invoiceArithmetic,
} from "../invoice";

/** India's GST slabs in force from 22 September 2025, in basis points (MO3). */
const slabs = [0, 25, 300, 500, 1800, 4000];

const lines = "Design 2 3,000.00 6,000.00\nPrint 1 4,000.00 4,000.00";

describe("Indian layouts a correct bill comes in add up", () => {
  it.each([
    [
      "CGST and SGST under a subtotal (R1)",
      `${lines}\nSubtotal 10,000.00\nCGST 9% 900.00\nSGST 9% 900.00\nTotal 11,800.00`,
    ],
    [
      "CGST and UTGST",
      `${lines}\nSubtotal 10,000.00\nCGST @ 2.5% 250.00\nUTGST @ 2.5% 250.00\nTotal 10,500.00`,
    ],
    [
      "a taxable value and IGST",
      `${lines}\nTaxable value 10,000.00\nIGST 18% 1,800.00\nTotal 11,800.00`,
    ],
    [
      "lakh grouping with Rs. (P2)",
      "Server 1 Rs. 1,20,000.00 Rs. 1,20,000.00\nSetup 1 Rs. 0.00 Rs. 0.00\nSubtotal Rs. 1,20,000.00\nGST 18% Rs. 21,600.00\nTotal Rs. 1,41,600.00",
    ],
    [
      "a discount by rate, signed",
      "A 2 500.00 1,000.00\nB 1 2,000.00 2,000.00\nSubtotal 3,000.00\nDiscount (10%) -300.00\nIGST 18% 486.00\nTotal 3,186.00",
    ],
    [
      "a fixed discount in brackets, then the taxable value",
      "A 2 500.00 1,000.00\nB 1 2,000.00 2,000.00\nSubtotal 3,000.00\nLess: Discount (250.00)\nTaxable value 2,750.00\nCGST @ 9% 247.50\nSGST @ 9% 247.50\nTotal 3,245.00",
    ],
    [
      "a discount before the subtotal",
      "A 2 500.00 1,000.00\nB 1 2,000.00 2,000.00\nDiscount 300.00\nSubtotal 2,700.00\nIGST 18% 486.00\nTotal 3,186.00",
    ],
    [
      "a signed round-off",
      "A 1 8,005.50 8,005.50\nB 1 2,000.00 2,000.00\nSubtotal 10,005.50\nCGST 9% 900.50\nSGST 9% 900.50\nRound off -0.50\nTotal 11,806.00",
    ],
    [
      "a round-off with no sign",
      "A 1 8,005.50 8,005.50\nB 1 2,000.00 2,000.00\nSubtotal 10,005.50\nCGST 9% 900.50\nSGST 9% 900.50\nRound Off (+/-) 0.50\nTotal 11,806.00",
    ],
    [
      "tax by line, with the table's total row",
      "Description HSN Qty Rate Taxable CGST% CGST SGST% SGST Total\nWidget 8471 2 500.00 1,000.00 9% 90.00 9% 90.00 1,180.00\nGadget 8517 1 2,000.00 2,000.00 9% 180.00 9% 180.00 2,360.00\nTotal 3,000.00 270.00 270.00 3,540.00\nTotal taxable value 3,000.00\nTotal CGST 270.00\nTotal SGST 270.00\nGrand Total 3,540.00",
    ],
    [
      "tax rounded line by line",
      "A 1 333.33 333.33\nB 1 333.33 333.33\nC 1 333.34 333.34\nD 1 0.27 0.27\nSubtotal 1,000.27\nIGST 18% 180.04\nTotal 1,180.31",
    ],
    [
      "a 2.5% half on whole rupees, a half-paisa tie each line",
      "A 1 1,001.00 1,001.00\nB 1 3.00 3.00\nSubtotal 1,004.00\nCGST 2.5% 25.11\nSGST 2.5% 25.11\nTotal 1,054.22",
    ],
    [
      "prices that include GST",
      "Consulting 1 Rs. 11,800.00 Rs. 11,800.00\nTaxable value Rs. 10,000.00\nCGST 9% Rs. 900.00\nSGST 9% Rs. 900.00\nTotal Rs. 11,800.00",
    ],
    [
      "whole rupees under a table header",
      "Description Qty Rate Amount\nPaper 3 Rs. 3,84,000 Rs. 11,52,000\nFitting 2 Rs. 9,86,000 Rs. 19,72,000\nSub Total Rs. 31,24,000\nCGST @ 9% Rs. 2,81,160\nSGST @ 9% Rs. 2,81,160\nGrand Total Rs. 36,86,320",
    ],
    [
      "a total before the tax, as the subtotal",
      `${lines}\nTotal 10,000.00\nCGST 9% 900.00\nSGST 9% 900.00\nGrand Total 11,800.00`,
    ],
  ])("%s", (_layout, text) => {
    const sums = billArithmetic(text);
    expect(sums?.outcome).toBe("checked");
    expect(sums?.differences).toBe(0);
    expect(sums?.note).toMatch(/add up as stated/u);
  });

  it("reads our own invoice as pdf.js gives it back, wrapped cells and all", () => {
    // A lakh figure too wide for its column comes back as "Rs." and the figure on lines of their own.
    const readBack = [
      "Tax Invoice INV-2627-0001",
      "GSTIN 27AAPFU0939F1ZV",
      "Place of supply Karnataka (29)",
      "Description SAC/HSN Qty Rate Amount",
      "Annual retainer for brand strategy, campaign",
      "planning and quarterly reviews",
      "998311 1 Rs.",
      "1,20,000.00",
      "Rs.",
      "1,20,000.00",
      "Travel 996411 2.5 Rs. 1,500.50 Rs. 3,751.25",
      "Taxable value Rs. 1,23,751.25",
      "IGST 18% Rs. 22,275.23",
      "Total Rs. 1,46,026.48",
      "Rupees One Lakh Forty-Six Thousand Twenty-Six and Forty-Eight Paise Only",
      "Pay by UPI",
      "Amount Rs. 1,46,026.48",
    ].join("\n");
    expect(invoiceArithmetic(readBack)).toBe(
      "Worked out in code from its lines: each of its 2 lines, the lines against the taxable value, IGST at 18% and the total add up as stated."
    );
    // The same invoice with its total ₹500 high: checked now, where every amount's "Rs." hid it (R11).
    expect(
      invoiceArithmetic(
        readBack.replace("Total Rs. 1,46,026.48", "Total Rs. 1,46,526.48")
      )
    ).toContain(
      "The taxable value plus IGST is 1,46,026.48, not the stated total of 1,46,526.48."
    );
  });

  it("names only the sums it ran", () => {
    expect(invoiceArithmetic(`${lines}\nTotal 10,000.00`)).toBe(
      "Worked out in code from its lines: each of its 2 lines and the total add up as stated."
    );
  });
});

describe("a wrong bill is caught where it went through before", () => {
  it("checks the total with no subtotal printed (R7, R9)", () => {
    expect(
      invoiceArithmetic(
        `${lines}\nTaxable value 10,000.00\nIGST 18% 1,800.00\nTotal 12,800.00`
      )
    ).toContain(
      "The taxable value plus IGST is 11,800.00, not the stated total of 12,800.00."
    );
    expect(invoiceArithmetic(`${lines}\nTotal 10,500.00`)).toContain(
      "The lines add up to 10,000.00, not the stated total of 10,500.00."
    );
  });

  it("checks CGST on its own, and corrects the total by the gap there is (SGST printed first)", () => {
    const note =
      invoiceArithmetic(
        `${lines}\nSubtotal 10,000.00\nSGST 9% 900.00\nCGST 9% 950.00\nTotal 11,850.00`
      ) ?? "";
    expect(note).toContain(
      "CGST at 9% of 10,000.00 is 900.00, but it says 950.00, which is 9.5%."
    );
    expect(note).not.toContain("The subtotal plus");
    expect(note).toContain(
      "total 11,800.00, which is 50.00 less than the 11,850.00 it asks for."
    );
  });

  it("finds a wrong line on a one-line invoice whose figures follow it", () => {
    const note =
      invoiceArithmetic(
        "Consulting 1 Rs. 12,000.00 Rs. 12,500.00\nTaxable value Rs. 12,500.00\nCGST 9% Rs. 1,125.00\nSGST 9% Rs. 1,125.00\nTotal Rs. 14,750.00"
      ) ?? "";
    expect(note).toContain(
      '"Consulting": 1 x 12,000.00 is 12,000.00, not 12,500.00 (500.00 more than it should be).'
    );
  });

  it("finds a line's own tax typed wrong on a bill that taxes by line", () => {
    const note =
      invoiceArithmetic(
        "Widget 8471 2 500.00 1,000.00 9% 95.00 9% 90.00 1,185.00\nGadget 8517 1 2,000.00 2,000.00 9% 180.00 9% 180.00 2,360.00\nTotal taxable value 3,000.00\nTotal CGST 275.00\nTotal SGST 270.00\nGrand Total 3,545.00"
      ) ?? "";
    expect(note).toContain(
      '"Widget": tax at 9% of 1,000.00 is 90.00, not 95.00.'
    );
  });
});

describe("a rate held to the GST slabs, on a photo's reading", () => {
  const misread =
    "A 1 1,000.00 1,000.00\nB 1 250.00 250.00\nSubtotal 1,250.00\nCGST 8% 112.50\nSGST 9% 112.50\nTotal 1,475.00";

  it("puts a rate that is no slab, on a figure that is one, down to the reading (Q9)", () => {
    const sums = billArithmetic(misread, { gstSlabsBp: slabs });
    expect(sums).toMatchObject({
      outcome: "checked",
      differences: 0,
      misread: 1,
    });
    expect(sums?.note).toContain(
      "CGST reads as 8%, which is no GST rate, while its 112.50 is 9% of 1,250.00: the rate was misread, and the figure holds."
    );
  });

  it("without the slabs, as a PDF's own words are, says what the bill prints", () => {
    expect(billArithmetic(misread)).toMatchObject({
      differences: 1,
      misread: 0,
    });
  });

  it("reports a figure that is no slab's at a printed slab as the bill's", () => {
    const sums = billArithmetic(
      "A 1 1,000.00 1,000.00\nB 1 250.00 250.00\nSubtotal 1,250.00\nCGST 9% 125.00\nSGST 9% 112.50\nTotal 1,487.50",
      { gstSlabsBp: slabs }
    );
    expect(sums?.note).toContain(
      "CGST at 9% of 1,250.00 is 112.50, but it says 125.00, which is 10%."
    );
    expect(sums?.misread).toBe(0);
  });

  it("asks when neither the printed rate nor the figure's is a slab", () => {
    expect(
      invoiceArithmetic(
        "A 1 1,000.00 1,000.00\nB 1 250.00 250.00\nSubtotal 1,250.00\nIGST 13% 200.00\nTotal 1,450.00",
        { gstSlabsBp: slabs }
      )
    ).toContain("so ask them which rate it prints: neither is a GST rate.");
  });
});

describe("what it does not read, it says it could not check", () => {
  it("abstains when a line in no layout it reads sits between the lines and a gap", () => {
    const sums = billArithmetic(
      `${lines}\nSubtotal 10,000.00\nFreight charges extra 250.00 as quoted\nIGST 18% 1,800.00\nTotal 12,050.00`
    );
    expect(sums).toMatchObject({ outcome: "abstained", differences: 0 });
    expect(sums?.note).toBe(billAbstainedNote);
  });

  it("abstains when most lines fail their own sums, which is a layout read wrong (R5)", () => {
    expect(
      billArithmetic(
        "Widget 2 540 540.00 1,000.00\nGadget 1 590 590.00 2,000.00\nThing 3 120 120.00 900.00\nSubtotal 3,900.00\nTotal 3,900.00"
      )?.outcome
    ).toBe("abstained");
  });

  it("stays out of a bill in whole figures with no table to anchor its lines", () => {
    expect(
      invoiceArithmetic("Ph 98765 43217 67890\nPin 560 001 2026\nTotal 4500")
    ).toBe(undefined);
  });
});
