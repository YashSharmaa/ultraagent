/**
 * A bill off a photo, each tax read as a kind from a closed list (MM-INDIAN-BILLS, decision MD2).
 * Under a free-text label, "CGST+SGST", "Service Tax" and "Output GST" fell off a word list and a
 * correct bill came back 360.00 short (P16). Made-up bills.
 */
import { describe, expect, it } from "vitest";
import { billArithmetic, invoiceArithmetic } from "../../documents/invoice";
import { billLinesSchema, billText, taxKindOf } from "../bills";

const lines = [
  { description: "Work", quantity: 1, rate: 1500, amount: 1500 },
  { description: "Parts", quantity: 1, rate: 500, amount: 500 },
];

describe("the one tax line a photo was read into, under the label it printed (P16)", () => {
  it.each([
    "GST",
    "Tax (GST)",
    "CGST+SGST",
    "Service Tax",
    "Output GST",
    "IGST @18%",
    "VAT",
    "GST 18%",
  ])("adds up under %j", (label) => {
    const bill = billLinesSchema.parse({
      lines,
      subtotal: 2000,
      tax: { label, percent: 18, amount: 360 },
      total: 2360,
    });
    expect(invoiceArithmetic(billText(bill))).toMatch(/add up as stated/u);
  });

  it("names the kind each label is", () => {
    expect(
      [
        "CGST+SGST",
        "CGST & SGST",
        "IGST @18%",
        "CGST",
        "SGST 9%",
        "UTGST",
        "Service Tax",
        "Output GST",
        "VAT",
        "Sales tax",
        "Compensation cess",
        "Luxury levy",
      ].map(taxKindOf)
    ).toEqual([
      "gst",
      "gst",
      "igst",
      "cgst",
      "sgst",
      "utgst",
      "service_tax",
      "gst",
      "vat",
      "sales_tax",
      "cess",
      "other",
    ]);
  });
});

describe("each tax on its own line, by kind", () => {
  it("checks CGST and SGST each at its half-rate, and both against the total", () => {
    const bill = billLinesSchema.parse({
      lines: [
        { description: "A", quantity: 1, rate: 8005.5, amount: 8005.5 },
        { description: "B", quantity: 1, rate: 2000, amount: 2000 },
      ],
      subtotal: 10_005.5,
      taxes: [
        { kind: "cgst", percent: 9, amount: 900.5 },
        { kind: "sgst", percent: 9, amount: 900.5 },
      ],
      total: 11_806.5,
    });
    // R12: given as one half, the total used to break whatever it said; folded, by a paisa.
    expect(billText(bill)).toContain("CGST 9% 900.50\nSGST 9% 900.50");
    expect(invoiceArithmetic(billText(bill))).toBe(
      "Worked out in code from its lines: each of its 2 lines, the lines against the subtotal, CGST at 9%, SGST at 9% and the total add up as stated."
    );
  });

  it("takes a discount, and a round-off read without its sign", () => {
    const bill = billLinesSchema.parse({
      lines,
      subtotal: 2000,
      discount: 200,
      taxes: [{ kind: "igst", percent: 18, amount: 324 }],
      total: 2124,
    });
    expect(billArithmetic(billText(bill))).toMatchObject({
      outcome: "checked",
      differences: 0,
    });
    const rounded = billLinesSchema.parse({
      lines: [
        { description: "Meal", quantity: 3, rate: 333.33, amount: 999.99 },
      ],
      subtotal: 999.99,
      taxes: [
        { kind: "cgst", percent: 2.5, amount: 25 },
        { kind: "sgst", percent: 2.5, amount: 25 },
      ],
      round_off: 0.01,
      total: 1050,
    });
    expect(billText(rounded)).toContain("Round off 0.01");
    expect(billArithmetic(billText(rounded))).toMatchObject({
      outcome: "checked",
      differences: 0,
    });
  });

  it("reads the older single tax when the typed list comes empty", () => {
    const bill = billLinesSchema.parse({
      lines,
      subtotal: 2000,
      taxes: [],
      tax: { label: "CGST+SGST", percent: 18, amount: 360 },
      total: 2360,
    });
    expect(billText(bill)).toContain("GST 18% 360.00");
    expect(billArithmetic(billText(bill))).toMatchObject({
      outcome: "checked",
      differences: 0,
    });
  });

  it("refuses a kind outside the list, and more than six taxes", () => {
    expect(
      billLinesSchema.safeParse({
        lines,
        taxes: [{ kind: "luxury", amount: 1 }],
      }).success
    ).toBe(false);
    expect(
      billLinesSchema.safeParse({
        lines,
        taxes: Array.from({ length: 7 }, () => ({ kind: "cess", amount: 1 })),
      }).success
    ).toBe(false);
  });

  it("puts a misread rate down to the reading when given the slabs", () => {
    const bill = billLinesSchema.parse({
      lines,
      subtotal: 2000,
      taxes: [
        { kind: "cgst", percent: 8, amount: 180 },
        { kind: "sgst", percent: 9, amount: 180 },
      ],
      total: 2360,
    });
    const sums = billArithmetic(billText(bill), {
      gstSlabsBp: [0, 25, 300, 500, 1800, 4000],
    });
    expect(sums).toMatchObject({
      outcome: "checked",
      differences: 0,
      misread: 1,
    });
  });
});
