/**
 * The arithmetic of a bill, redone in code before the model reads it (decisions FI17 and MD2):
 * each line's quantity times its rate, a line billed more than once, the lines against the
 * subtotal, a discount, each tax on its own line at its own printed rate (CGST, SGST, UTGST,
 * IGST, cess, GST, VAT and sales tax alike), a round-off, the total against all of them, and the
 * due date against the payment terms. Then the corrected figures, with each line redone and a
 * repeated line counted once, all in whole paise or cents, so a corrected total keeps them
 * (7,752.60, never 7,752). What it hands on is a short note of differences, to check against any
 * agreement or order, which may change what is right; it never says a bill is wrong on its own
 * say-so beyond the sums.
 *
 * It reads a bill the way Indian bills print one as well: "Rs." and "INR" before a figure, lakh
 * grouping (1,20,000.00), whole rupees on a bill that prints no paise, a discount, a round-off,
 * and tax by line. Rounding is settled before anything is blamed: a tax may be rounded once or
 * line by line, so a gap of up to half a paisa a line is rounding, never an error. It says which
 * sums it checked and no others. When a line with figures is in no layout it reads, or most
 * lines fail their own sums, it says the sums could not be redone rather than call a correct bill
 * wrong. Given the GST slabs in force, a tax whose printed rate is no slab while its figure is a
 * slab's is put down to the rate being misread, not to the bill (half-slabs for CGST, SGST and
 * UTGST). Pure.
 */

import { asUntrustedData } from "../safety/untrusted";

// Reading figures --------------------------------------------------------------

/** A number as printed, and what was printed around it. */
interface Printed {
  /** Its digits before the point, grouping taken out. */
  readonly whole: string;
  /** Its digits after the point, if any. */
  readonly fraction: string;
  /** Grouped as lakh and crore (1,20,000). */
  readonly lakh: boolean;
  /** Grouped at all (12,000 or 1,20,000). */
  readonly grouped: boolean;
  /** A minus sign or brackets. */
  readonly negative: boolean;
  /** A sign or brackets were printed, so its sign is the bill's own. */
  readonly signed: boolean;
  readonly percent: boolean;
  /** A currency mark before it, and whether the mark is the rupee's. */
  readonly marked: boolean;
  readonly rupee: boolean;
}

type Token =
  | { readonly kind: "number"; readonly value: Printed }
  | { readonly kind: "mark"; readonly rupee: boolean }
  | { readonly kind: "filler" }
  | { readonly kind: "word"; readonly text: string };

const markSource = String.raw`(?:(?:a|au|us|c|s|nz)?\$|rs\.?|inr|[₹€£])`;
const markOnly = new RegExp(`^${markSource}$`, "iu");
const rupeeMark = /^(?:rs\.?|inr|₹)$/iu;
const printedNumber = new RegExp(
  String.raw`^[(@=]*(?<mark>${markSource})?(?<sign>[-−+])?(?<markAfter>${markSource})?(?<digits>\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)(?<fraction>\.\d+)?(?<percent>%)?\)?(?:\/-)?[,;:]?$`,
  "iu"
);
const lakhGroups = /^\d{1,2}(?:,\d{2})+,\d{3}$/u;
const fillerWord = /^(?:@|x|×|\*|=|-|–|—|:)$/iu;
/** What a quantity is counted in, which may sit between it and its rate. */
const unitWord =
  /^(?:nos?\.?|pcs?\.?|kgs?|hrs?|hours?|units?|ea|each|sets?|days?|months?|mtrs?|ltrs?|sq\.?ft|box(?:es)?)$/iu;

function tokenOf(word: string): Token {
  if (markOnly.test(word)) return { kind: "mark", rupee: rupeeMark.test(word) };
  const read = printedNumber.exec(word);
  const digits = read?.groups?.digits;
  if (read?.groups && digits !== undefined) {
    const { mark, markAfter, sign, fraction = "", percent } = read.groups;
    const shownMark = mark ?? markAfter;
    return {
      kind: "number",
      value: {
        whole: digits.replaceAll(",", ""),
        fraction: fraction.slice(1),
        lakh: lakhGroups.test(digits),
        grouped: digits.includes(","),
        negative:
          sign === "-" ||
          sign === "−" ||
          (word.startsWith("(") && word.endsWith(")") && percent === undefined),
        signed: sign !== undefined || word.startsWith("("),
        percent: percent !== undefined,
        marked: shownMark !== undefined,
        rupee: shownMark !== undefined && rupeeMark.test(shownMark),
      },
    };
  }
  if (fillerWord.test(word)) return { kind: "filler" };
  return { kind: "word", text: word };
}

/** A line's words, with a currency mark standing alone carried onto the figure after it. */
function tokensOf(line: string): readonly Token[] {
  const tokens: Token[] = [];
  let mark: { readonly rupee: boolean } | undefined;
  for (const word of line.split(" ")) {
    const token = tokenOf(word);
    if (token.kind === "mark") {
      mark = { rupee: token.rupee };
      tokens.push(token);
      continue;
    }
    if (token.kind === "number" && mark !== undefined && !token.value.marked) {
      tokens.push({
        kind: "number",
        value: { ...token.value, marked: true, rupee: mark.rupee },
      });
    } else {
      tokens.push(token);
    }
    mark = undefined;
  }
  return tokens;
}

/** Whether a bill prints paise or cents anywhere, or only whole figures. */
type Mode = "paise" | "whole";

/** A figure of money as printed, in minor units (paise or cents). */
interface Money {
  readonly minor: number;
  /** Printed with its paise or cents. */
  readonly exact: boolean;
  readonly signed: boolean;
}

function moneyOf(value: Printed, mode: Mode): Money | undefined {
  if (value.percent) return undefined;
  const { whole, fraction } = value;
  const counts =
    fraction.length === 2 ||
    (fraction === "" && (mode === "whole" || value.marked || value.grouped));
  if (!counts || whole.length > 13) return undefined;
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return {
    minor: value.negative ? -minor : minor,
    exact: fraction.length === 2,
    signed: value.signed,
  };
}

/** A quantity in thousandths: 2.5 is 2,500. */
function thousandthsOf(value: Printed) {
  if (value.percent || value.negative || value.fraction.length > 3) {
    return undefined;
  }
  if (value.whole.length > 9) return undefined;
  return Number(value.whole) * 1000 + Number(value.fraction.padEnd(3, "0"));
}

/** A rate in millionths of the whole: 18% is 180,000 and 2.5% is 25,000. */
function millionthsOf(value: Printed) {
  if (!value.percent || value.negative || value.fraction.length > 4) {
    return undefined;
  }
  if (value.whole.length > 3) return undefined;
  return Number(value.whole) * 10_000 + Number(value.fraction.padEnd(4, "0"));
}

// Showing figures -------------------------------------------------------------

type Grouping = "western" | "indian";

