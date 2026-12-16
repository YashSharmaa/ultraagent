/**
 * An invoice's figures, worked out in code from what the person said (MY-03; decisions MO5 and
 * MO6): each line's quantity times its rate, the taxable value, the tax in the market's own way
 * (CGST and SGST or UTGST inside one Indian state and IGST across states; Australia's GST at its
 * one rate, added or already in the price), the total, and the total in words. A model gives the
 * client, the lines and the rate it heard; it never gives a figure. The made file is then read
 * back by a parser that had no part in writing it, and every figure here must be on it.
 *
 * Nothing here decides anyone's tax: the rate is theirs, the place of supply is read from a GSTIN
 * or assumed and said, and what a GST invoice needs that they did not give is named, never made up
 * (section 9's red line). Pure.
 */
import type { InvoiceTax } from "../control-plane/money";
import { abnChecks } from "../commerce/last-mile";
import { moneyText } from "./model";
import type { MoneyCurrency } from "./model";

const gstinChars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A GSTIN's 15th character, from the other 14, by the GST network's mod-36 rule. */
export function gstinCheckChar(first14: string) {
  let total = 0;
  for (let index = 0; index < first14.length; index += 1) {
    const value =
      gstinChars.indexOf(first14.charAt(index)) * (index % 2 === 1 ? 2 : 1);
    total += Math.floor(value / 36) + (value % 36);
  }
  return gstinChars[(36 - (total % 36)) % 36] ?? "0";
}

/**
 * A GSTIN as written, upper-cased with its spaces out, when it has a GSTIN's shape (a state code,
 * a PAN, an entity number, `Z` and its check character) and its check character holds.
 */
export function readGstin(value: string) {
  const gstin = value.replaceAll(/\s/gu, "").toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/u.test(gstin))
    return undefined;
  if (gstinCheckChar(gstin.slice(0, 14)) !== gstin[14]) return undefined;
  return { gstin, stateCode: gstin.slice(0, 2) };
}

/** An ABN, as the ATO writes it ("51 824 753 556"), when its check digits hold. */
export function readAbn(value: string) {
  const digits = value.replaceAll(/[\s-]/gu, "");
  if (!/^\d{11}$/u.test(digits) || !abnChecks(digits)) return undefined;
  return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
}

interface InvoiceParty {
  readonly name: string;
  /** A GSTIN or an ABN, as they gave it. */
  readonly taxId?: string | undefined;
  /** An Indian state code, where they named the state and gave no GSTIN. */
  readonly stateCode?: string | undefined;
  readonly email?: string | undefined;
  readonly address?: readonly string[] | undefined;
}

export interface InvoiceLineAsk {
  readonly description: string;
  /** Hours, items or 1. Up to three decimals. */
  readonly quantity: number;
  /** One unit's price, before tax unless `pricesIncludeTax`. */
  readonly unitMinor: number;
  /** An HSN or SAC code, only where they gave one. */
  readonly code?: string | undefined;
}

export interface InvoiceAsk {
  readonly tax: InvoiceTax;
  readonly seller: InvoiceParty;
  readonly client: InvoiceParty;
  readonly lines: readonly InvoiceLineAsk[];
  /** The rate they said, in basis points: 1800 is 18%. Left out, the market's default. */
  readonly rateBp?: number | undefined;
  /** "including GST": the lines' prices already hold the tax (Australia's way, or theirs). */
  readonly pricesIncludeTax?: boolean | undefined;
}

export interface InvoiceLine {
  readonly description: string;
  readonly code?: string | undefined;
  readonly quantity: number;
  readonly unitMinor: number;
  readonly amountMinor: number;
}

export interface InvoiceTaxLine {
  /** "CGST 9%", "IGST 18%", "GST 10%". */
  readonly label: string;
  readonly rateBp: number;
  readonly amountMinor: number;
}

export interface InvoiceFigures {
  readonly kind: InvoiceTax["kind"];
  /** "Tax Invoice", "Tax invoice" or "Invoice". */
  readonly title: string;
  readonly currency: MoneyCurrency;
  /** Whether the seller is registered for the tax, so it may charge it. */
  readonly registered: boolean;
  /** What a tax id is called on the file, from the config: "GSTIN", "ABN" (XJ4). */
  readonly idLabel?: string | undefined;
  /** The seller's tax id as it goes on the file: a checked GSTIN, or a spaced ABN. */
  readonly sellerTaxId?: string | undefined;
  readonly clientTaxId?: string | undefined;
  readonly lines: readonly InvoiceLine[];
  /** The taxable value, before tax. */
  readonly subtotalMinor: number;
  readonly taxes: readonly InvoiceTaxLine[];
  readonly taxMinor: number;
  readonly totalMinor: number;
  /** India: "Karnataka (29)". */
  readonly placeOfSupply?: string | undefined;
  /** India: the total in words, as invoices there carry it. */
  readonly totalInWords?: string | undefined;
  /** What we took as true and said: "Northwind is in Karnataka, as you are". */
  readonly assumptions: readonly string[];
  /** What the file needs that they did not give, named: "your GSTIN", "a SAC code". */
  readonly missing: readonly string[];
}

