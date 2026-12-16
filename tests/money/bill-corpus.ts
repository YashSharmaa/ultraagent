/**
 * Made-up bills for the bill check (MM-INDIAN-BILLS, decision MD2): 9 layouts, 50 correct bills
 * and 50 with one planted error each, 900 in all. Every layout comes in whole-rupee and paise
 * variants, and a 5% bill inside one state is split into halves of 2.5%. Layout 2 is our own India
 * invoice: worked out by `invoiceFigures`, laid out by `invoiceSheet`, drawn by `renderInvoicePdf`
 * and read back by `createPdfChecker`, never typed by hand. Each bill also comes as a photo's
 * reading, each tax typed by its kind. Seeded, so every run makes the same bills.
 *
 * A planted error is one of five, ten bills of each in a layout: a line's amount, a tax, the
 * total, a line billed twice, or a printed rate one digit off. Where a vendor's software would
 * work figures out from the wrong one (the subtotal, the taxes, the total), they follow it, so
 * only the sum the error breaks can find it.
 */
import { renderInvoicePdf } from "@adapters/document/local-documents/invoice";
import { createPdfChecker } from "@adapters/media/local-media/pdf";
import { moneyDesk } from "@config/money";
import type { BillTaxKind } from "@core/documents/invoice";
import { gstinCheckChar, invoiceFigures } from "@core/money/invoice";
import type { InvoiceLineAsk } from "@core/money/invoice";
import { invoiceSheet } from "@core/money/invoice-sheet";
import type { InvoiceSheet } from "@core/ports/invoice";
import type { BillLines } from "@core/turn/bills";

const plantedKinds = ["line", "tax", "total", "twice", "rate"] as const;
type Planted = (typeof plantedKinds)[number];

export const layoutNames = [
  "CGST and SGST with a subtotal",
  "our own India invoice, drawn and read back",
  "a discount line",
  "a round-off line",
  "tax by line",
  "tax rounded line by line",
  "lakh grouping",
  "test 1's US layout",
  "a UK VAT invoice",
] as const;

export interface CorpusBill {
  /** 1 to 9, as `layoutNames` orders them. */
  readonly layout: number;
  readonly variant: "whole" | "paise";
  readonly planted?: Planted | undefined;
  /** For a planted rate: what it now prints, held to India's slabs for its kind. */
  readonly misprint?: "off a slab" | "on a slab" | "not GST" | undefined;
  /** The bill's words, as a PDF's text layer gives them. */
  readonly text: string;
  /** The same bill as a model reads it off a photo into `check_bill`. */
  readonly photo: BillLines;
}

/** India's GST config, with its slabs in force. */
function indianGst() {
  const india = moneyDesk.invoiceTax.in;
  if (india?.kind !== "gst-india") throw new Error("India's GST moved.");
  return india;
}

// Seeded choices ---------------------------------------------------------------

type Random = () => number;