/** A figure in minor units, rounded half up from thousandths of one where it has them. */
function shown(minor: number, grouping: Grouping) {
  return (Math.abs(minor) / 100).toLocaleString(
    grouping === "indian" ? "en-IN" : "en-US",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 }
  );
}

/** 18, 2.5, 8.875: a rate as a person writes it. */
function percentShown(millionths: number) {
  return String(millionths / 10_000);
}

/** `numerator ÷ denominator` to the nearest whole minor unit, halves up. */
function roundedHalfUp(numerator: bigint, denominator: bigint) {
  const negative = numerator < 0n;
  const size = negative ? -numerator : numerator;
  const rounded = (2n * size + denominator) / (2n * denominator);
  return Number(negative ? -rounded : rounded);
}

/** The exact tax on a base at a rate: base × rate ÷ 1,000,000, in minor units. */
function taxOn(base: number, millionths: number) {
  return roundedHalfUp(BigInt(base) * BigInt(millionths), 1_000_000n);
}

/**
 * Whether a tax figure is the base at the rate, once rounding is settled: rounded once it is
 * within half a unit, and rounded line by line within half a unit a line, so up to max(1, n/2)
 * units for n lines (MM-4), a unit being a paisa, or a rupee where the figure was printed whole.
 * One GST figure may be two halves folded together, each rounded, so it may be up to max(1, n).
 * A real error that small goes unsaid; one of a rupee or more never does on a bill in paise.
 */
function taxHolds(
  stated: Money,
  base: number,
  millionths: number,
  lineCount: number,
  folded = false
) {
  const unit = stated.exact ? 1n : 100n;
  const gap =
    BigInt(stated.minor) * 1_000_000n - BigInt(base) * BigInt(millionths);
  const size = gap < 0n ? -gap : gap;
  const halves = BigInt(
    folded ? Math.max(2, 2 * lineCount) : Math.max(2, lineCount)
  );
  return size <= halves * unit * 500_000n;
}

/** One line that may hold both halves of a GST: a GST, or a tax named no more closely. */
const mayFold: ReadonlySet<BillTaxKind> = new Set([
  "gst",
  "other",
  "service_tax",
]);

/** Quantity times rate, against the amount: any rounding to a whole unit holds. */
function lineHolds(quantity: number, rate: Money, amount: Money) {
  const unit = amount.exact ? 1n : 100n;
  const gap =
    BigInt(amount.minor) * 1000n - BigInt(quantity) * BigInt(rate.minor);
  return (gap < 0n ? -gap : gap) < unit * 1000n;
}

function lineAmount(quantity: number, rate: Money) {
  return roundedHalfUp(BigInt(quantity) * BigInt(rate.minor), 1000n);
}

function quantityShown(thousandths: number) {
  return String(thousandths / 1000);
}

// Dates ------------------------------------------------------------------------

const monthKeys = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