/** Why an invoice could not be worked out at all. */
export type InvoiceRefusal =
  | { readonly refused: "rate_not_a_slab"; readonly rates: readonly number[] }
  | { readonly refused: "seller_tax_id_invalid"; readonly label: string }
  | { readonly refused: "client_tax_id_invalid"; readonly label: string }
  | { readonly refused: "no_lines" }
  | { readonly refused: "amount_too_large" };

/** More than this on one invoice is a typo, not an invoice we make in a chat. */
const mostMinor = 100_000_000_000;

/** "9%", "0.125%", "18%". */
function rateShown(rateBp: number) {
  const percent = rateBp / 100;
  return `${String(Number(percent.toFixed(3)))}%`;
}

/**
 * `amount × times ÷ over`, rounded half up to the paisa or the cent, in whole numbers (decision
 * XJ4): a float made 1.005 × ₹1.00 ₹1.00 and 9.822 × ₹31,217.50 a paisa short, so each figure is
 * worked out exactly, as `floor((2 × amount × times + over) ÷ (2 × over))`. Every input is whole.
 */
function shareHalfUp(amount: number, times: number, over: number) {
  const numerator = BigInt(amount) * BigInt(times);
  const denominator = BigInt(over);
  return Number((2n * numerator + denominator) / (2n * denominator));
}

/**
 * A line's amount: quantity times the unit price, to the paisa. The quantity has up to three
 * decimals, so it is taken in thousandths and multiplied whole.
 */
function lineAmount(line: InvoiceLineAsk) {
  return shareHalfUp(line.unitMinor, Math.round(line.quantity * 1000), 1000);
}

/**
 * The figures for an invoice, or why there are none. Every amount is whole minor units; a tax is
 * the taxable value times its rate, rounded half up once, so CGST and SGST are always equal.
 */
