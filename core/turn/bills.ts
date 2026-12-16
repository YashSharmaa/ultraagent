/**
 * A bill in a photo, with its sums redone in code (I-13, decision FI17). A PDF's words are read
 * and its arithmetic redone before any model sees it (`invoiceArithmetic`); a phone's photo of the
 * same bill reached the model as a picture, which added it up itself and kept a line billed twice:
 * $9,876.60 where the bill comes to $7,752.60. So the model reads the photo's lines into
 * `check_bill`, and code does the sums on exactly what it read, with the same rules. Each tax is
 * read as a kind from a closed list, so no label can drop one: "CGST+SGST", "Service Tax" and
 * "Output GST" used to fall off a word list, and a correct bill came back 360.00 short (MD2).
 * Pure.
 */
import { z } from "zod";
import { billTaxKinds } from "../documents/invoice";
import type { BillTaxKind } from "../documents/invoice";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";

/** A figure as printed on the bill, in its own currency's units: 1350 or 1350.00. */
const amountSchema = z.number().nonnegative().max(1_000_000_000);

export const billLinesSchema = z.object({
  // None at all is taken too: a bill that shows only a total is still one, and a call refused for
  // it left the model asking them to send the file again (the sim lane's PDF turns, 2026-11-11).
  lines: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(120),
        quantity: z.number().positive().max(1_000_000),
        rate: amountSchema,
        amount: amountSchema,
      })
    )
    .max(60),
  subtotal: amountSchema.optional(),
  discount: amountSchema.optional(),
  // Each tax on its own line: CGST and SGST are two, IGST one.
  taxes: z
    .array(
      z.object({
        kind: z.enum(billTaxKinds),
        percent: z.number().min(0).max(100).optional(),
        amount: amountSchema,
      })
    )
    .max(6)
    .optional(),
  // The one tax line this tool took before `taxes`, still taken.
  tax: z
    .object({
      label: z.string().trim().min(1).max(20).default("Tax"),
      percent: z.number().min(0).max(100).optional(),
      amount: amountSchema,
    })
    .optional(),
  round_off: z.number().min(-100).max(100).optional(),
  total: amountSchema.optional(),
  invoice_date: z.string().trim().max(40).optional(),
  terms: z.string().trim().max(40).optional(),
  due_date: z.string().trim().max(40).optional(),
});

export type BillLines = z.infer<typeof billLinesSchema>;

const figure = (value: number) => value.toFixed(2);

/** How each kind of tax is written, in the words the bill check reads. */
const kindWords: Readonly<Record<BillTaxKind, string>> = {
  cgst: "CGST",
  sgst: "SGST",
  utgst: "UTGST",
  igst: "IGST",
  cess: "Cess",
  gst: "GST",
  vat: "VAT",
  sales_tax: "Sales tax",
  service_tax: "Service tax",
  other: "Tax",
};

/** The kind an older single tax's printed label names. Both halves in one figure are GST. */
export function taxKindOf(label: string): BillTaxKind {
  const words = label.toLowerCase();
  const central = /\bc\s?gst\b/u.test(words);
  const state = /\b(?:s|ut)\s?gst\b/u.test(words);
  if (central && state) return "gst";
  if (/\bi\s?gst\b/u.test(words)) return "igst";
  if (central) return "cgst";
  if (/\bsgst\b/u.test(words)) return "sgst";
  if (/\but\s?gst\b/u.test(words)) return "utgst";
  if (/\bcess\b/u.test(words)) return "cess";
  if (/\bservice\b/u.test(words)) return "service_tax";
  if (/\bsales\b/u.test(words)) return "sales_tax";
  if (/\bvat\b/u.test(words)) return "vat";
  if (/\bgst\b/u.test(words)) return "gst";
  return "other";
}

/** The bill as the lines a printed one has, for the same arithmetic a PDF's words get. */
export function billText(bill: BillLines) {
  // The typed list where it holds any, else the older single tax, so an empty list drops none.
  const typed = bill.taxes ?? [];
  const taxes =
    typed.length > 0 || bill.tax === undefined
      ? typed
      : [
          {
            kind: taxKindOf(bill.tax.label),
            percent: bill.tax.percent,
            amount: bill.tax.amount,
          },
        ];
  const roundOff = bill.round_off;
  return [
    bill.invoice_date === undefined ? "" : `Invoice date: ${bill.invoice_date}`,
    bill.terms === undefined ? "" : `Terms: ${bill.terms}`,
    bill.due_date === undefined ? "" : `Due date: ${bill.due_date}`,
    ...bill.lines.map(
      (line) =>
        `${line.description.replaceAll(/\s+/gu, " ")} ${String(line.quantity)} ${figure(line.rate)} ${figure(line.amount)}`
    ),
    bill.subtotal === undefined ? "" : `Subtotal ${figure(bill.subtotal)}`,
    bill.discount === undefined ? "" : `Discount ${figure(bill.discount)}`,
    ...taxes.map(
      (tax) =>
        `${kindWords[tax.kind]}${tax.percent === undefined ? "" : ` ${String(tax.percent)}%`} ${figure(tax.amount)}`
    ),
    // A round-off read as positive may have lost its sign, so it is written without one.
    roundOff === undefined
      ? ""
      : `Round off ${roundOff < 0 ? "-" : ""}${figure(Math.abs(roundOff))}`,
    bill.total === undefined ? "" : `Total ${figure(bill.total)}`,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/** Words that ask about a bill's sums or whether to pay it. */
const aboutABill =
  /\b(?:invoice|bill|receipt|quote|statement|total|add(?:s)? up|overcharg\w*|charged|is (?:this|it|that) (?:right|correct)|anything wrong|before i pay|check (?:this|it))\b/iu;

export function asksAboutABill(words: string) {
  return aboutABill.test(words);
}

/**
 * A bill file with a question about its sums (MM-BILL-ASKED, decision TQ1): a photo, or a PDF that
 * goes to the model as its pages because it is a scan (`preparePdf` sends one with under 400
 * characters a page as the file itself), and words the pattern reads or a typed yes from the
 * question triage asks in any wording. The pattern matched 5 of 12 phrasings and only adds; code
 * does the sums (`check_bill`), never the model.
 */
export function billFileAsked(input: {
  readonly parts: readonly {
    readonly type: string;
    readonly mediaType?: string | undefined;
  }[];
  readonly words: string;
  readonly typed: boolean | undefined;
}) {
  const billFile = input.parts.some(
    ({ type, mediaType }) =>
      type === "file" &&
      mediaType !== undefined &&
      (mediaType.startsWith("image/") || mediaType === "application/pdf")
  );
  return billFile && (input.typed === true || asksAboutABill(input.words));
}

/**
 * The bill note a turn takes (F35, CBN4): none without a bill question; `note/bill.checked` where
 * code already redid the photo's sums from its words, as a PDF's are, so no second model call
 * reads the lines into `check_bill` (about 5 to 6 s of I-13's first bubble); otherwise
 * `note/bill.check`, for `check_bill`, which never adds a bill up itself (FI17, MM-BILL-ASKED).
 */
export function billNotesFor(
  prompts: RegistryView,
  input: {
    readonly asked: boolean;
    readonly checkedInCode: boolean | undefined;
  }
): readonly RegisteredText[] {
  if (!input.asked) return [];
  return [
    prompts.text(
      input.checkedInCode === true ? "note/bill.checked" : "note/bill.check"
    ),
  ];
}