function seeded(seed: number): Random {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const between = (random: Random, low: number, high: number) =>
  low + Math.floor(random() * (high - low + 1));

function oneOf<T>(random: Random, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("Nothing to choose from.");
  return item;
}

const things = [
  "Design work",
  "Printing",
  "Consulting",
  "Travel",
  "Server rack",
  "Fitting",
  "Annual support",
  "Paper rolls",
  "Website build",
  "Logo design",
  "Copywriting",
  "Photography",
  "Installation",
  "Spare parts",
  "Training",
  "Hosting",
  "Cabling",
  "Monitor stand",
  "Brand refresh",
  "Site survey",
  "Packaging",
  "Translation",
  "Editing",
  "Data entry",
] as const;

function descriptions(random: Random, count: number) {
  const pool: string[] = [...things];
  return Array.from({ length: count }, () => {
    const [taken] = pool.splice(Math.floor(random() * pool.length), 1);
    return taken ?? "Service";
  });
}

// Exact figures ----------------------------------------------------------------

function halfUp(numerator: bigint, denominator: bigint) {
  return Number((2n * numerator + denominator) / (2n * denominator));
}

/** A quantity in thousandths times a rate in paise, half up. */
const lineOf = (quantity: number, rate: number) =>
  halfUp(BigInt(quantity) * BigInt(rate), 1000n);

/** A base in paise at a rate in millionths, half up. */
const taxOf = (base: number, millionths: number) =>
  halfUp(BigInt(base) * BigInt(millionths), 1_000_000n);

// The bill, before it is printed -------------------------------------------------

interface LineTax {
  /** In millionths: 9% is 90,000. */
  readonly rate: number;
  readonly amount: number;
}

interface Line {
  readonly description: string;
  readonly code?: string | undefined;
  /** In thousandths. */
  readonly quantity: number;
  readonly rate: number;
  readonly amount: number;
  /** Tax on the line itself, for a bill that prints tax by line. */
  readonly taxes: readonly LineTax[];
}

interface Tax {
  readonly kind: BillTaxKind;
  readonly rate: number;
  /** What the bill prints, where a planted error changed it. */
  readonly printedRate: number;
  readonly amount: number;
}

interface Bill {
  readonly lines: readonly Line[];
  readonly subtotal: number;
  readonly discount?:
    | { readonly rate?: number; readonly amount: number }
    | undefined;
  readonly taxes: readonly Tax[];
  readonly roundOff?: number | undefined;
  readonly total: number;
}

/** How a bill splits its tax. */
type Split = "intra" | "territory" | "inter" | "single";

interface Plan {
  readonly split: Split;
  readonly singleKind: BillTaxKind;
  /** The full rate, in millionths. */
  readonly rate: number;
  readonly perLine: boolean;
  readonly discountRate?: number | undefined;
  readonly discountFixed?: number | undefined;
  readonly roundOff: boolean;
}

/** Each tax's kind and rate, in the order the bill prints them. */
function kindsOf(plan: Plan): readonly (readonly [BillTaxKind, number])[] {
  if (plan.split === "single") return [[plan.singleKind, plan.rate]];
  if (plan.split === "inter") return [["igst", plan.rate]];
  return [
    ["cgst", plan.rate / 2],
    [plan.split === "territory" ? "utgst" : "sgst", plan.rate / 2],
  ];
}

/** Every figure after the lines, worked out from them as a vendor's software does. */
function settle(lines: readonly Line[], plan: Plan): Bill {
  const subtotal = lines.reduce((sum, line) => sum + line.amount, 0);
  const discount =
    plan.discountRate !== undefined
      ? { rate: plan.discountRate, amount: taxOf(subtotal, plan.discountRate) }
      : plan.discountFixed !== undefined
        ? {
            amount: Math.min(
              plan.discountFixed,
              Math.floor(subtotal / 400) * 100
            ),
          }
        : undefined;
  const base = subtotal - (discount?.amount ?? 0);
  const lineTaxed = lines.some((line) => line.taxes.length > 0);
  const taxes = kindsOf(plan).map(([kind, rate], place): Tax => {
    const amount = lineTaxed
      ? lines.reduce((sum, line) => sum + (line.taxes[place]?.amount ?? 0), 0)
      : plan.perLine
        ? lines.reduce((sum, line) => sum + taxOf(line.amount, rate), 0)
        : taxOf(base, rate);
    return { kind, rate, printedRate: rate, amount };
  });
  const before = base + taxes.reduce((sum, tax) => sum + tax.amount, 0);
  if (!plan.roundOff)
    return { lines, subtotal, discount, taxes, total: before };
  const total = Math.round(before / 100) * 100;
  return { lines, subtotal, discount, taxes, roundOff: total - before, total };
}

/** Its own tax on a line, for a bill that prints tax by line. */
function withLineTaxes(line: Omit<Line, "taxes">, plan: Plan): Line {
  return {
    ...line,
    taxes: kindsOf(plan).map(([, rate]) => ({
      rate,
      amount: taxOf(line.amount, rate),
    })),
  };
}

// Planted errors ---------------------------------------------------------------

/** One digit of a figure's rupees, dollars or pounds changed, as a slip of the fingers does it. */
function slipped(random: Random, minor: number) {
  const whole = String(Math.floor(Math.abs(minor) / 100));
  const place = Math.floor(random() * whole.length);
  const digits = whole.split("");
  const old = Number(digits[place]);
  const lowest = place === 0 && whole.length > 1 ? 1 : 0;
  const choices = Array.from(
    { length: 10 - lowest },
    (_, index) => index + lowest
  ).filter((digit) => digit !== old);
  digits[place] = String(oneOf(random, choices));
  const changed = Number(digits.join("")) * 100 + (Math.abs(minor) % 100);
  return changed === minor ? minor + 100 : changed;
}

/** A rate's printed number with one digit changed: 9 to 8, 18 to 16, 2.5 to 3.5. */
function misprinted(random: Random, millionths: number) {
  const shown = String(millionths / 10_000);
  const places = shown
    .split("")
    .flatMap((character, index) => (character === "." ? [] : [index]));
  for (let tries = 0; tries < 20; tries += 1) {
    const place = oneOf(random, places);
    const digits = shown.split("");
    const old = digits[place];
    digits[place] = oneOf(
      random,
      "0123456789".split("").filter((digit) => digit !== old)
    );
    const rate = Math.round(Number(digits.join("")) * 10_000);
    if (rate > 0 && rate !== millionths && rate <= 1_000_000) return rate;
  }
  return millionths + 10_000;
}

/** A bill whose lines' own taxes changed, its summary and total worked out from them again. */
function resummed(bill: Bill, lines: readonly Line[]): Bill {
  const taxes = bill.taxes.map((tax, place) => ({
    ...tax,
    amount: lines.reduce(
      (sum, line) => sum + (line.taxes[place]?.amount ?? 0),
      0
    ),
  }));
  const moved =
    taxes.reduce((sum, tax) => sum + tax.amount, 0) -
    bill.taxes.reduce((sum, tax) => sum + tax.amount, 0);
  return { ...bill, lines, taxes, total: bill.total + moved };
}

function plant(random: Random, kind: Planted, bill: Bill, plan: Plan): Bill {
  const at = Math.floor(random() * bill.lines.length);
  if (kind === "line") {
    const lines = bill.lines.map((line, index) => {
      if (index !== at) return line;
      const typed = { ...line, amount: slipped(random, line.amount) };
      return line.taxes.length > 0 ? withLineTaxes(typed, plan) : typed;
    });
    return settle(lines, plan);
  }
  if (kind === "twice") {
    const line = bill.lines[at];
    return line === undefined ? bill : settle([...bill.lines, line], plan);
  }
  if (kind === "total") return { ...bill, total: slipped(random, bill.total) };
  if (kind === "tax") {
    if (bill.lines.some((line) => line.taxes.length > 0)) {
      // One line's tax typed wrong; its line total, the summary and the total follow it.
      return resummed(
        bill,
        bill.lines.map((line, index) =>
          index === at
            ? {
                ...line,
                taxes: line.taxes.map((tax, place) =>
                  place === 0
                    ? { ...tax, amount: slipped(random, tax.amount) }
                    : tax
                ),
              }
            : line
        )
      );
    }
    const place = Math.floor(random() * bill.taxes.length);
    const taxes = bill.taxes.map((tax, index) =>
      index === place ? { ...tax, amount: slipped(random, tax.amount) } : tax
    );
    const moved =
      taxes.reduce((sum, tax) => sum + tax.amount, 0) -
      bill.taxes.reduce((sum, tax) => sum + tax.amount, 0);
    return { ...bill, taxes, total: bill.total + moved };
  }
  const place = Math.floor(random() * bill.taxes.length);
  return {
    ...bill,
    taxes: bill.taxes.map((tax, index) =>
      index === place
        ? { ...tax, printedRate: misprinted(random, tax.rate) }
        : tax
    ),
  };
}

const halfKinds: ReadonlySet<BillTaxKind> = new Set(["cgst", "sgst", "utgst"]);

/** For a misprinted rate: whether it lands on India's slabs for its kind (half for each half). */
function misprintOf(
  kind: BillTaxKind,
  printedRate: number
): CorpusBill["misprint"] {
  const half = halfKinds.has(kind);
  if (!half && kind !== "igst") return "not GST";
  const onSlab = indianGst().ratesBp.some(
    (bp) => (half ? bp * 50 : bp * 100) === printedRate
  );
  return onSlab ? "on a slab" : "off a slab";
}

// Printing ---------------------------------------------------------------------

interface Style {
  readonly mark: string;
  readonly grouping: "indian" | "western";
  /** Whole figures, printed with no decimals at all. */
  readonly whole: boolean;
}

function printed(minor: number, style: Style) {
  const digits = (Math.abs(minor) / 100).toLocaleString(
    style.grouping === "indian" ? "en-IN" : "en-US",
    style.whole
      ? { maximumFractionDigits: 0 }
      : { minimumFractionDigits: 2, maximumFractionDigits: 2 }
  );
  return `${minor < 0 ? "-" : ""}${style.mark}${digits}`;
}

const percent = (millionths: number) => `${String(millionths / 10_000)}%`;
const quantity = (thousandths: number) => String(thousandths / 1000);

const taxNames: Readonly<Record<BillTaxKind, string>> = {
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

function itemLines(bill: Bill, style: Style) {
  return bill.lines.map((line) =>
    [
      line.description,
      quantity(line.quantity),
      printed(line.rate, style),
      printed(line.amount, style),
    ].join(" ")
  );
}

function taxLines(bill: Bill, style: Style, form: "at" | "plain" | "brackets") {
  return bill.taxes.map((tax) => {
    const rate = percent(tax.printedRate);
    const shownRate =
      form === "at" ? `@ ${rate}` : form === "brackets" ? `(${rate})` : rate;
    return `${taxNames[tax.kind]} ${shownRate} ${printed(tax.amount, style)}`;
  });
}

function indianHeader(random: Random) {
  return [
    oneOf(random, [
      "Shree Ganesh Traders",
      "Asha Design Studio",
      "Kaveri Print House",
      "Nilgiri Systems",
    ]),
    `GSTIN 29AAPFU${String(between(random, 1000, 9999))}F1Z5`,
    "Tax Invoice",
    `Invoice No: ${String(between(random, 100, 999))}/2026-27`,
    `Date: ${String(between(random, 1, 28))} Oct 2026`,
    "Bill to: Northwind Retail",
  ];
}

const indianFooter = [
  "Amount in words: as above",
  "Bank: HDFC Bank, A/c 50200012345678, IFSC HDFC0001234",
  "This is a computer generated invoice.",
];

// The layouts ------------------------------------------------------------------

type Variant = CorpusBill["variant"];

interface Made {
  readonly bill: Bill;
  readonly plan: Plan;
  readonly print: (bill: Bill) => string;
}

/** A slab, weighted as bills carry them: mostly 18%, then 5%, a few 40% and 3%. */
const indianRate = (random: Random) =>
  oneOf(random, [180_000, 180_000, 180_000, 50_000, 50_000, 400_000, 30_000]);

const indianSplit = (random: Random) =>
  oneOf<Split>(random, ["intra", "intra", "intra", "inter", "territory"]);

function linesFor(
  random: Random,
  variant: Variant,
  count: number,
  scale: { readonly low: number; readonly high: number },
  fractions = false
): Line[] {
  return descriptions(random, count).map((description) => {
    const whole = variant === "whole";
    const quantityThousandths =
      !whole && fractions && random() < 0.3
        ? between(random, 1, 8) * 1000 + 500
        : between(random, 1, 12) * 1000;
    const rate = whole
      ? between(random, scale.low, scale.high) * 100
      : between(random, scale.low * 100, scale.high * 100);
    return {
      description,
      code: String(oneOf(random, [8471, 8517, 998311, 998361, 4901, 9403])),
      quantity: quantityThousandths,
      rate,
      amount: lineOf(quantityThousandths, rate),
      taxes: [],
    };
  });
}

function layoutOne(random: Random, variant: Variant): Made {
  const plan: Plan = {
    split: oneOf<Split>(random, ["intra", "intra", "territory"]),
    singleKind: "gst",
    rate: indianRate(random),
    perLine: false,
    roundOff: false,
  };
  const lines = linesFor(
    random,
    variant,
    between(random, 2, 6),
    { low: 50, high: 20_000 },
    true
  );
  const style: Style = {
    mark: oneOf(random, ["", "₹"]),
    grouping: "indian",
    whole: false,
  };
  const form = oneOf(random, ["at", "plain"] as const);
  const header = indianHeader(random);
  return {
    bill: settle(lines, plan),
    plan,
    print: (bill) =>
      [
        ...header,
        "Description Qty Rate Amount",
        ...itemLines(bill, style),
        `Subtotal ${printed(bill.subtotal, style)}`,
        ...taxLines(bill, style, form),
        `Total ${printed(bill.total, style)}`,
        ...indianFooter,
      ].join("\n"),
  };
}

function layoutThree(random: Random, variant: Variant): Made {
  const byRate = random() < 0.6;
  const plan: Plan = {
    split: indianSplit(random),
    singleKind: "gst",
    rate: indianRate(random),
    perLine: false,
    roundOff: false,
    ...(byRate
      ? { discountRate: oneOf(random, [50_000, 100_000, 150_000]) }
      : { discountFixed: oneOf(random, [10_000, 25_000, 50_000]) }),
  };
  const lines = linesFor(random, variant, between(random, 2, 5), {
    low: 200,
    high: 15_000,
  });
  const style: Style = { mark: "", grouping: "indian", whole: false };
  const taxable = random() < 0.5;
  const sign = oneOf(random, ["-", "()", ""] as const);
  const header = indianHeader(random);
  return {
    bill: settle(lines, plan),
    plan,
    print: (bill) => {
      const size = printed(bill.discount?.amount ?? 0, style);
      const amount =
        sign === "-" ? `-${size}` : sign === "()" ? `(${size})` : size;
      const label =
        bill.discount?.rate === undefined
          ? "Less: Discount"
          : `Discount (${percent(bill.discount.rate)})`;
      return [
        ...header,
        "Description Qty Rate Amount",
        ...itemLines(bill, style),
        `Subtotal ${printed(bill.subtotal, style)}`,
        `${label} ${amount}`,
        ...(taxable
          ? [
              `Taxable value ${printed(bill.subtotal - (bill.discount?.amount ?? 0), style)}`,
            ]
          : []),
        ...taxLines(bill, style, "at"),
        `Total ${printed(bill.total, style)}`,
        ...indianFooter,
      ].join("\n");
    },
  };
}

function layoutFour(random: Random, variant: Variant): Made {
  const plan: Plan = {
    split: indianSplit(random),
    singleKind: "gst",
    rate: indianRate(random),
    perLine: false,
    roundOff: true,
  };
  const lines = linesFor(
    random,
    variant,
    between(random, 2, 6),
    { low: 30, high: 9_000 },
    true
  );
  const style: Style = {
    mark: oneOf(random, ["", "Rs. "]),
    grouping: "indian",
    whole: false,
  };
  const signed = random() < 0.8;
  const label = oneOf(random, [
    "Round off",
    "Round Off",
    "Rounding off",
    "Round-off",
  ]);
  const header = indianHeader(random);
  return {
    bill: settle(lines, plan),
    plan,
    print: (bill) => {
      const roundOff = bill.roundOff ?? 0;
      const size = printed(Math.abs(roundOff), { ...style, mark: "" });
      const shown = signed ? `${roundOff < 0 ? "-" : "+"}${size}` : size;
      return [
        ...header,
        "Description Qty Rate Amount",
        ...itemLines(bill, style),
        `Subtotal ${printed(bill.subtotal, style)}`,
        ...taxLines(bill, style, "at"),
        `${label} ${shown}`,
        `Total ${printed(bill.total, style)}`,
        ...indianFooter,
      ].join("\n");
    },
  };
}

function layoutFive(random: Random, variant: Variant): Made {
  const plan: Plan = {
    split: oneOf<Split>(random, ["intra", "intra", "inter"]),
    singleKind: "gst",
    rate: indianRate(random),
    perLine: false,
    roundOff: false,
  };
  const lines = linesFor(random, variant, between(random, 2, 6), {
    low: 100,
    high: 12_000,
  }).map((line) => withLineTaxes(line, plan));
  const style: Style = { mark: "", grouping: "indian", whole: false };
  const totalRow = random() < 0.5;
  const taxTotal = random() < 0.5;
  const header = indianHeader(random);
  return {
    bill: settle(lines, plan),
    plan,
    print: (bill) => {
      const halves = plan.split !== "inter";
      const rows = bill.lines.map((line) =>
        [
          line.description,
          line.code ?? "",
          quantity(line.quantity),
          printed(line.rate, style),
          printed(line.amount, style),
          ...line.taxes.flatMap((tax) => [
            percent(tax.rate),
            printed(tax.amount, style),
          ]),
          printed(
            line.amount + line.taxes.reduce((sum, tax) => sum + tax.amount, 0),
            style
          ),
        ].join(" ")
      );
      return [
        ...header,
        halves
          ? "Description HSN Qty Rate Taxable CGST% CGST SGST% SGST Total"
          : "Description HSN Qty Rate Taxable IGST% IGST Total",
        ...rows,
        ...(totalRow
          ? [
              `Total ${[
                printed(bill.subtotal, style),
                ...bill.taxes.map((tax) => printed(tax.amount, style)),
                printed(bill.total, style),
              ].join(" ")}`,
            ]
          : []),
        `Total taxable value ${printed(bill.subtotal, style)}`,
        ...taxLines(bill, style, "at"),
        ...(taxTotal
          ? [
              `Total tax ${printed(
                bill.taxes.reduce((sum, tax) => sum + tax.amount, 0),
                style
              )}`,
            ]
          : []),
        `Grand Total ${printed(bill.total, style)}`,
        ...indianFooter,
      ].join("\n");
    },
  };
}

function layoutSix(random: Random, variant: Variant): Made {
  // Whole rupees at 5% inside a state: every odd rupee's 2.5% is a half-paisa tie.
  const whole = variant === "whole";
  const plan: Plan = {
    split: whole ? "intra" : indianSplit(random),
    singleKind: "gst",
    rate: whole ? 50_000 : indianRate(random),
    perLine: true,
    roundOff: false,
  };
  const lines = linesFor(random, variant, between(random, 5, 12), {
    low: 11,
    high: 4_000,
  });
  const style: Style = { mark: "", grouping: "indian", whole: false };
  const header = indianHeader(random);
  return {
    bill: settle(lines, plan),
    plan,
    print: (bill) =>
      [
        ...header,
        "Description Qty Rate Amount",
        ...itemLines(bill, style),
        `Subtotal ${printed(bill.subtotal, style)}`,
        ...taxLines(bill, style, "plain"),
        `Total ${printed(bill.total, style)}`,
        ...indianFooter,
      ].join("\n"),
  };
}

function layoutSeven(random: Random, variant: Variant): Made {
  const whole = variant === "whole";
  const plan: Plan = {
    split: indianSplit(random),
    singleKind: "gst",
    rate: oneOf(random, [180_000, 50_000, 400_000]),
    perLine: false,
    roundOff: false,
  };
  // In whole thousands of rupees, so every tax is whole rupees too and nothing prints paise.
  const lines = descriptions(random, between(random, 2, 4)).map(
    (description): Line => {
      const quantityThousandths = between(random, 1, 4) * 1000;
      const rate = whole
        ? between(random, 25, 1_500) * 1000 * 100
        : between(random, 2_500_000, 150_000_000);
      return {
        description,
        quantity: quantityThousandths,
        rate,
        amount: lineOf(quantityThousandths, rate),
        taxes: [],
      };
    }
  );
  const style: Style = {
    mark: oneOf(random, ["Rs. ", "₹", "INR "]),
    grouping: "indian",
    whole,
  };
  const header = indianHeader(random);
  return {
    bill: settle(lines, plan),
    plan,
    print: (bill) =>
      [
        ...header,
        "Description Qty Rate Amount",
        ...itemLines(bill, style),
        `Sub Total ${printed(bill.subtotal, style)}`,
        ...taxLines(bill, style, "at"),
        `Grand Total ${printed(bill.total, style)}`,
        "Amount chargeable (in words): as above",
      ].join("\n"),
  };
}

function layoutEight(random: Random, variant: Variant): Made {
  const salesTax = random() < 0.7;
  const plan: Plan = {
    split: "single",
    singleKind: salesTax ? "sales_tax" : "gst",
    rate: salesTax ? oneOf(random, [88_750, 62_500, 70_000, 40_000]) : 180_000,
    perLine: false,
    roundOff: false,
  };
  const lines = linesFor(random, variant, between(random, 2, 6), {
    low: 20,
    high: 4_000,
  });
  const style: Style = { mark: "", grouping: "western", whole: false };
  const day = between(random, 1, 20);
  const terms = oneOf(random, [14, 30]);
  const due = new Date(Date.UTC(2026, 10, day + terms));
  const dueWords = `${String(due.getUTCDate())} ${due.toLocaleString("en-GB", { month: "long", timeZone: "UTC" })} ${String(due.getUTCFullYear())}`;
  const number = between(random, 1000, 1999);
  return {
    bill: settle(lines, plan),
    plan,
    print: (bill) =>
      [
        "Northwind Design Studio",
        `Invoice 2026-${String(number)}`,
        "Bill to: Harbour Lane Trading",
        `Invoice date: ${String(day)} November 2026`,
        `Payment terms: Net ${String(terms)}`,
        `Due date: ${dueWords}`,
        "Description Qty Rate (USD) Amount (USD)",
        ...itemLines(bill, style),
        `Subtotal ${printed(bill.subtotal, style)}`,
        ...taxLines(bill, style, "brackets"),
        `Total due ${printed(bill.total, style)}`,
        "Please pay by bank transfer, quoting the invoice number.",
      ].join("\n"),
  };
}

function layoutNine(random: Random, variant: Variant): Made {
  const plan: Plan = {
    split: "single",
    singleKind: "vat",
    rate: oneOf(random, [200_000, 200_000, 50_000]),
    perLine: false,
    roundOff: false,
  };
  const lines = linesFor(random, variant, between(random, 2, 6), {
    low: 10,
    high: 3_000,
  });
  const style: Style = { mark: "£", grouping: "western", whole: false };
  const number = between(random, 100, 999);
  return {
    bill: settle(lines, plan),
    plan,
    print: (bill) =>
      [
        "Thames Joinery Ltd",
        "VAT Reg No. GB 123 4567 89",
        `Invoice No: TJ-${String(number)}`,
        "Item Qty Unit price Amount",
        ...itemLines(bill, style),
        `Subtotal ${printed(bill.subtotal, style)}`,
        ...taxLines(bill, style, "at"),
        `Total ${printed(bill.total, style)}`,
        "Payment within 30 days, by BACS.",
      ].join("\n"),
  };
}

// The photo's reading ------------------------------------------------------------

/** Minor units as the figure a photo shows: 1350.5. */
function units(minor: number) {
  return minor / 100;
}

function photoOf(bill: Bill): BillLines {
  return {
    lines: bill.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity / 1000,
      rate: units(line.rate),
      amount: units(line.amount),
    })),
    subtotal: units(bill.subtotal),
    discount:
      bill.discount === undefined ? undefined : units(bill.discount.amount),
    taxes: bill.taxes.map((tax) => ({
      kind: tax.kind,
      percent: tax.printedRate / 10_000,
      amount: units(tax.amount),
    })),
    round_off: bill.roundOff === undefined ? undefined : units(bill.roundOff),
    total: units(bill.total),
  };
}