export function invoiceFigures(
  ask: InvoiceAsk
): InvoiceFigures | InvoiceRefusal {
  if (ask.lines.length === 0) return { refused: "no_lines" };
  const lines = ask.lines.map((line) => ({
    description: line.description,
    code: line.code,
    quantity: line.quantity,
    unitMinor: line.unitMinor,
    amountMinor: lineAmount(line),
  }));
  const linesMinor = lines.reduce((sum, line) => sum + line.amountMinor, 0);
  if (linesMinor > mostMinor) return { refused: "amount_too_large" };
  const { tax } = ask;
  if (tax.kind === "gst-india") {
    const rateBp = ask.rateBp ?? tax.defaultRateBp;
    if (!tax.ratesBp.includes(rateBp)) {
      return { refused: "rate_not_a_slab", rates: tax.ratesBp };
    }
    const seller =
      ask.seller.taxId === undefined ? undefined : readGstin(ask.seller.taxId);
    if (ask.seller.taxId !== undefined && seller === undefined) {
      return { refused: "seller_tax_id_invalid", label: tax.idLabel };
    }
    const client =
      ask.client.taxId === undefined ? undefined : readGstin(ask.client.taxId);
    if (ask.client.taxId !== undefined && client === undefined) {
      return { refused: "client_tax_id_invalid", label: tax.idLabel };
    }
    const assumptions: string[] = [];
    const missing: string[] = [];
    if (seller === undefined) {
      // No GSTIN, no GST: an unregistered supplier may not charge it.
      missing.push(`your ${tax.idLabel}`);
      return {
        kind: "gst-india",
        title: tax.titleUnregistered,
        currency: "INR",
        registered: false,
        idLabel: tax.idLabel,
        lines,
        subtotalMinor: linesMinor,
        taxes: [],
        taxMinor: 0,
        totalMinor: linesMinor,
        totalInWords: rupeesInWords(linesMinor),
        assumptions,
        missing,
      };
    }
    const supplyState =
      client?.stateCode ?? ask.client.stateCode ?? seller.stateCode;
    if (client === undefined && ask.client.stateCode === undefined) {
      assumptions.push(
        `${ask.client.name} is in ${stateName(tax, seller.stateCode)}, as you are`
      );
    }
    const supplyName = `${stateName(tax, supplyState)} (${supplyState})`;
    if (lines.some((line) => line.code === undefined)) {
      missing.push("a SAC or HSN code for each line");
    }
    const subtotalMinor = ask.pricesIncludeTax
      ? shareHalfUp(linesMinor, 10_000, 10_000 + rateBp)
      : linesMinor;
    let taxes: InvoiceTaxLine[];
    if (rateBp === 0) {
      taxes = [];
    } else if (supplyState === seller.stateCode) {
      const half = rateBp / 2;
      // Half the rate each, so a 0.25% slab's halves of 12.5 basis points are exact too.
      const each = shareHalfUp(subtotalMinor, rateBp, 20_000);
      const local = tax.states[supplyState]?.utgst === true ? "UTGST" : "SGST";
      taxes = [
        { label: `CGST ${rateShown(half)}`, rateBp: half, amountMinor: each },
        {
          label: `${local} ${rateShown(half)}`,
          rateBp: half,
          amountMinor: each,
        },
      ];
    } else {
      taxes = [
        {
          label: `IGST ${rateShown(rateBp)}`,
          rateBp,
          amountMinor: shareHalfUp(subtotalMinor, rateBp, 10_000),
        },
      ];
    }
    const taxMinor = taxes.reduce((sum, line) => sum + line.amountMinor, 0);
    const totalMinor = ask.pricesIncludeTax
      ? linesMinor
      : subtotalMinor + taxMinor;
    return {
      kind: "gst-india",
      title: tax.title,
      currency: "INR",
      registered: true,
      idLabel: tax.idLabel,
      sellerTaxId: seller.gstin,
      clientTaxId: client?.gstin,
      lines,
      // Prices that held the tax: the taxable value is what is left, and the tax closes the gap.
      subtotalMinor: ask.pricesIncludeTax
        ? totalMinor - taxMinor
        : subtotalMinor,
      taxes,
      taxMinor,
      totalMinor,
      placeOfSupply: supplyName,
      totalInWords: rupeesInWords(totalMinor),
      assumptions,
      missing,
    };
  }
  if (tax.kind === "gst-australia") {
    const seller =
      ask.seller.taxId === undefined ? undefined : readAbn(ask.seller.taxId);
    if (ask.seller.taxId !== undefined && seller === undefined) {
      return { refused: "seller_tax_id_invalid", label: tax.idLabel };
    }
    const client =
      ask.client.taxId === undefined ? undefined : readAbn(ask.client.taxId);
    if (ask.client.taxId !== undefined && client === undefined) {
      return { refused: "client_tax_id_invalid", label: tax.idLabel };
    }
    const missing: string[] = [];
    if (seller === undefined) {
      missing.push(`your ${tax.idLabel}`);
      return {
        kind: "gst-australia",
        title: tax.titleUnregistered,
        currency: "AUD",
        registered: false,
        idLabel: tax.idLabel,
        lines,
        subtotalMinor: linesMinor,
        taxes: [],
        taxMinor: 0,
        totalMinor: linesMinor,
        assumptions: [],
        missing,
      };
    }
    const rateBp = tax.rateBp;
    const taxMinor = ask.pricesIncludeTax
      ? shareHalfUp(linesMinor, rateBp, 10_000 + rateBp)
      : shareHalfUp(linesMinor, rateBp, 10_000);
    const totalMinor = ask.pricesIncludeTax
      ? linesMinor
      : linesMinor + taxMinor;
    return {
      kind: "gst-australia",
      title: tax.title,
      currency: "AUD",
      registered: true,
      idLabel: tax.idLabel,
      sellerTaxId: seller,
      clientTaxId: client,
      lines,
      subtotalMinor: totalMinor - taxMinor,
      taxes: [
        { label: `GST ${rateShown(rateBp)}`, rateBp, amountMinor: taxMinor },
      ],
      taxMinor,
      totalMinor,
      assumptions: [],
      missing,
    };
  }
  // A market with no invoice tax we know: a rate only where they gave one, said as theirs.
  const rateBp = ask.rateBp ?? 0;
  const currency = currencyOf(tax.currency);
  const taxMinor = shareHalfUp(linesMinor, rateBp, 10_000);
  return {
    kind: "none",
    title: tax.title,
    currency,
    registered: false,
    lines,
    subtotalMinor: linesMinor,
    taxes:
      rateBp === 0
        ? []
        : [
            {
              label: `Tax ${rateShown(rateBp)}`,
              rateBp,
              amountMinor: taxMinor,
            },
          ],
    taxMinor,
    totalMinor: linesMinor + taxMinor,
    assumptions: [],
    missing: [],
  };
}

function currencyOf(code: string): MoneyCurrency {
  switch (code) {
    case "INR":
    case "AUD":
    case "USD":
    case "CAD":
    case "EUR":
    case "GBP":
    case "SGD":
      return code;
    default:
      return "USD";
  }
}

function stateName(
  tax: Extract<InvoiceTax, { kind: "gst-india" }>,
  code: string
) {
  return tax.states[code]?.name ?? `state ${code}`;
}

