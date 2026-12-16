/**
 * The OCR set (MX16): our own made-up bills and statements, printed as pages, with the truth each
 * was made from. Nothing real: the bills are the bill corpus's (`tests/money/bill-corpus.ts`, nine
 * layouts, seven of them Indian), the statements the statement corpus's (eleven layouts), and the
 * Hindi pages are made here, for a made-up power company, shop and studio.
 *
 * Every page is drawn by Chromium and then aged three ways in `render.ts`: clean, scanned and
 * photographed. Seeded, so every run makes the same pages.
 */
import { billCorpus, layoutNames } from "@tests/money/bill-corpus";
import {
  layouts as statementLayouts,
  makeStatement,
  seeded,
} from "@tests/money/statement-corpus";

export interface OcrPage {
  readonly id: string;
  readonly set: "bill" | "statement" | "hindi";
  /** The layout's name, as its corpus names it. */
  readonly layout: string;
  /** Every line the page prints, in order. */
  readonly truth: string;
  /** A statement's rows, as the statement corpus made them. */
  readonly rows?: readonly {
    readonly date: string;
    readonly minor: number;
    readonly balance: number;
  }[];
  readonly html: string;
}

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

const pageStyle = `
  body { margin: 0; background: #fff; color: #111; }
  .page { width: 760px; padding: 36px 40px; font-family: "Helvetica Neue", Arial, "Kohinoor Devanagari", "ITF Devanagari", sans-serif; font-size: 15px; line-height: 1.45; }
  .line { white-space: pre; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; margin-top: 8px; }
  td, th { border: 1px solid #555; padding: 3px 5px; text-align: left; }
  th { background: #eee; }
  .num { text-align: right; }
`;