/** `3 November 2026`, `November 3, 2026` or `2026-11-03`, as a day count. */
function dayOf(words: string | undefined) {
  if (!words) return undefined;
  const iso = /(\d{4})-(\d{2})-(\d{2})/u.exec(words);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const dayFirst = /(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/iu.exec(words);
  const monthFirst = /([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/iu.exec(
    words
  );
  const [day, month, year] = dayFirst
    ? [dayFirst[1], dayFirst[2], dayFirst[3]]
    : monthFirst
      ? [monthFirst[2], monthFirst[1], monthFirst[3]]
      : [];
  const index = monthKeys.findIndex(
    (key) => key === (month ?? "").toLowerCase()
  );
  if (index === -1) return undefined;
  return Date.UTC(Number(year), index, Number(day));
}

function dayWords(ms: number) {
  const date = new Date(ms);
  const month = monthKeys[date.getUTCMonth()] ?? "";
  return `${String(date.getUTCDate())} ${month.charAt(0).toUpperCase()}${month.slice(1)} ${String(date.getUTCFullYear())}`;
}

// What each line is ------------------------------------------------------------

/** The kinds of tax a bill prints, each on its own line. */
export const billTaxKinds = [
  "cgst",
  "sgst",
  "utgst",
  "igst",
  "cess",
  "gst",
  "vat",
  "sales_tax",
  "service_tax",
  "other",
] as const;
export type BillTaxKind = (typeof billTaxKinds)[number];

/** Each half of a GST charged inside one state or territory: half the slab's rate. */
const halfRates: ReadonlySet<BillTaxKind> = new Set(["cgst", "sgst", "utgst"]);

interface Tax {
  readonly name: string;
  readonly kind: BillTaxKind;
  /** Charged under India's GST, so the slabs apply to its rate. */
  readonly indian: boolean;
  readonly rate?: number | undefined;
  readonly amount: Money;
}

interface Item {
  readonly description: string;
  readonly quantity?: number | undefined;
  readonly rate?: Money | undefined;
  /** What the line comes to before any tax on it. */
  readonly amount: Money;
  /** Tax printed on the line itself, with the line's own total. */
  readonly taxes: readonly { readonly rate: number; readonly amount: Money }[];
  readonly lineTotal?: Money | undefined;
}

type Role =
  | { readonly kind: "item"; readonly item: Item }
  | {
      readonly kind: "subtotal";
      readonly label: string;
      readonly amount: Money;
    }
  | {
      readonly kind: "discount";
      readonly rate?: number | undefined;
      readonly amount: Money;
    }
  | { readonly kind: "roundoff"; readonly amount: Money }
  | { readonly kind: "taxsum"; readonly of: string; readonly amount: Money }
  | { readonly kind: "tax"; readonly tax: Tax }
  | { readonly kind: "total"; readonly amount: Money }
  | { readonly kind: "columns"; readonly figures: readonly Money[] }
  | { readonly kind: "header" }
  | { readonly kind: "figure" }
  | { readonly kind: "text" };

const subtotalLabel =
  /^(?<label>sub[\s-]?total|(?:total\s+)?taxable\s+(?:value|amount)|(?:total\s+)?amount\s+before\s+tax(?:es)?|total\s+before\s+tax(?:es)?)\b/iu;
const discountLabel =
  /^(?:less\s*:?\s*)?(?:total\s+)?(?:(?:trade|cash|special|flat)\s+)?discount\b/iu;
const roundOffLabel = /^(?:round(?:ed|ing)?[\s-]*off|rounding)\b/iu;
const taxSumLabel =
  /^total\s+(?<of>tax|gst|cgst|sgst|utgst|igst|cess|vat)(?:\s+amount)?\b/iu;
const taxLabel =
  /^(?:add\s*:?\s*)?(?:output\s+)?(?<name>c\s?gst|s\s?gst|ut\s?gst|i\s?gst|(?:compensation\s+)?cess|gst|vat|hst|sales\s+tax|service\s+tax|tax)\b/iu;
const bothHalves = /^[\s+&/,]*(?:and\s+)?(?:s|ut)\s?gst\b/iu;
const notATotal =
  /^total\s+(?:qty|quantity|items?|units?|hours?|nos|pieces|weight|savings)\b/iu;
const totalLabel =
  /^(?:grand\s+total|total(?:\s+(?:due|amount|payable|value|invoice\s+(?:value|amount)))?|invoice\s+(?:total|value|amount)|amount\s+(?:due|payable)|balance\s+(?:due|payable)|net\s+payable|amount\s+to\s+pay)\b/iu;
const headerWords =
  /\b(?:description|item|items|particulars|product|service|details)\b.*\b(?:qty|quantity|hrs|hours|units?)\b.*\b(?:rate|price|amount|total)\b/iu;

/** A tax line's name, as said back, and its kind. */
type TaxName = Omit<Tax, "rate" | "amount">;

const taxNames: ReadonlyMap<string, TaxName> = new Map([
  ["cgst", { name: "CGST", kind: "cgst", indian: true }],
  ["sgst", { name: "SGST", kind: "sgst", indian: true }],
  ["utgst", { name: "UTGST", kind: "utgst", indian: true }],
  ["igst", { name: "IGST", kind: "igst", indian: true }],
  ["gst", { name: "GST", kind: "gst", indian: false }],
  ["vat", { name: "VAT", kind: "vat", indian: false }],
  ["hst", { name: "HST", kind: "other", indian: false }],
  ["salestax", { name: "Sales tax", kind: "sales_tax", indian: false }],
  ["servicetax", { name: "Service tax", kind: "service_tax", indian: false }],
]);

function taxNamed(name: string, rest: string): TaxName {
  const word = name.replaceAll(/\s+/gu, "").toLowerCase();
  if (word === "cgst" && bothHalves.test(rest)) {
    return { name: "CGST and SGST", kind: "gst", indian: true };
  }
  if (word.endsWith("cess"))
    return { name: "Cess", kind: "cess", indian: true };
  return taxNames.get(word) ?? { name: "Tax", kind: "other", indian: false };
}

/** The figures after a label: its rate if one is printed, and its money at the end. */
function afterLabel(tokens: readonly Token[], mode: Mode) {
  const money: Money[] = [];
  let rate: number | undefined;
  for (const token of tokens) {
    if (token.kind !== "number") continue;
    if (token.value.percent) {
      rate ??= millionthsOf(token.value);
      continue;
    }
    const figure = moneyOf(token.value, mode);
    if (figure !== undefined) money.push(figure);
  }
  const last = tokens.at(-1);
  const endsOnAFigure =
    last?.kind === "number" &&
    !last.value.percent &&
    moneyOf(last.value, mode) !== undefined;
  return { rate, money, endsOnAFigure };
}

/** A line's words, the figures at its end taken off: what the line is about. */
function itemOf(tokens: readonly Token[], mode: Mode): Item | undefined {
  let start = tokens.length;
  while (start > 0) {
    const token = tokens[start - 1];
    if (token === undefined) break;
    const before = tokens[start - 2];
    const numeric =
      token.kind === "number" ||
      token.kind === "mark" ||
      token.kind === "filler" ||
      (unitWord.test(token.text) && before?.kind === "number");
    if (!numeric) break;
    start -= 1;
  }
  const description = tokens
    .slice(0, start)
    .map((token) => (token.kind === "word" ? token.text : ""))
    .join(" ")
    .trim();
  if (!/\p{L}/u.test(description)) return undefined;
  const tail = tokens
    .slice(start)
    .flatMap((token) => (token.kind === "number" ? [token.value] : []));
  // Their document's words, shown to the model outside its frame, so made safe and short.
  const cleaned = asUntrustedData(description).slice(0, 80);
  const firstRate = tail.findIndex((value) => value.percent);
  if (firstRate !== -1) return taxedItemOf(cleaned, tail, firstRate, mode);
  const [quantityRead, rateRead, amountRead] = tail.slice(-3);
  if (
    tail.length < 3 ||
    quantityRead === undefined ||
    rateRead === undefined ||
    amountRead === undefined
  ) {
    return undefined;
  }
  // Quantity, rate and amount, the last three figures; an HSN or SAC code before them is the line's.
  const quantity = thousandthsOf(quantityRead);
  const rate = moneyOf(rateRead, mode);
  const amount = moneyOf(amountRead, mode);
  if (quantity === undefined || quantity === 0) return undefined;
  if (rate === undefined || amount === undefined) return undefined;
  return { description: cleaned, quantity, rate, amount, taxes: [] };
}

/**
 * A line with its own tax (an Indian tax invoice by line): quantity and rate if printed, the
 * taxable amount, each rate with its tax, and the line's total.
 */
function taxedItemOf(
  description: string,
  tail: readonly Printed[],
  firstRate: number,
  mode: Mode
): Item | undefined {
  const taxableRead = tail[firstRate - 1];
  const amount =
    taxableRead === undefined ? undefined : moneyOf(taxableRead, mode);
  if (amount === undefined) return undefined;
  const before = tail.slice(0, firstRate - 1);
  let quantity: number | undefined;
  let rate: Money | undefined;
  const quantityRead = before.at(-2);
  const rateRead = before.at(-1);
  if (quantityRead !== undefined && rateRead !== undefined) {
    quantity = thousandthsOf(quantityRead);
    rate = moneyOf(rateRead, mode);
    if (quantity === undefined || quantity === 0 || rate === undefined) {
      return undefined;
    }
  }
  const taxes: { rate: number; amount: Money }[] = [];
  let index = firstRate;
  while (index < tail.length) {
    const percentRead = tail[index];
    const taxRead = tail[index + 1];
    if (!percentRead?.percent || taxRead === undefined) break;
    const lineRate = millionthsOf(percentRead);
    const taxAmount = moneyOf(taxRead, mode);
    if (lineRate === undefined || taxAmount === undefined) return undefined;
    taxes.push({ rate: lineRate, amount: taxAmount });
    index += 2;
  }
  const rest = tail.slice(index);
  if (taxes.length === 0 || rest.length > 1) return undefined;
  const lineTotal = rest[0] === undefined ? undefined : moneyOf(rest[0], mode);
  if (lineTotal === undefined && rest.length === 1) return undefined;
  return { description, quantity, rate, amount, taxes, lineTotal };
}

function roleOf(tokens: readonly Token[], mode: Mode): Role {
  const line = tokens
    .map((token) => (token.kind === "word" ? token.text : "#"))
    .join(" ");
  const figures = afterLabel(tokens, mode);
  const one = figures.endsOnAFigure ? figures.money.at(-1) : undefined;
  const subtotal = subtotalLabel.exec(line);
  if (subtotal?.groups?.label !== undefined && one !== undefined) {
    return { kind: "subtotal", label: subtotal.groups.label, amount: one };
  }
  if (discountLabel.test(line) && one !== undefined) {
    return { kind: "discount", rate: figures.rate, amount: one };
  }
  if (roundOffLabel.test(line) && one !== undefined) {
    return { kind: "roundoff", amount: one };
  }
  const sum = taxSumLabel.exec(line);
  if (sum?.groups?.of !== undefined && one !== undefined) {
    return { kind: "taxsum", of: sum.groups.of.toLowerCase(), amount: one };
  }
  const taxed = taxLabel.exec(line);
  if (
    taxed?.groups?.name !== undefined &&
    one !== undefined &&
    figures.money.length <= 2
  ) {
    const named = taxNamed(
      taxed.groups.name,
      line.slice(taxed.index + taxed[0].length)
    );
    return {
      kind: "tax",
      tax: { ...named, rate: figures.rate, amount: one },
    };
  }
  if (!notATotal.test(line) && totalLabel.test(line)) {
    if (one !== undefined && figures.money.length === 1) {
      return { kind: "total", amount: one };
    }
    if (figures.money.length >= 2 && figures.endsOnAFigure) {
      return { kind: "columns", figures: figures.money };
    }
  }
  const item = itemOf(tokens, mode);
  if (item !== undefined) return { kind: "item", item };
  if (headerWords.test(line)) return { kind: "header" };
  if (one !== undefined && /\p{L}/u.test(line)) {
    return {
      kind: "item",
      item: {
        description: asUntrustedData(
          tokens
            .flatMap((token) => (token.kind === "word" ? [token.text] : []))
            .join(" ")
        ).slice(0, 80),
        amount: one,
        taxes: [],
      },
    };
  }
  return figures.money.length > 0 ? { kind: "figure" } : { kind: "text" };
}

/** The bill's lines, a figure wrapped onto the next line by its column joined back to its row. */
function linesOf(text: string) {
  const lines: Token[][] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replaceAll(/\s+/gu, " ").trim();
    if (line === "") continue;
    const tokens = tokensOf(line);
    const previous = lines.at(-1);
    const onlyMoney = tokens.every(
      (token) =>
        token.kind === "mark" ||
        (token.kind === "number" &&
          !token.value.percent &&
          (token.value.fraction.length === 2 ||
            token.value.grouped ||
            token.value.marked))
    );
    const last = previous?.at(-1);
    // A cell too narrow for "Rs. 1,20,000.00" comes back as "Rs." and the figure on lines of
    // their own, and a label's figure can sit on the line under it.
    const labelAbove =
      previous !== undefined &&
      !previous.some((token) => token.kind === "number") &&
      moneyLabel.test(wordsOf(previous));
    const continues =
      onlyMoney &&
      (last?.kind === "mark" || tokens[0]?.kind === "mark" || labelAbove);
    if (previous !== undefined && continues) previous.push(...tokens);
    else lines.push([...tokens]);
  }
  // A description too long for its column comes back on lines of its own, its figures on the
  // line after: those figures belong to the words just above them.
  const joined: Token[][] = [];
  for (const tokens of lines) {
    const previous = joined.at(-1);
    const figures = tokens.filter(
      (token) =>
        token.kind === "number" &&
        !token.value.percent &&
        (token.value.fraction.length === 2 ||
          token.value.grouped ||
          token.value.marked)
    ).length;
    const wordsAbove =
      previous !== undefined &&
      lettered(previous) &&
      !previous.some((token) => token.kind !== "word");
    if (
      previous !== undefined &&
      wordsAbove &&
      !lettered(tokens) &&
      figures >= 2
    ) {
      previous.push(...tokens);
    } else {
      joined.push(tokens);
    }
  }
  return joined;
}

function lettered(line: readonly Token[]) {
  return line.some(
    (token) => token.kind === "word" && /\p{L}/u.test(token.text)
  );
}

const moneyLabel =
  /^(?:sub|total|taxable|grand|amount|balance|discount|round|c\s?gst|s\s?gst|i\s?gst|ut\s?gst|gst|vat|tax|cess)/iu;

function wordsOf(tokens: readonly Token[]) {
  return tokens
    .flatMap((token) => (token.kind === "word" ? [token.text] : []))
    .join(" ");
}

/** "subtotal", "taxable value", "amount before tax": a subtotal's label as a sentence says it. */
function labelWords(label: string) {
  const words = label
    .toLowerCase()
    .replaceAll(/[\s-]+/gu, " ")
    .trim();
  if (/^sub ?total$/u.test(words)) return "subtotal";
  return words.replace(/^total /u, "");
}

// The sums ---------------------------------------------------------------------

export interface BillOptions {
  /**
   * The GST slabs in force, in basis points, from the market's money config (MO3). With them a
   * CGST, SGST, UTGST or IGST rate that is no slab, on a figure that is one, is put down to a
   * misread rate. Only a reading can misread, so the photo path passes them.
   */
  readonly gstSlabsBp?: readonly number[] | undefined;
}

export interface BillSums {
  /** `checked` when the sums ran; `abstained` when its lines are in no layout read here. */
  readonly outcome: "checked" | "abstained";
  /** How many differences it found. None is the all-clear. */
  readonly differences: number;
  /** Taxes whose printed rate reads as misread, the figure being a slab's. */
  readonly misread: number;
  readonly note: string;
  /**
   * The sum as one line of figures, written here from the same figures the note gives (OM-4): the
   * redone lines, discount and taxes to the corrected total, or the printed ones to the total when
   * they add up. Left out where the bill's shape has no plain sum to show.
   */
  readonly working?: string | undefined;
}

/** Most lines a working shows one by one; past this it says how many. */
const workingLines = 8;

/** Lines' amounts added up, as a person would write it: "460 + 140 + 150 = 750". */
function linesSum(
  amounts: readonly number[],
  money: (minor: number) => string
) {
  const sum = amounts.reduce((total, amount) => total + amount, 0);
  const terms =
    amounts.length <= workingLines
      ? amounts.map(money).join(" + ")
      : `${String(amounts.length)} lines`;
  return amounts.length === 1 ? money(sum) : `${terms} = ${money(sum)}`;
}

/** The fixed words for a bill whose sums could not be redone in code. */
export const billAbstainedNote =
  "Its sums could not be redone in code: some of its lines with figures are in a layout this check does not read, so nothing here says whether it adds up.";

interface Reading {
  readonly items: readonly Item[];
  readonly subtotal?:
    | { readonly label: string; readonly amount: Money }
    | undefined;
  readonly base?:
    | { readonly label: string; readonly amount: Money }
    | undefined;
  readonly discount?:
    | {
        readonly rate?: number | undefined;
        readonly amount: Money;
        /** Taken off before the subtotal was written. */
        readonly beforeSubtotal: boolean;
      }
    | undefined;
  readonly roundOff?: Money | undefined;
  readonly taxes: readonly Tax[];
  readonly taxSums: readonly { readonly of: string; readonly amount: Money }[];
  readonly columns?: readonly Money[] | undefined;
  readonly total?: Money | undefined;
  /** Lines with a figure, between the first line and the total, in no role. */
  readonly unread: number;
  readonly grouping: Grouping;
}

/**
 * Whether a document's text reads as a bill: a table of lines code can find (a header, or a line
 * with a quantity or a tax). Its sums may still be too few to check (KX4).
 */
export function readsAsBill(text: string): boolean {
  return readBill(text) !== undefined;
}

function readBill(text: string): Reading | undefined {
  const lines = linesOf(text);
  const decimals = lines.some((tokens) =>
    tokens.some(
      (token) =>
        token.kind === "number" &&
        !token.value.percent &&
        token.value.fraction.length === 2
    )
  );
  const mode: Mode = decimals ? "paise" : "whole";
  const roles = lines.map((tokens) => roleOf(tokens, mode));
  // Where the lines start: the table's own header, or the first line that reads as one.
  const header = roles.findIndex((role) => role.kind === "header");
  const firstItem = roles.findIndex(
    (role) => role.kind === "item" && role.item.quantity !== undefined
  );
  const firstTaxed = roles.findIndex(
    (role) => role.kind === "item" && role.item.taxes.length > 0
  );
  const firsts = [firstItem, firstTaxed].filter((index) => index !== -1);
  const start =
    header !== -1 && (firsts.length === 0 || header < Math.min(...firsts))
      ? header
      : firsts.length > 0
        ? Math.min(...firsts)
        : -1;
  if (start === -1) return undefined;
  // A bill printed in whole figures has to show where its table is: a header or a currency mark.
  if (
    mode === "whole" &&
    header === -1 &&
    !lines.some((tokens) =>
      tokens.some((token) => token.kind === "number" && token.value.marked)
    )
  ) {
    return undefined;
  }
  const rupees = lines.some((tokens) =>
    tokens.some(
      (token) =>
        (token.kind === "number" && (token.value.lakh || token.value.rupee)) ||
        (token.kind === "mark" && token.rupee)
    )
  );

  const items: Item[] = [];
  const taxes: Tax[] = [];
  const taxSums: { of: string; amount: Money }[] = [];
  let subtotal: { label: string; amount: Money } | undefined;
  let base: { label: string; amount: Money } | undefined;
  let discount:
    | { rate?: number | undefined; amount: Money; beforeSubtotal: boolean }
    | undefined;
  let roundOff: Money | undefined;
  let columns: readonly Money[] | undefined;
  let total: Money | undefined;
  let unread = 0;
  let pendingTotal: Money | undefined;
  let inTable = true;
  for (const role of roles.slice(start)) {
    if (role.kind === "item" && inTable) {
      items.push(role.item);
      continue;
    }
    if (role.kind === "header" || role.kind === "text") continue;
    if (role.kind === "item" || role.kind === "figure") {
      // A line with a figure after the table and before the total, in no role: freight, TCS.
      if (total === undefined) unread += 1;
      continue;
    }
    if (role.kind === "columns") {
      if (inTable) columns = role.figures;
      inTable = false;
      continue;
    }
    inTable = false;
    if (total !== undefined) continue;
    switch (role.kind) {
      case "subtotal": {
        const line = { label: labelWords(role.label), amount: role.amount };
        if (subtotal === undefined && pendingTotal === undefined) {
          subtotal = line;
        } else {
          base ??= line;
        }
        break;
      }
      case "discount": {
        discount ??= {
          rate: role.rate,
          amount: role.amount,
          beforeSubtotal: subtotal === undefined && pendingTotal === undefined,
        };
        break;
      }
      case "roundoff": {
        roundOff ??= role.amount;
        break;
      }
      case "taxsum": {
        taxSums.push({ of: role.of, amount: role.amount });
        break;
      }
      case "tax": {
        // A "Total" before any tax, with tax after it, was the subtotal all along.
        if (pendingTotal !== undefined && subtotal === undefined) {
          subtotal = { label: "subtotal", amount: pendingTotal };
          pendingTotal = undefined;
        }
        taxes.push(role.tax);
        break;
      }
      case "total": {
        if (taxes.length > 0 || pendingTotal !== undefined) {
          total = role.amount;
        } else {
          pendingTotal = role.amount;
        }
        break;
      }
    }
  }
  total ??= pendingTotal;
  return {
    items,
    subtotal,
    base,
    discount,
    roundOff,
    taxes,
    taxSums,
    columns,
    total,
    unread,
    grouping: rupees || taxes.some((tax) => tax.indian) ? "indian" : "western",
  };
}

interface Found {
  readonly words: string;
  /** A misread rate, said beside the sums and not counted against the bill. */
  readonly misread?: true;
}

/** What redoing a bill's sums found, as a note for the model, or undefined when it is not a bill. */
export function invoiceArithmetic(
  text: string,
  options: BillOptions = {}
): string | undefined {
  const sums = billArithmetic(text, options);
  // Where it found a difference, the redone sum as one line for the answer as written (OM-4), so
  // a PDF's bill shows its working as a photo's does. A bill that adds up says so as before.
  return sums?.working === undefined || sums.differences === 0
    ? sums?.note
    : `${sums.note}\nThe sum, to show them as written: ${sums.working}`;
}

/** The same, with what it found counted: differences, misread rates, or why it could not check. */
export function billArithmetic(
  text: string,
  options: BillOptions = {}
): BillSums | undefined {
  const bill = readBill(text);
  if (bill === undefined) return undefined;
  const { items, taxes, grouping } = bill;
  const money = (minor: number) => shown(minor, grouping);
  const checksItems = items.some((item) => item.quantity !== undefined);
  const enough =
    (items.length >= 2 &&
      (bill.subtotal !== undefined || bill.total !== undefined)) ||
    (items.length === 1 &&
      checksItems &&
      bill.total !== undefined &&
      (bill.subtotal !== undefined || taxes.length > 0));
  if (!enough) return undefined;

  const found: Found[] = [];
  const ran: string[] = [];
  const lineCount = items.length;

  // Each line: quantity times rate, and its own tax where it prints one.
  let held = 0;
  let measured = 0;
  for (const item of items) {
    let lineHeld = true;
    if (item.quantity !== undefined && item.rate !== undefined) {
      if (!lineHolds(item.quantity, item.rate, item.amount)) {
        lineHeld = false;
        const expected = lineAmount(item.quantity, item.rate);
        found.push({
          words: `${JSON.stringify(item.description)}: ${quantityShown(item.quantity)} x ${money(item.rate.minor)} is ${money(expected)}, not ${money(item.amount.minor)} (${money(Math.abs(expected - item.amount.minor))} ${expected > item.amount.minor ? "less" : "more"} than it should be).`,
        });
      }
    }
    for (const tax of item.taxes) {
      if (!taxHolds(tax.amount, item.amount.minor, tax.rate, 1)) {
        lineHeld = false;
        found.push({
          words: `${JSON.stringify(item.description)}: tax at ${percentShown(tax.rate)}% of ${money(item.amount.minor)} is ${money(taxOn(item.amount.minor, tax.rate))}, not ${money(tax.amount.minor)}.`,
        });
      }
    }
    if (item.lineTotal !== undefined) {
      const expected =
        item.amount.minor +
        item.taxes.reduce((sum, tax) => sum + tax.amount.minor, 0);
      if (expected !== item.lineTotal.minor) {
        lineHeld = false;
        found.push({
          words: `${JSON.stringify(item.description)}: ${money(item.amount.minor)} and its tax come to ${money(expected)}, not ${money(item.lineTotal.minor)}.`,
        });
      }
    }
    // A line with a quantity and rate, or its own tax, has sums of its own to hold.
    if (
      (item.quantity !== undefined && item.rate !== undefined) ||
      item.taxes.length > 0
    ) {
      measured += 1;
      if (lineHeld) held += 1;
    }
  }
  // A layout read wrong breaks most of its lines, by large factors; a vendor's mistake breaks
  // one. So when fewer than half of its lines hold, the reading is what is wrong (MM-3).
  if (measured >= 2 && held * 2 < measured) return abstained();
  if (measured > 0) {
    ran.push(
      measured < items.length
        ? `${String(measured)} of its ${String(items.length)} lines`
        : measured === 1
          ? "its line"
          : `each of its ${String(measured)} lines`
    );
  }

  const seen = new Map<string, number>();
  for (const item of items) {
    const key = `${item.description.toLowerCase()}|${String(item.amount.minor)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const [key, count] of seen) {
    if (count < 2) continue;
    const item = items.find(
      (candidate) =>
        `${candidate.description.toLowerCase()}|${String(candidate.amount.minor)}` ===
        key
    );
    if (item) {
      found.push({
        words: `${JSON.stringify(item.description)} is billed ${String(count)} times, ${money(item.amount.minor)} each.`,
      });
    }
  }

  // The lines against the subtotal, a discount before or after it, or prices that already hold
  // the tax: whichever reading breaks the fewest sums (Fellegi and Holt), the printed one on a tie.
  const billed = items.reduce((sum, item) => sum + item.amount.minor, 0);
  const discountSize = Math.abs(bill.discount?.amount.minor ?? 0);
  const subtotal = bill.subtotal?.amount.minor;
  const orders =
    bill.discount === undefined || subtotal === undefined
      ? [bill.discount?.beforeSubtotal ?? false]
      : [bill.discount.beforeSubtotal, !bill.discount.beforeSubtotal];
  const candidates = [
    ...orders.map((beforeSubtotal) => ({ beforeSubtotal, inclusive: false })),
    // "Including GST": the lines come to the total, and the taxable value is what is left.
    ...(subtotal !== undefined &&
    bill.total !== undefined &&
    bill.discount === undefined &&
    taxes.length > 0
      ? [{ beforeSubtotal: false, inclusive: true }]
      : []),
  ];
  const readings = candidates.map(({ beforeSubtotal, inclusive }) => {
    const linesTo = beforeSubtotal ? billed - discountSize : billed;
    const linesAgainst = inclusive ? bill.total?.minor : subtotal;
    const afterDiscount =
      subtotal === undefined
        ? billed - discountSize
        : beforeSubtotal || inclusive
          ? subtotal
          : subtotal - discountSize;
    const taxBase = bill.base?.amount.minor ?? afterDiscount;
    const breaks =
      (linesAgainst !== undefined && linesTo !== linesAgainst ? 1 : 0) +
      (bill.base !== undefined && afterDiscount !== bill.base.amount.minor
        ? 1
        : 0) +
      taxes.filter(
        (tax) =>
          tax.rate !== undefined &&
          !taxHolds(
            tax.amount,
            taxBase,
            tax.rate,
            lineCount,
            mayFold.has(tax.kind)
          )
      ).length +
      (bill.total !== undefined &&
      !totalHolds(bill, bill.base?.amount.minor ?? afterDiscount)
        ? 1
        : 0);
    return {
      beforeSubtotal,
      inclusive,
      linesTo,
      linesAgainst,
      afterDiscount,
      taxBase,
      breaks,
    };
  });
  const reading = readings.reduce((best, next) =>
    next.breaks < best.breaks ? next : best
  );
  if (reading.inclusive) {
    ran.push("the lines, tax in their prices, against the total");
    if (reading.linesTo !== reading.linesAgainst) {
      found.push({
        words: `The lines, with the tax in their prices, add up to ${money(billed)}, not the stated total of ${money(reading.linesAgainst ?? 0)}.`,
      });
    }
  } else if (bill.subtotal !== undefined) {
    ran.push(`the lines against the ${bill.subtotal.label}`);
    if (reading.linesTo !== bill.subtotal.amount.minor) {
      found.push({
        words: reading.beforeSubtotal
          ? `The lines as billed, less the discount, add up to ${money(reading.linesTo)}, not the stated ${bill.subtotal.label} of ${money(bill.subtotal.amount.minor)}.`
          : `The lines as billed add up to ${money(billed)}, not the stated ${bill.subtotal.label} of ${money(bill.subtotal.amount.minor)}.`,
      });
    }
  }
  if (bill.discount !== undefined) {
    const discountBase = reading.beforeSubtotal
      ? billed
      : (bill.subtotal?.amount.minor ?? billed);
    if (bill.discount.rate !== undefined) {
      ran.push(`the discount at ${percentShown(bill.discount.rate)}%`);
      if (
        !taxHolds(
          { ...bill.discount.amount, minor: discountSize },
          discountBase,
          bill.discount.rate,
          lineCount
        )
      ) {
        found.push({
          words: `The discount at ${percentShown(bill.discount.rate)}% of ${money(discountBase)} is ${money(taxOn(discountBase, bill.discount.rate))}, but it says ${money(discountSize)}.`,
        });
      }
    }
  }
  if (bill.base !== undefined) {
    ran.push(`the ${bill.base.label}`);
    if (reading.afterDiscount !== bill.base.amount.minor) {
      found.push({
        words: `The subtotal less the discount is ${money(reading.afterDiscount)}, not the stated ${bill.base.label} of ${money(bill.base.amount.minor)}.`,
      });
    }
  }

  // Each tax at its own printed rate, the rate held to the GST slabs where they are given.
  const taxBase = reading.taxBase;
  const checkedRates: string[] = [];
  const correctedRates = new Map<Tax, number>();
  const sameKindRates = new Map<string, Set<number>>();
  for (const tax of taxes) {
    if (tax.rate === undefined) continue;
    const rates = sameKindRates.get(tax.kind) ?? new Set<number>();
    rates.add(tax.rate);
    sameKindRates.set(tax.kind, rates);
  }
  for (const tax of taxes) {
    if (tax.rate === undefined) continue;
    // Two lines of one tax at different rates each tax a part of the bill no line names.
    if ((sameKindRates.get(tax.kind)?.size ?? 0) > 1) continue;
    correctedRates.set(tax, tax.rate);
    if (
      taxHolds(tax.amount, taxBase, tax.rate, lineCount, mayFold.has(tax.kind))
    ) {
      checkedRates.push(`${tax.name} at ${percentShown(tax.rate)}%`);
      continue;
    }
    const expected = taxOn(taxBase, tax.rate);
    const actual =
      taxBase === 0
        ? 0
        : Math.round((tax.amount.minor / taxBase) * 10_000) / 100;
    const mismatch = `${tax.name} at ${percentShown(tax.rate)}% of ${money(taxBase)} is ${money(expected)}, but it says ${money(tax.amount.minor)}, which is ${String(actual)}%`;
    const slabs = slabsFor(tax, options.gstSlabsBp);
    checkedRates.push(`${tax.name} at ${percentShown(tax.rate)}%`);
    if (slabs === undefined) {
      found.push({ words: `${mismatch}.` });
      continue;
    }
    const printedIsSlab = slabs.includes(tax.rate);
    const slab = slabs.find((rate) =>
      taxHolds(tax.amount, taxBase, rate, lineCount, mayFold.has(tax.kind))
    );
    if (!printedIsSlab && slab !== undefined) {
      correctedRates.set(tax, slab);
      checkedRates.splice(
        -1,
        1,
        `${tax.name}'s figure at ${percentShown(slab)}%`
      );
      found.push({
        misread: true,
        words: `${tax.name} reads as ${percentShown(tax.rate)}%, which is no GST rate, while its ${money(tax.amount.minor)} is ${percentShown(slab)}% of ${money(taxBase)}: the rate was misread, and the figure holds.`,
      });
    } else if (printedIsSlab && slab === undefined) {
      found.push({ words: `${mismatch}.` });
    } else {
      found.push({
        words: `${mismatch}, so ask them which rate it prints: ${slab === undefined ? "neither is a GST rate" : "both are GST rates"}.`,
      });
    }
  }
  ran.push(...checkedRates);
  for (const sum of bill.taxSums) {
    const summed =
      sum.of === "tax" || sum.of === "gst"
        ? taxes.length > 0
          ? taxes.reduce((total, tax) => total + tax.amount.minor, 0)
          : items.reduce(
              (total, item) =>
                total +
                item.taxes.reduce((line, tax) => line + tax.amount.minor, 0),
              0
            )
        : columnOfTax(items, sum.of, taxes);
    if (summed === undefined) continue;
    ran.push(`the ${sum.of === "tax" ? "tax" : sum.of.toUpperCase()} total`);
    if (summed !== sum.amount.minor) {
      found.push({
        words: `The ${sum.of === "tax" ? "tax" : sum.of.toUpperCase()} adds up to ${money(summed)}, not the stated ${money(sum.amount.minor)}.`,
      });
    }
  }
  if (bill.columns !== undefined) {
    const expected = columnSums(items);
    const figures = bill.columns.slice(-expected.length);
    const offset = expected.length - figures.length;
    ran.push("the table's total row");
    figures.forEach((figure, index) => {
      const sum = expected[index + offset];
      if (sum !== undefined && sum !== figure.minor) {
        found.push({
          words: `The table's total row says ${money(figure.minor)} where its lines add up to ${money(sum)}.`,
        });
      }
    });
  }

  // The total: the subtotal, less a discount, plus every tax, with any round-off.
  const totalFrom = bill.base?.amount.minor ?? reading.afterDiscount;
  if (bill.total !== undefined) {
    ran.push(
      bill.roundOff === undefined ? "the total" : "the total with its round-off"
    );
    if (!totalHolds(bill, totalFrom)) {
      const expected =
        totalFrom + taxesCharged(bill) + (bill.roundOff?.minor ?? 0);
      found.push({ words: totalWords(bill, expected, money) });
    }
  }

  const terms = /\bnet\s*(\d{1,3})\b/iu.exec(text);
  const issued = dayOf(/invoice date:?\s*([^\n]+)/iu.exec(text)?.[1]);
  const due = dayOf(/due date:?\s*([^\n]+)/iu.exec(text)?.[1]);
  if (terms?.[1] && issued !== undefined && due !== undefined) {
    ran.push(`the due date against net ${terms[1]}`);
    const expected = issued + Number(terms[1]) * 86_400_000;
    if (expected !== due) {
      found.push({
        words: `Net ${terms[1]} from ${dayWords(issued)} is ${dayWords(expected)}, not the stated due date of ${dayWords(due)}.`,
      });
    }
  }

  const differences = found.filter((finding) => finding.misread !== true);
  const misread = found.length - differences.length;
  // A line in no role, between the lines and the total, may be what any gap is: freight, TCS.
  if (differences.length > 0 && bill.unread > 0) return abstained();
  const said = found.filter((finding) => finding.misread === true);
  if (differences.length === 0) {
    // The printed sum, where it is a plain one: lines, each tax and any round-off to the total.
    const plain =
      bill.total !== undefined &&
      bill.discount === undefined &&
      bill.base === undefined &&
      !reading.inclusive;
    const roundOff =
      bill.total === undefined
        ? 0
        : bill.total.minor - billed - taxesCharged(bill);
    const taxed =
      taxes.length > 0
        ? taxes.map((tax) => `, + ${tax.name} ${money(tax.amount.minor)}`)
        : taxesCharged(bill) > 0
          ? [`, + tax ${money(taxesCharged(bill))}`]
          : [];
    return {
      outcome: "checked",
      differences: 0,
      misread,
      note: [
        `Worked out in code from its lines: ${listed(ran)} add up as stated.`,
        ...said.map((finding) => finding.words),
      ].join(" "),
      working:
        plain && items.length > 1
          ? `${linesSum(
              items.map((item) => item.amount.minor),
              money
            )}${
              taxed.length === 0 && roundOff === 0
                ? ""
                : `${taxed.join("")}${roundOff === 0 ? "" : `, ${roundOff > 0 ? "+" : "-"} ${money(Math.abs(roundOff))} round-off`} = ${money(bill.total.minor)}`
            }`
          : undefined,
    };
  }

  // Redone: each line at quantity x rate, a repeated line once, each tax at its rate.
  const counted = new Set<string>();
  const unique = items.filter((item) => {
    const key = `${item.description.toLowerCase()}|${String(item.amount.minor)}`;
    if (counted.has(key)) return false;
    counted.add(key);
    return true;
  });
  const redoneLine = (item: Item) =>
    item.quantity !== undefined && item.rate !== undefined
      ? lineAmount(item.quantity, item.rate)
      : item.amount.minor;
  const corrected = unique.reduce((sum, item) => sum + redoneLine(item), 0);
  const correctedDiscount =
    bill.discount === undefined
      ? 0
      : bill.discount.rate === undefined
        ? discountSize
        : taxOn(corrected, bill.discount.rate);
  const correctedBase = corrected - correctedDiscount;
  const redoneTaxes = taxes.map((tax) => {
    const rate = correctedRates.get(tax);
    return {
      tax,
      rate,
      amount:
        rate === undefined ? tax.amount.minor : taxOn(correctedBase, rate),
    };
  });
  // Tax printed by line, with no tax line under the table: each line's own, redone.
  const lineTax =
    taxes.length > 0
      ? 0
      : unique.reduce(
          (sum, item) =>
            sum +
            item.taxes.reduce(
              (line, tax) => line + taxOn(redoneLine(item), tax.rate),
              0
            ),
          0
        );
  const unrounded = reading.inclusive
    ? corrected
    : correctedBase +
      lineTax +
      redoneTaxes.reduce((sum, tax) => sum + tax.amount, 0);
  // A bill that rounds its total to the rupee is redone to the rupee too.
  const toTheRupee =
    bill.roundOff !== undefined &&
    bill.total !== undefined &&
    bill.total.minor % 100 === 0;
  const correctedTotal = toTheRupee
    ? Math.round(unrounded / 100) * 100
    : unrounded;
  const stated = bill.total?.minor ?? totalFrom + taxesCharged(bill);
  const gap = stated - correctedTotal;
  const taxWords = reading.inclusive
    ? " with the tax in their prices"
    : `${redoneTaxes
        .map(({ tax, rate, amount }) =>
          rate === undefined
            ? `, ${tax.name} ${money(amount)} as stated`
            : `, ${tax.name} at ${percentShown(rate)}% ${money(amount)}`
        )
        .join("")}${lineTax === 0 ? "" : `, tax by line ${money(lineTax)}`}`;
  const after = `${
    bill.discount === undefined
      ? ""
      : `, - ${money(correctedDiscount)} discount`
  }${
    reading.inclusive
      ? ""
      : redoneTaxes
          .map(
            ({ tax, rate, amount }) =>
              `, + ${tax.name}${rate === undefined ? "" : ` at ${percentShown(rate)}%`} ${money(amount)}`
          )
          .join("")
  }${lineTax === 0 ? "" : `, + tax by line ${money(lineTax)}`}${
    toTheRupee ? ", to the rupee" : ""
  }`;
  // The lines' own sum is the total where nothing is added or taken off.
  const working = `${linesSum(unique.map(redoneLine), money)}${
    after === "" && correctedTotal === corrected
      ? ""
      : `${after} = ${money(correctedTotal)}`
  }, against ${money(stated)} asked`;
  return {
    outcome: "checked",
    differences: differences.length,
    misread,
    working,
    note: [
      "Worked out in code from its lines, exact to the cent (say these figures with their cents):",
      ...found.map((finding) => `- ${finding.words}`),
      `- Redone, with each line at quantity x rate and a repeated line counted once: lines ${money(corrected)}${bill.discount === undefined ? "" : `, less the discount ${money(correctedDiscount)}`}${taxWords}, total ${money(correctedTotal)}${toTheRupee ? " to the rupee" : ""}, which is ${money(Math.abs(gap))} ${gap >= 0 ? "less" : "more"} than the ${money(stated)} it asks for. An agreement or order they send may change what each line should be.`,
    ].join("\n"),
  };

  function abstained(): BillSums {
    return {
      outcome: "abstained",
      differences: 0,
      misread: 0,
      note: billAbstainedNote,
    };
  }
}

