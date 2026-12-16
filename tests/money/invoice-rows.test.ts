/**
 * Our invoice's read-back, held to each row (wave 9's last open note on requirement 6, decision
 * MD3). Every figure had to be somewhere on the made PDF; a row's amount drawn wrong then went out
 * whenever the same figure stood elsewhere on the page, as a one-line invoice's amount does in its
 * rate and its taxable value. Now each row must read back with its own cells, in order. Real PDFs
 * from our template, read back by pdf.js, which had no part in writing them. Made-up invoices.
 */
import { describe, expect, it } from "vitest";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import { moneyDesk } from "@config/money";
import {
  gstinCheckChar,
  invoiceFigures,
  missingFromReadBack,
  rowsMissingFromReadBack,
} from "@core/money/invoice";
import type { InvoiceLineAsk } from "@core/money/invoice";
import { invoiceSheet } from "@core/money/invoice-sheet";
import type { InvoiceSheet } from "@core/ports/invoice";

const port = createLocalDocumentsPort();
const ctl = { market: "in", signal: new AbortController().signal };

function gstin(state: string) {
  const first = `${state}AAPFU0939F1Z`;
  return `${first}${gstinCheckChar(first)}`;
}

function made(lines: readonly InvoiceLineAsk[], clientState?: string) {
  const tax = moneyDesk.invoiceTax.in;
  if (tax?.kind !== "gst-india") throw new Error("India's tax moved.");
  const figures = invoiceFigures({
    tax,
    seller: { name: "Asha Design Studio", taxId: gstin("27") },
    client:
      clientState === undefined
        ? { name: "Northwind" }
        : { name: "Northwind", taxId: gstin(clientState) },
    lines,
    rateBp: 1800,
  });
  if ("refused" in figures) throw new Error(figures.refused);
  return invoiceSheet({
    figures,
    number: "INV-2627-0007",
    issuedOn: "2026-11-11",
    dueOn: "2026-11-26",
    parties: {
      seller: { name: "Asha Design Studio" },
      client: { name: "Northwind" },
    },
    footer: tax.footer,
  });
}

async function readBack(sheet: InvoiceSheet) {
  const drawn = await port.renderInvoice?.(
    { sheet, author: "Testbot", createdAt: Date.parse("2026-11-11T10:00:00Z") },
    ctl
  );
  const back = await port.readBack(
    { format: "pdf", bytes: drawn?.bytes ?? new Uint8Array() },
    ctl
  );
  return back.text;
}

describe("an invoice read back row by row", () => {
  it("finds every row, a long description and a lakh figure wrapped in their columns", async () => {
    const { sheet, rows } = made(
      [
        {
          description:
            "Annual retainer for brand strategy, campaign planning and quarterly reviews across all regions",
          quantity: 1,
          unitMinor: 12_000_000,
          code: "998311",
        },
        {
          description: "Travel",
          quantity: 2.5,
          unitMinor: 150_050,
          code: "996411",
        },
      ],
      "29"
    );
    const text = await readBack(sheet);
    // The reader splits those cells over lines; each row still reads back whole and in order.
    expect(text).toContain("Rs.\n1,20,000.00");
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(rowsMissingFromReadBack(rows, text)).toEqual([]);
  });

  it("stops a row whose amount is drawn wrong, which every figure somewhere let through", async () => {
    const { sheet, mustSay, rows } = made([
      { description: "Consulting", quantity: 1, unitMinor: 1_200_000 },
    ]);
    const wrong = {
      ...sheet,
      rows: sheet.rows.map((row) =>
        row.map((cell, column) =>
          column === row.length - 1 ? "Rs. 1.00" : cell
        )
      ),
    };
    const text = await readBack(wrong);
    // "Rs. 12,000.00" is still on the page, as the rate and the taxable value: the old check passes.
    expect(missingFromReadBack(mustSay, text)).toEqual([]);
    expect(rowsMissingFromReadBack(rows, text)).toEqual([
      "1 Rs. 12,000.00 Rs. 12,000.00",
    ]);
  });

  it("holds a line to its figures, not its words, which the PDF's fonts may not draw", async () => {
    // Devanagari comes back as question marks; the line's figures still read back on their row.
    const { sheet, mustSay, rows } = made([
      { description: "सिलाई tailoring", quantity: 2, unitMinor: 50_000 },
      { description: "Café fit-out", quantity: 1, unitMinor: 1_250_000 },
    ]);
    const text = await readBack(sheet);
    expect(text).not.toContain("सिलाई");
    expect(missingFromReadBack(mustSay, text)).toEqual([]);
    expect(rowsMissingFromReadBack(rows, text)).toEqual([]);
  });

  it("stops two rows' figures drawn swapped, the taxable value's and CGST's", async () => {
    const { sheet, mustSay, rows } = made([
      { description: "Branding", quantity: 2, unitMinor: 2_250_000 },
      { description: "Fonts", quantity: 3, unitMinor: 411_523 },
    ]);
    const [taxable, cgst] = sheet.totals;
    if (taxable === undefined || cgst === undefined)
      throw new Error("No taxable value or CGST.");
    const swapped = sheet.totals.map(
      ([label, value], index): [string, string] =>
        index === 0
          ? [label, cgst[1]]
          : index === 1
            ? [label, taxable[1]]
            : [label, value]
    );
    const text = await readBack({ ...sheet, totals: swapped });
    // Both figures are still on the page, so every figure somewhere says nothing is wrong.
    expect(missingFromReadBack(mustSay, text)).toEqual([]);
    expect(rowsMissingFromReadBack(rows, text)).toEqual([
      `${taxable[0]} ${taxable[1]}`,
      `${cgst[0]} ${cgst[1]}`,
    ]);
    expect(rowsMissingFromReadBack(rows, await readBack(sheet))).toEqual([]);
  });
});