function page(body: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${pageStyle}</style></head><body><div class="page">${body}</div></body></html>`;
}

/** A bill as its text layer prints it, one line a row, the first line as a heading. */
function billHtml(text: string) {
  const [first = "", ...rest] = text.split("\n");
  return page(
    `<h1>${escape(first)}</h1>${rest.map((line) => `<div class="line">${escape(line)}</div>`).join("")}`
  );
}

/** One CSV or tab line's cells, quotes honoured. */
function cells(line: string, delimiter: string) {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) {
      out.push(cell);
      cell = "";
    } else cell += char;
  }
  out.push(cell);
  return out;
}

function numeric(cell: string) {
  return /^[-+\d.,\s"()]+$/u.test(cell);
}

/** A statement printed as a bank prints one: lines before the table, then the table. */
function statementPrint(text: string) {
  const [whole] = statementPrintPages(text, Number.POSITIVE_INFINITY);
  return whole ?? { printed: "", html: page("") };
}

/**
 * A statement printed over pages of `perPage` rows each, as a bank prints a long one: the lines
 * before the table on the first page, and the table's header on every page (F98's stack lane).
 */
export function statementPrintPages(text: string, perPage: number) {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const delimiter = lines.some((line) => line.includes("\t")) ? "\t" : ",";
  const split = lines.map((line) => cells(line, delimiter));
  const width = Math.max(...split.map((row) => row.length));
  const headerAt = split.findIndex(
    (row) => row.length === width && row.every((cell) => cell.trim() !== "")
  );
  const before = split
    .slice(0, Math.max(0, headerAt))
    .map((row) => row.filter((cell) => cell.trim() !== "").join(" "));
  const header = split[headerAt] ?? [];
  const body = split.slice(headerAt + 1);
  const parts: (typeof body)[] = [];
  for (let at = 0; at < body.length; at += perPage) {
    parts.push(body.slice(at, at + perPage));
  }
  if (parts.length === 0) parts.push([]);
  return parts.map((rows, at) => {
    const lead = at === 0 ? before : [];
    const printed = [
      ...lead,
      ...[header, ...rows].map((row) => row.join("\t")),
    ].join("\n");
    const html = page(
      `${lead.map((line) => `<div class="line">${escape(line)}</div>`).join("")}<table><tr>${header.map((cell) => `<th>${escape(cell)}</th>`).join("")}</tr>${rows
        .map(
          (row) =>
            `<tr>${row.map((cell) => `<td class="${numeric(cell) ? "num" : ""}">${escape(cell)}</td>`).join("")}</tr>`
        )
        .join("")}</table>`
    );
    return { printed, html };
  });
}

function rupees(paise: number) {
  const whole = Math.floor(paise / 100);
  const digits = String(whole);
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replaceAll(/\B(?=(\d{2})+(?!\d))/gu, ",");
  return `${rest === "" ? last3 : `${rest},${last3}`}.${String(paise % 100).padStart(2, "0")}`;
}

type Random = () => number;
const between = (random: Random, low: number, high: number) =>
  low + Math.floor(random() * (high - low + 1));

/** A made-up power bill, in Hindi and English, as Indian distribution companies print them. */
function powerBill(random: Random, at: number): OcrPage {
  const consumer = String(between(random, 1_000_000_000, 9_999_999_999));
  const units = between(random, 80, 900);
  const rate = between(random, 450, 850);
  const energy = units * rate;
  const fixed = between(random, 5000, 30_000);
  const duty = Math.round((energy + fixed) * 0.06);
  const total = energy + fixed + duty;
  const day = between(random, 1, 28);
  const lines = [
    "सह्याद्रि पावर वितरण निगम / Sahyadri Power Distribution",
    "विद्युत बिल / Electricity Bill",
    `उपभोक्ता संख्या / Consumer No: ${consumer}`,
    `बिल दिनांक / Bill Date: ${String(day).padStart(2, "0")}/10/2026`,
    `देय तिथि / Due Date: ${String(day).padStart(2, "0")}/11/2026`,
    `खपत यूनिट / Units Consumed: ${String(units)}`,
    `ऊर्जा शुल्क / Energy Charges: ₹ ${rupees(energy)}`,
    `स्थायी शुल्क / Fixed Charges: ₹ ${rupees(fixed)}`,
    `विद्युत शुल्क / Electricity Duty: ₹ ${rupees(duty)}`,
    `कुल देय राशि / Total Amount Payable: ₹ ${rupees(total)}`,
    "कृपया देय तिथि से पहले भुगतान करें।",
  ];
  return {
    id: `hindi-power-${String(at)}`,
    set: "hindi",
    layout: "bilingual power bill",
    truth: lines.join("\n"),
    html: billHtml(lines.join("\n")),
  };
}

/** A made-up shop's bill in Hindi only, with a GSTIN and lakh grouping. */
function shopBill(random: Random, at: number): OcrPage {
  const items = ["चावल", "आटा", "दाल", "चीनी", "तेल", "चाय पत्ती", "मसाले"];
  const picked = items.filter(() => random() < 0.6).slice(0, 5);
  const rows = (picked.length > 0 ? picked : ["चावल"]).map((item) => {
    const qty = between(random, 1, 9);
    const rate = between(random, 4000, 90_000);
    return { item, qty, rate, amount: qty * rate };
  });
  const subtotal = rows.reduce((sum, row) => sum + row.amount, 0);
  const tax = Math.round(subtotal * 0.025);
  const total = subtotal + 2 * tax;
  const lines = [
    "श्री गणेश किराना भंडार",
    `जीएसटीआईएन 27AAPFU${String(between(random, 1000, 9999))}F1Z5`,
    `बिल संख्या: ${String(between(random, 100, 999))}   दिनांक: ${String(between(random, 10, 28))}/10/2026`,
    "सामान मात्रा दर राशि",
    ...rows.map(
      (row) =>
        `${row.item} ${String(row.qty)} ${rupees(row.rate)} ${rupees(row.amount)}`
    ),
    `उप योग ${rupees(subtotal)}`,
    `सीजीएसटी 2.5% ${rupees(tax)}`,
    `एसजीएसटी 2.5% ${rupees(tax)}`,
    `कुल राशि ₹ ${rupees(total)}`,
    "धन्यवाद, फिर पधारें",
  ];
  return {
    id: `hindi-shop-${String(at)}`,
    set: "hindi",
    layout: "Hindi shop bill",
    truth: lines.join("\n"),
    html: billHtml(lines.join("\n")),
  };
}

/** The whole set: `perLayout` pages of each bill and statement layout, and of each Hindi kind. */
export async function ocrPages(perLayout = 3): Promise<readonly OcrPage[]> {
  const bills = (await billCorpus(perLayout)).filter(
    (bill) => bill.planted === undefined
  );
  const billPages = bills.map((bill, at): OcrPage => {
    // Our own invoice's text layer starts with the PDF's metadata, which no page prints.
    const text =
      bill.layout === 2 ? bill.text.split("\n").slice(5).join("\n") : bill.text;
    return {
      id: `bill-${String(bill.layout)}-${String(at)}`,
      set: "bill",
      layout: layoutNames[bill.layout - 1] ?? String(bill.layout),
      truth: text,
      html: billHtml(text),
    };
  });
  const random = seeded(20_261_114);
  const statementPages = statementLayouts.flatMap((layout) =>
    Array.from({ length: perLayout }, (_, at): OcrPage => {
      const made = makeStatement(layout, random, between(random, 12, 22));
      const { printed, html } = statementPrint(made.text);
      return {
        id: `statement-${layout}-${String(at)}`,
        set: "statement",
        layout,
        truth: printed,
        rows: made.rows,
        html,
      };
    })
  );
  const hindiRandom = seeded(20_261_115);
  const hindiPages = Array.from({ length: perLayout * 2 }, (_, at) =>
    at % 2 === 0 ? powerBill(hindiRandom, at) : shopBill(hindiRandom, at)
  );
  return [...billPages, ...statementPages, ...hindiPages];
}