/** The slabs a tax's rate is held to: half-slabs for each half of a GST, none for cess. */
function slabsFor(tax: Tax, slabsBp: readonly number[] | undefined) {
  if (slabsBp === undefined || !tax.indian || tax.kind === "cess") {
    return undefined;
  }
  return slabsBp.map((bp) => (halfRates.has(tax.kind) ? bp * 50 : bp * 100));
}

/** The tax a bill charges: its tax lines, or its lines' own tax where it prints none under them. */
function taxesCharged(bill: Reading) {
  if (bill.taxes.length > 0) {
    return bill.taxes.reduce((sum, tax) => sum + tax.amount.minor, 0);
  }
  return bill.items.reduce(
    (sum, item) =>
      sum + item.taxes.reduce((line, tax) => line + tax.amount.minor, 0),
    0
  );
}

/** The total against the subtotal, less a discount, plus every tax, with its round-off. */
function totalHolds(bill: Reading, from: number) {
  if (bill.total === undefined) return true;
  const before = from + taxesCharged(bill);
  const roundOff = bill.roundOff;
  if (roundOff === undefined) return before === bill.total.minor;
  // A round-off printed with no sign is taken either way.
  return roundOff.signed
    ? before + roundOff.minor === bill.total.minor
    : before + roundOff.minor === bill.total.minor ||
        before - roundOff.minor === bill.total.minor;
}