// Our own invoice --------------------------------------------------------------

const ownStates = ["27", "29", "33", "35", "26"] as const;

function gstinFor(state: string, random: Random) {
  const body = `${state}AAPFU${String(between(random, 1000, 9999))}F1Z`;
  return `${body}${gstinCheckChar(body)}`;
}

const kindOfLabel: ReadonlyMap<string, BillTaxKind> = new Map([
  ["CGST", "cgst"],
  ["SGST", "sgst"],
  ["UTGST", "utgst"],
  ["IGST", "igst"],
]);

function rupees(minor: number) {
  return `Rs. ${(minor / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Our invoice as the money desk makes it, one figure changed on the sheet where one is planted. */
async function ownInvoice(
  random: Random,
  variant: Variant,
  planted: Planted | undefined,
  read: ReturnType<typeof createPdfChecker>
): Promise<CorpusBill> {
  const tax = indianGst();
  const state = oneOf(random, ownStates);
  const clientState =
    random() < 0.35
      ? oneOf(
          random,
          ownStates.filter((code) => code !== state)
        )
      : undefined;
  const rateBp = oneOf(random, [1800, 1800, 500, 500, 4000, 300]);
  const codes = random() < 0.5;
  const inclusive = random() < 0.2;
  const asked = descriptions(random, between(random, 1, 4)).map(
    (description): InvoiceLineAsk => {
      const count =
        variant === "paise" && random() < 0.3
          ? between(random, 1, 6) + 0.5
          : between(random, 1, 5);
      const unitMinor =
        variant === "whole"
          ? between(random, 5, random() < 0.3 ? 150_000 : 20_000) * 100
          : between(random, 500, random() < 0.3 ? 15_000_000 : 2_000_000);
      return codes
        ? {
            description,
            quantity: count,
            unitMinor,
            code: String(oneOf(random, [998311, 998361, 998391, 996411])),
          }
        : { description, quantity: count, unitMinor };
    }
  );
  const seller = { name: "Asha Design Studio", taxId: gstinFor(state, random) };
  const client =
    clientState === undefined
      ? { name: "Northwind Retail" }
      : { name: "Northwind Retail", taxId: gstinFor(clientState, random) };
  const make = (lines: readonly InvoiceLineAsk[]) =>
    invoiceFigures({
      tax,
      seller,
      client,
      lines,
      rateBp,
      pricesIncludeTax: inclusive,
    });
  const at = Math.floor(random() * asked.length);
  const original = asked[at];
  if (original === undefined) throw new Error("An invoice with no lines.");
  const figures =
    planted === "twice"
      ? make([...asked, original])
      : planted === "line"
        ? make(
            asked.map((line, index) =>
              index === at
                ? {
                    description: line.description,
                    quantity: line.quantity,
                    unitMinor: slipped(random, line.unitMinor),
                    code: line.code,
                  }
                : line
            )
          )
        : make(asked);
  if ("refused" in figures)
    throw new Error(`An invoice was refused: ${figures.refused}`);
  const { sheet } = invoiceSheet({
    figures,
    number: "INV-2627-0042",
    issuedOn: "2026-11-01",
    dueOn: "2026-11-16",
    parties: {
      seller: { name: seller.name, upi: "asha@okhdfc" },
      client: { name: client.name },
    },
    footer: tax.footer,
  });
  let taxes = figures.taxes.map((line) => ({
    kind: kindOfLabel.get(line.label.split(" ")[0] ?? "") ?? "other",
    rate: line.rateBp * 100,
    printedRate: line.rateBp * 100,
    amount: line.amountMinor,
  }));
  let total = figures.totalMinor;
  let rows: readonly {
    readonly description: string;
    readonly quantity: number;
    readonly unitMinor: number;
    readonly amountMinor: number;
  }[] = figures.lines;
  let drawn: InvoiceSheet = sheet;
  if (planted === "line") {
    // The rate as asked, beside an amount worked out from a slipped one.
    rows = rows.map((line, index) =>
      index === at
        ? {
            description: line.description,
            quantity: line.quantity,
            unitMinor: original.unitMinor,
            amountMinor: line.amountMinor,
          }
        : line
    );
    drawn = {
      ...sheet,
      rows: sheet.rows.map((row, index) =>
        index === at
          ? row.map((cell, column) =>
              column === row.length - 2 ? rupees(original.unitMinor) : cell
            )
          : row
      ),
    };
  }
  let misprint: CorpusBill["misprint"];
  if (planted === "tax" || planted === "total" || planted === "rate") {
    const place = Math.floor(random() * Math.max(1, taxes.length));
    const totals = sheet.totals.map(([label, value]): [string, string] => [
      label,
      value,
    ]);
    const taxLine = totals[place + 1];
    const chosen = taxes[place];
    if (planted === "total" || chosen === undefined || taxLine === undefined) {
      total = slipped(random, total);
      totals[totals.length - 1] = ["Total", rupees(total)];
    } else if (planted === "tax") {
      const now = slipped(random, chosen.amount);
      total += now - chosen.amount;
      taxes = taxes.map((entry, index) =>
        index === place ? { ...entry, amount: now } : entry
      );
      totals[place + 1] = [taxLine[0], rupees(now)];
      totals[totals.length - 1] = ["Total", rupees(total)];
    } else {
      const printedRate = misprinted(random, chosen.rate);
      taxes = taxes.map((entry, index) =>
        index === place ? { ...entry, printedRate } : entry
      );
      totals[place + 1] = [
        `${taxLine[0].split(" ")[0] ?? "Tax"} ${percent(printedRate)}`,
        taxLine[1],
      ];
      misprint = misprintOf(chosen.kind, printedRate);
    }
    drawn = { ...drawn, totals };
  }
  const made = await renderInvoicePdf({
    sheet: drawn,
    author: "the bill corpus",
    createdAt: Date.UTC(2026, 10, 12),
  });
  const back = await read(
    { bytes: made.bytes, maxMs: 20_000, maxTextChars: 2_000_000 },
    { market: "in", signal: AbortSignal.timeout(60_000) }
  );
  return {
    layout: 2,
    variant,
    planted,
    misprint,
    text: back.text,
    photo: {
      lines: rows.map((line) => ({
        description: line.description,
        quantity: line.quantity,
        rate: line.unitMinor / 100,
        amount: line.amountMinor / 100,
      })),
      subtotal: figures.subtotalMinor / 100,
      taxes: taxes.map((entry) => ({
        kind: entry.kind,
        percent: entry.printedRate / 10_000,
        amount: entry.amount / 100,
      })),
      total: total / 100,
    },
  };
}

// The corpus -------------------------------------------------------------------

const makers: ReadonlyMap<number, (random: Random, variant: Variant) => Made> =
  new Map([
    [1, layoutOne],
    [3, layoutThree],
    [4, layoutFour],
    [5, layoutFive],
    [6, layoutSix],
    [7, layoutSeven],
    [8, layoutEight],
    [9, layoutNine],
  ]);

/** 50 correct and 50 planted bills in each of the 9 layouts, the same every run. */
export async function billCorpus(
  perLayout = 50
): Promise<readonly CorpusBill[]> {
  const read = createPdfChecker();
  // Our own invoices draw every seeded choice before their PDF is made, so they render together.
  const bills: Promise<CorpusBill>[] = [];
  for (let layout = 1; layout <= 9; layout += 1) {
    const random = seeded(20_261_112 + layout);
    for (let index = 0; index < perLayout * 2; index += 1) {
      const planted =
        index < perLayout
          ? undefined
          : plantedKinds[index % plantedKinds.length];
      const variant: Variant = index % 2 === 0 ? "whole" : "paise";
      if (layout === 2) {
        bills.push(ownInvoice(random, variant, planted, read));
        continue;
      }
      const maker = makers.get(layout);
      if (maker === undefined) continue;
      const made = maker(random, variant);
      const bill =
        planted === undefined
          ? made.bill
          : plant(random, planted, made.bill, made.plan);
      const changed = bill.taxes.find((tax) => tax.printedRate !== tax.rate);
      bills.push(
        Promise.resolve({
          layout,
          variant,
          planted,
          misprint:
            changed === undefined
              ? undefined
              : misprintOf(changed.kind, changed.printedRate),
          text: made.print(bill),
          photo: photoOf(bill),
        })
      );
    }
  }
  return Promise.all(bills);
}

/** P16's five labels a photo's one tax line came under, each carrying the bill's whole tax. */
export const p16Labels = [
  "GST",
  "Tax (GST)",
  "CGST+SGST",
  "Service Tax",
  "Output GST",
] as const;

export function underOneLabel(photo: BillLines, label: string): BillLines {
  const taxes = photo.taxes ?? [];
  const amount =
    Math.round(taxes.reduce((sum, tax) => sum + tax.amount, 0) * 100) / 100;
  const rate = taxes.reduce((sum, tax) => sum + (tax.percent ?? 0), 0);
  const told = {
    lines: photo.lines,
    subtotal: photo.subtotal,
    discount: photo.discount,
    round_off: photo.round_off,
    total: photo.total,
  };
  return taxes.length === 0
    ? told
    : {
        ...told,
        tax: { label, percent: Math.round(rate * 10_000) / 10_000, amount },
      };
}