const ones = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
] as const;
const tens = [
  "",
  "",
  "Twenty",
  "Thirty",
  "Forty",
  "Fifty",
  "Sixty",
  "Seventy",
  "Eighty",
  "Ninety",
] as const;

/** Under a hundred, in words. */
function belowHundred(value: number) {
  if (value < 20) return ones[value] ?? "";
  const ten = tens[Math.floor(value / 10)] ?? "";
  const one = ones[value % 10] ?? "";
  return one === "" ? ten : `${ten}-${one}`;
}

/** Under a thousand, in words. */
function belowThousand(value: number) {
  const hundreds = Math.floor(value / 100);
  const rest = value % 100;
  return [
    hundreds > 0 ? `${ones[hundreds] ?? ""} Hundred` : "",
    rest > 0 ? belowHundred(rest) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Whole rupees in the Indian way: crore, lakh, thousand, hundred. */
function indianWords(value: number): string {
  if (value === 0) return "Zero";
  const crore = Math.floor(value / 10_000_000);
  const lakh = Math.floor((value % 10_000_000) / 100_000);
  const thousand = Math.floor((value % 100_000) / 1000);
  const rest = value % 1000;
  return [
    crore > 0 ? `${indianWords(crore)} Crore` : "",
    lakh > 0 ? `${belowHundred(lakh)} Lakh` : "",
    thousand > 0 ? `${belowHundred(thousand)} Thousand` : "",
    rest > 0 ? belowThousand(rest) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** "Rupees Fifty-Three Thousand One Hundred Only", with its paise where it has any. */
export function rupeesInWords(minor: number) {
  const rupees = Math.floor(minor / 100);
  const paise = minor % 100;
  return `Rupees ${indianWords(rupees)}${paise > 0 ? ` and ${belowHundred(paise)} Paise` : ""} Only`;
}

/** The financial year an Indian invoice falls in, April to March: "2627" for 2026-27. */
function financialYear(day: string) {
  const [year = 0, month = 0] = day.split("-").map(Number);
  const start = month >= 4 ? year : year - 1;
  return `${String(start % 100).padStart(2, "0")}${String((start + 1) % 100).padStart(2, "0")}`;
}

/**
 * Their next invoice number: `INV-2627-0007` in India (16 characters at most, unique in a
 * financial year, rule 46(b)), `INV-0007` elsewhere.
 */
export function invoiceNumber(
  tax: InvoiceTax,
  sequence: number,
  issuedOn: string
) {
  const serial = String(sequence).padStart(4, "0");
  return tax.kind === "gst-india"
    ? `INV-${financialYear(issuedOn)}-${serial}`
    : `INV-${serial}`;
}

/**
 * An amount as an invoice prints it: "Rs. 53,100.00" in India (the PDF's own fonts have no rupee
 * sign, and "Rs." is how Indian invoices have long written it), "A$5,500.00" in Australia, always
 * with its paise or cents.
 */
export function invoiceMoney(minor: number, currency: MoneyCurrency) {
  const shown = moneyText(minor, currency, { cents: true });
  return currency === "INR" ? shown.replace("₹", "Rs. ") : shown;
}

/** What the read-back text does not hold, of what the invoice must say. Empty is a pass. */
export function missingFromReadBack(mustSay: readonly string[], text: string) {
  // Whitespace is the reader's, not the file's: a run of text can come back split or joined.
  const flat = text.replaceAll(/\s+/gu, "");
  return mustSay.filter(
    (words) => !flat.includes(words.replaceAll(/\s+/gu, ""))
  );
}

/** One cell's words, in order, however the reader split them across lines. */
function cellRead(words: string) {
  return words
    .trim()
    .split(/\s+/u)
    .map((word) => word.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`))
    .join(String.raw`\s*`);
}

/** A row's cells in order, with nothing but spaces or punctuation between them. */
function rowRead(cells: readonly string[]) {
  const shown = cells.filter((words) => words.trim() !== "").map(cellRead);
  return new RegExp(
    String.raw`(?<![\p{L}\p{N}])${shown.join(String.raw`[^\p{L}\p{N}]*`)}(?!\p{N})`,
    "u"
  );
}

/**
 * The rows the read-back does not hold, each as its cells in order, so each figure is checked on
 * its own row (decision MD3). A figure anywhere on the file let a row's amount drawn wrong go,
 * whenever the same figure stood elsewhere: in the rate beside it, or the taxable value under a
 * one-line invoice. The reader's whitespace may split a cell across lines. Empty is a pass.
 */
export function rowsMissingFromReadBack(
  rows: readonly (readonly string[])[],
  text: string
) {
  return rows
    .filter((row) => !rowRead(row).test(text))
    .map((row) => row.filter((words) => words.trim() !== "").join(" "));
}