function totalWords(
  bill: Reading,
  expected: number,
  money: (minor: number) => string
) {
  const from =
    bill.base !== undefined
      ? `The ${bill.base.label}`
      : bill.subtotal === undefined
        ? "The lines"
        : `The ${bill.subtotal.label}`;
  const less =
    bill.discount !== undefined && bill.base === undefined
      ? " less the discount"
      : "";
  const names = [...new Set(bill.taxes.map((tax) => tax.name))];
  const byLine = bill.items.some((item) => item.taxes.length > 0);
  const plus =
    names.length > 0
      ? ` plus ${names.join(" and ")}`
      : byLine
        ? " plus the lines' tax"
        : "";
  const rounded =
    bill.roundOff === undefined
      ? ""
      : `, with its round-off of ${money(bill.roundOff.minor)},`;
  const verb =
    less === "" && plus === "" && rounded === "" && from === "The lines"
      ? " add up to"
      : " is";
  return `${from}${less}${plus}${rounded}${verb} ${money(expected)}, not the stated total of ${money(bill.total?.minor ?? 0)}.`;
}

/** One kind of tax summed down the lines that print it, matched by the summary's name. */
function columnOfTax(
  items: readonly Item[],
  of: string,
  taxes: readonly Tax[]
) {
  const taxed = items.filter((item) => item.taxes.length > 0);
  if (taxed.length === 0) {
    const named = taxes.filter((tax) => tax.kind === of);
    return named.length === 0
      ? undefined
      : named.reduce((sum, tax) => sum + tax.amount.minor, 0);
  }
  // Lines print CGST then SGST, or IGST alone: the summary's place is its order.
  const place = of === "sgst" || of === "utgst" ? 1 : 0;
  return taxed.reduce(
    (sum, item) => sum + (item.taxes[place]?.amount.minor ?? 0),
    0
  );
}

/** What a table's total row should say, column by column from the right. */
function columnSums(items: readonly Item[]) {
  const taxed = items.filter((item) => item.taxes.length > 0);
  if (taxed.length === 0) {
    return [items.reduce((sum, item) => sum + item.amount.minor, 0)];
  }
  const width = Math.max(...taxed.map((item) => item.taxes.length));
  return [
    taxed.reduce((sum, item) => sum + item.amount.minor, 0),
    ...Array.from({ length: width }, (_, place) =>
      taxed.reduce(
        (sum, item) => sum + (item.taxes[place]?.amount.minor ?? 0),
        0
      )
    ),
    ...(taxed.every((item) => item.lineTotal !== undefined)
      ? [taxed.reduce((sum, item) => sum + (item.lineTotal?.minor ?? 0), 0)]
      : []),
  ];
}

/** "a, b and c". */
function listed(parts: readonly string[]) {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`;
}
