/**
 * An invoice laid out by the document port (wave 9, 9B; decision MO6). Every word and figure on it
 * is decided before it reaches an adapter (`core/money/invoice-sheet.ts`), so what the read-back
 * must find is exactly what was asked to be drawn; the adapter only places it on the page, with a
 * QR code drawn from the modules it is given. Nothing on it can run: no link, no form, no script.
 */
import { z } from "zod";

const words = z.string().max(300);
const short = z.string().trim().min(1).max(120);

export const invoiceSheetSchema = z.strictObject({
  /** "Tax Invoice", "Tax invoice" or "Invoice". */
  title: short,
  number: short,
  /** Label and value pairs under the title: the dates, the place of supply. */
  facts: z.array(z.tuple([short, words])).max(8),
  seller: z.strictObject({
    name: short,
    lines: z.array(words).max(8),
  }),
  client: z.strictObject({
    heading: short,
    name: short,
    lines: z.array(words).max(8),
  }),
  columns: z.array(short).min(2).max(6),
  /** Which columns are figures, drawn to the right. */
  numeric: z.array(z.boolean()).min(2).max(6),
  rows: z.array(z.array(words).min(2).max(6)).min(1).max(60),
  /** Label and value pairs under the lines: the taxable value, each tax, the total last. */
  totals: z
    .array(z.tuple([short, short]))
    .min(1)
    .max(8),
  /** The total in words, where the market writes it. */
  inWords: words.optional(),
  /** How to pay: their UPI ID, a bank's details, as they gave them; and a QR code to scan. */
  payment: z
    .strictObject({
      heading: short,
      lines: z.array(words).max(6),
      qr: z
        .strictObject({
          size: z.number().int().min(21).max(177),
          modules: z.array(z.array(z.boolean())),
          caption: words,
        })
        .optional(),
    })
    .optional(),
  footer: z.array(words).max(8),
});
export type InvoiceSheet = z.infer<typeof invoiceSheetSchema>;
