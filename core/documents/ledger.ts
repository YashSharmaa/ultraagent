/**
 * A bank or card export made into a spreadsheet someone can use: every row kept, each with a
 * category, suspect rows marked and never removed; a findings tab ranked by what matters most, with
 * the checks that came out fine; a monthly summary of income, spending by category and net; a
 * subscriptions tab per service per month with its normal cost; and charts.
 *
 * Money is exact, so it is worked out here and not by a model: totals, months and the checks that
 * are a matter of counting (the same payee and amount twice in a few days, a name one or two
 * letters off a regular payee, a regular charge that jumps, a large round first payment). A model
 * names the categories and anything else it wants marked, and says what it means. What this finds
 * is a lead to check, never a finding of fraud, and it says so.
 */
import { z } from "zod";
import { formats } from "../ports/formats";
import type { SheetSpecInput } from "../ports/document";
import {
  balancePatterns,
  balanceRun,
  monthLabel,
  payeeKeyOf,
  secondLook,
  shownPayee,
} from "./second-look";
import type { Finding, OtherFile, SecondLook } from "./second-look";

export const ledgerRulesSchema = z.strictObject({
  categories: z
    .array(
      z.strictObject({
        match: z.string().trim().min(1).max(120),
        category: z.string().trim().min(1).max(60),
      })
    )
    .max(300)
    .default([])
    .describe(
      "Payee words to a category, such as {match: 'AWS', category: 'Cloud'}, covering every payee in their file: one left out shows as Other. The first match wins."
    ),
  subscriptions: z
    .array(z.string().trim().min(1).max(120))
    .max(100)
    .default([])
    .describe(
      "Payee words that are subscriptions, such as 'Figma'. Monthly ones are found from the file; this adds one charged once in it, such as a yearly plan."
    ),
  flags: z
    .array(
      z.strictObject({
        match: z.string().trim().min(1).max(120),
        date: formats.isoDate().optional(),
        reason: z.string().trim().min(1).max(300),
      })
    )
    .max(200)
    .default([])
    .describe(
      "Rows to mark beyond what the sheet finds, by payee words and optionally a date."
    ),
});
export type LedgerRules = z.infer<typeof ledgerRulesSchema>;

export interface Transaction {
  /** Where it is in their file, counted from 0 after the header. */
  readonly index: number;
  readonly date: string;
  readonly payee: string;
  /** Negative is money out, in the file's own currency. */
  readonly amount: number;
  readonly balance?: number | undefined;
}

export type LeadKind =
  | "duplicate"
  | "lookalike_payee"
  | "price_jump"
  | "large_first_payment"
  | "asked";

export interface Lead {
  readonly kind: LeadKind;
  /** The transactions this is about, by index. */
  readonly rows: readonly number[];
  readonly reason: string;
  /** For a lookalike payee, the regular payee it is spelled almost like. */
  readonly like?: string | undefined;
}

// Reading the file ----------------------------------------------------------------

/** What separates a file's cells: a comma, a semicolon, a tab (as a spreadsheet's text has) or a bar. */
type Delimiter = "," | ";" | "\t" | "|";
const delimiters: readonly Delimiter[] = [",", ";", "\t", "|"];

/** RFC 4180: quotes, doubled quotes inside them, and line breaks inside quotes. */
export function parseCsv(
  text: string,
  delimiter: Delimiter = delimiterOf(text)
): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') {
        field += '"';
        at += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field.trim() === "") {
      quoted = true;
      field = "";
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows;
}

/**
 * The delimiter the file is written with, as datakit finds it: over its first 60 lines, the one
 * that splits the most lines into the same number of cells, at least two.
 */
function delimiterOf(text: string): Delimiter {
  const lines = text
    .split("\n", 80)
    .filter((line) => line.trim() !== "")
    .slice(0, 60);
  let best: Delimiter = ",";
  let bestScore = -1;
  for (const candidate of delimiters) {
    const widths = new Map<number, number>();
    for (const line of lines) {
      const width = parseCsv(line, candidate)[0]?.length ?? 0;
      widths.set(width, (widths.get(width) ?? 0) + 1);
    }
    const [width = 0, times = 0] =
      [...widths.entries()].toSorted((a, b) => b[1] - a[1] || b[0] - a[0])[0] ??
      [];
    if (width < 2) continue;
    if (width * times > bestScore) {
      best = candidate;
      bestScore = width * times;
    }
  }
  return best;
}

/** A written amount in whole paise or cents, and the Dr or Cr written after it, if any. */
interface WrittenAmount {
  readonly minor: number;
  readonly marked?: "dr" | "cr" | undefined;
}

const currencyAround =
  /^(?:inr|usd|sgd|aud|gbp|eur|nzd|cad|rs\.?|a\$|us\$|s\$|c\$|nz\$|[$€£¥₹])\s*|\s*(?:inr|usd|sgd|aud|gbp|eur|nzd|cad|rs\.?|[$€£¥₹])$/iu;

/**
 * An amount as exports really write it, as datakit reads it (`parse_money`): "2,015.10 Dr",
 * "3,137.86 Cr", "(45.00)", "-1,234.50", "1234.50-", "₹1,23,456.00", "Rs 880.00", "1.234,56" and
 * "1 234,56". A debit marked Dr, in brackets or with a minus is negative. Exact, in minor units.
 */
function moneyOf(raw: string | undefined): WrittenAmount | undefined {
  let text = (raw ?? "").replaceAll(/[   ]/gu, " ").trim();
  if (text === "") return undefined;
  let sign = 1;
  let marked: WrittenAmount["marked"];
  const mark = /\s*\b(dr|cr)\.?$/iu.exec(text);
  if (mark) {
    marked = mark[1]?.toLowerCase() === "dr" ? "dr" : "cr";
    if (marked === "dr") sign = -sign;
    text = text.slice(0, mark.index).trim();
  }
  if (text.startsWith("(") && text.endsWith(")")) {
    sign = -sign;
    text = text.slice(1, -1).trim();
  }
  for (let pass = 0; pass < 2; pass += 1)
    text = text.replace(currencyAround, "").trim();
  if (text.endsWith("-") && !text.startsWith("-")) {
    sign = -sign;
    text = text.slice(0, -1).trim();
  }
  if (text.startsWith("-") || text.startsWith("−")) {
    sign = -sign;
    text = text.slice(1).trim();
  } else if (text.startsWith("+")) {
    text = text.slice(1).trim();
  }
  for (let pass = 0; pass < 2; pass += 1)
    text = text.replace(currencyAround, "").trim();
  text = text.replaceAll(" ", "");
  // A decimal comma, as continental Europe writes it.
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$|^\d+,\d{1,2}$/u.test(text)) {
    text = text.replaceAll(".", "").replace(",", ".");
  }
  if (!/^(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?$|^\.\d+$/u.test(text)) {
    return undefined;
  }
  const [whole = "0", fraction = ""] = text.replaceAll(",", "").split(".");
  const thousandths = Number(fraction.padEnd(3, "0").slice(0, 3));
  const minor = Number(whole || "0") * 100 + Math.round(thousandths / 10);
  if (!Number.isSafeInteger(minor)) return undefined;
  return { minor: sign * minor, marked };
}

const monthNumbers: ReadonlyMap<string, number> = new Map(
  [
    ["jan", "january"],
    ["feb", "february"],
    ["mar", "march"],
    ["apr", "april"],
    ["may"],
    ["jun", "june"],
    ["jul", "july"],
    ["aug", "august"],
    ["sep", "sept", "september"],
    ["oct", "october"],
    ["nov", "november"],
    ["dec", "december"],
  ].flatMap((names, at) => names.map((name) => [name, at + 1] as const))
);

const timeAfter =
  /(?:[T ]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\s*(?:[ap]m)?(?:z|[+-]\d{2}:?\d{2})?)$/iu;

function fullYear(text: string) {
  const year = Number(text);
  return text.length <= 2 ? 2000 + year : year;
}

function isoOf(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The two numbers of a date written 02/04/2026, when it is written so. */
function numericDate(raw: string) {
  const match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/u.exec(
    raw.trim().replace(timeAfter, "").trim()
  );
  return match
    ? {
        first: Number(match[1]),
        second: Number(match[2]),
        year: match[3] ?? "",
      }
    : undefined;
}

/**
 * A written date as YYYY-MM-DD, or undefined. ISO and month names read as written ("01 Aug 2026",
 * "01-Aug-26", "Aug 1, 2026"); 02/04/2026 is read by `dayFirst`, which the file decides once for
 * every row (`dayOrderOf`).
 */
function isoDate(raw: string | undefined, dayFirst: boolean) {
  const value = (raw ?? "")
    .trim()
    .replace(timeAfter, "")
    .trim()
    .replace(/,$/u, "");
  if (value === "") return undefined;
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u.exec(value);
  if (iso) return isoOf(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const numeric = numericDate(value);
  if (numeric) {
    const [day, month] = dayFirst
      ? [numeric.first, numeric.second]
      : [numeric.second, numeric.first];
    return isoOf(fullYear(numeric.year), month, day);
  }
  const dayMonth =
    /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/]+([a-z]{3,9})\.?[\s,\-/]+(\d{2}|\d{4})$/iu.exec(
      value
    );
  const nameDay =
    /^([a-z]{3,9})\.?[\s\-/]+(\d{1,2})(?:st|nd|rd|th)?,?[\s\-/]+(\d{4})$/iu.exec(
      value
    );
  if (dayMonth) {
    const month = monthNumbers.get((dayMonth[2] ?? "").toLowerCase());
    if (month !== undefined) {
      return isoOf(fullYear(dayMonth[3] ?? ""), month, Number(dayMonth[1]));
    }
  }
  if (nameDay) {
    const month = monthNumbers.get((nameDay[1] ?? "").toLowerCase());
    if (month !== undefined) {
      return isoOf(Number(nameDay[3]), month, Number(nameDay[2]));
    }
  }
  return undefined;
}

/**
 * Whether a file's numeric dates are day first: a date that can only be one way decides
 * ("13/08/2026"), and with none, or both, the market's convention does (day first everywhere but
 * the US, as the money desk and datakit read). Never a guess from the first rows alone.
 */
function dayOrderOf(values: readonly string[], dayFirst: boolean) {
  let dayShown = false;
  let monthShown = false;
  let numeric = 0;
  for (const value of values) {
    const date = numericDate(value);
    if (!date) continue;
    numeric += 1;
    if (date.first > 12 && date.second <= 12) dayShown = true;
    if (date.second > 12 && date.first <= 12) monthShown = true;
  }
  if (dayShown !== monthShown) {
    return { dayFirst: dayShown, by: "shown" as const };
  }
  return {
    dayFirst,
    by: numeric === 0 ? ("written" as const) : ("default" as const),
  };
}

/** What a column is called for, by the words of its header. */
const headerWords = Object.freeze({
  date: /date|\bdt\b|^posted|^booked|^when$/iu,
  payee:
    /desc|payee|merchant|narration|details|name|particulars|memo|remarks/iu,
  marker:
    /^(?:dr\s*\/\s*cr|cr\s*\/\s*dr|dr\.?\s*cr\.?|debit\s*\/\s*credit|(?:txn |transaction )?type|d\/c|c\/d)$/iu,
  debit:
    /^(?:debit|withdrawal|dr\b|dr\.?$)|withdrawal|paid out|money out|debit amount/iu,
  credit:
    /^(?:credit|deposit|cr\b|cr\.?$)|deposit|paid in|money in|credit amount/iu,
  amount: /amount|^amt\b|^value$|^sum$|^net$/iu,
  balance: /balance|^bal\b|^bal\.?$/iu,
});

/** Words a Dr/Cr column holds. */
const markerCell = /^(?:dr|cr|d|c|debit|credit|withdrawal|deposit)\.?$/iu;

/** At least this share of a column's filled cells read this way. */
function mostly(
  rows: readonly (readonly string[])[],
  column: number,
  reads: (cell: string) => boolean,
  share = 0.5
) {
  const filled = rows
    .map((cells) => (cells[column] ?? "").trim())
    .filter((cell) => cell !== "");
  if (filled.length === 0) return false;
  return filled.filter(reads).length >= filled.length * share;
}

const readsAsDate = (cell: string) =>
  isoDate(cell, true) !== undefined || isoDate(cell, false) !== undefined;

/**
 * Totals and balance lines a statement prints among its rows, which are not transactions
 * (datakit's `_TOTALS`): a row whose first filled cell says so and is no date.
 */
const totalsRow =
  /^\s*(?:grand\s+)?(?:sub[\s-]*)?totals?\b|^\s*(?:closing|opening)\s+balance\b|^\s*balance\s+(?:b\/?f|c\/?f|brought|carried)/iu;

/** How a file's amounts carry their sign. */
type SignsBy = "signed" | "suffix" | "marker" | "columns" | "balance";

/** How their export was read, said where its figures are said (`statementDigest`). */
interface StatementReading {
  readonly delimiter: Delimiter;
  readonly dayFirst: boolean;
  /** "shown": a date in the file can only be one way; "default": the market's convention; "written": ISO or month names, which say. */
  readonly dayOrder: "shown" | "default" | "written";
  readonly signs: SignsBy;
}

export interface ReadTransactions {
  readonly header: readonly string[];
  readonly transactions: readonly Transaction[];
  /** Lines that did not read as a transaction, by their place after the header. */
  readonly skipped: readonly number[];
  /**
   * Whether only the start of their file was there to read. Every total then covers only the rows
   * that were, and the ledger says so wherever it speaks: in the answer, on the sheet and with the
   * file.
   */
  readonly cut: boolean;
  readonly reading?: StatementReading | undefined;
}

interface Roles {
  readonly date: number;
  readonly payee: number;
  readonly balance: number;
  readonly amount: number;
  readonly debit: number;
  readonly credit: number;
  readonly marker: number;
}

/**
 * Which column is which, by the header's words and then by what the cells hold: a column whose
 * cells read as dates in nine rows in ten is never the amount ("Value Date"), and a column of
 * Dr and Cr is the sign of the amount beside it, never a money column of its own.
 */
function rolesOf(
  header: readonly string[],
  rows: readonly (readonly string[])[]
): Roles | undefined {
  const name = (index: number) => (header[index] ?? "").trim();
  const columns = header.map((_, index) => index);
  // Nine cells in ten dates: a date, never an amount, whatever its header says ("Value Date").
  const dated = new Set(
    columns.filter((index) => mostly(rows, index, readsAsDate, 0.9))
  );
  const named = columns.filter((index) => headerWords.date.test(name(index)));
  const date =
    named.find((index) => mostly(rows, index, readsAsDate)) ?? named[0] ?? -1;
  const marker =
    columns.find(
      (index) =>
        headerWords.marker.test(name(index)) ||
        (name(index) !== "" &&
          !headerWords.payee.test(name(index)) &&
          mostly(rows, index, (cell) => markerCell.test(cell)) &&
          rows.some((cells) => (cells[index] ?? "").trim() !== ""))
    ) ?? -1;
  const holdsAmounts = (index: number) =>
    index !== marker &&
    !dated.has(index) &&
    mostly(rows, index, (cell) => moneyOf(cell) !== undefined);
  const balance =
    columns.find(
      (index) => headerWords.balance.test(name(index)) && holdsAmounts(index)
    ) ?? -1;
  const taken = new Set([date, marker, balance, ...dated]);
  const debit =
    columns.find(
      (index) =>
        !taken.has(index) &&
        headerWords.debit.test(name(index)) &&
        holdsAmounts(index)
    ) ?? -1;
  const credit =
    columns.find(
      (index) =>
        !taken.has(index) &&
        index !== debit &&
        headerWords.credit.test(name(index)) &&
        holdsAmounts(index)
    ) ?? -1;
  const amount =
    debit !== -1 && credit !== -1
      ? -1
      : (columns.find(
          (index) =>
            !taken.has(index) &&
            index !== debit &&
            index !== credit &&
            headerWords.amount.test(name(index)) &&
            holdsAmounts(index)
        ) ?? -1);
  const payee =
    columns.find(
      (index) =>
        !taken.has(index) &&
        ![debit, credit, amount].includes(index) &&
        headerWords.payee.test(name(index))
    ) ?? -1;
  const hasMoney =
    amount !== -1 || (debit !== -1 && credit !== -1) || debit !== -1;
  if (date === -1 || payee === -1 || !hasMoney) return undefined;
  return { date, payee, balance, amount, debit, credit, marker };
}

/** The header: in the first 80 rows, the first whose cells are names a statement's columns have. */
function headerAt(rows: readonly (readonly string[])[]) {
  for (let at = 0; at < Math.min(rows.length, 80); at += 1) {
    const cells = (rows[at] ?? [])
      .map((cell) => cell.trim())
      .filter((cell) => cell !== "");
    if (cells.length < 2) continue;
    if (cells.some((cell) => moneyOf(cell) !== undefined || readsAsDate(cell)))
      continue;
    if (new Set(cells.map((cell) => cell.toLowerCase())).size !== cells.length)
      continue;
    const roles = rolesOf(rows[at] ?? [], rows.slice(at + 1, at + 201));
    if (roles) return { at, roles };
  }
  return undefined;
}

/**
 * Their export, read as transactions, in any of the layouts banks and card issuers write: a comma,
 * a semicolon, a tab or a bar between cells, a spreadsheet's text with its sheet's name above,
 * a title block over the header; a signed amount, separate money-out and money-in columns, a Dr
 * or Cr after the amount or in a column of its own; ISO dates, numeric dates in the file's own
 * order, or month names; lakh grouping and a decimal comma. Undefined when it does not look like
 * one at all. A file cut short can end part way through a row, and "-123.45" read as "-12" is a
 * figure nobody wrote, so its last line is left out.
 *
 * Where a running balance exists, it proves each sign: amounts carry the file's own sign, and the
 * balance must follow every pair of rows it is printed on (`balanceRun`); a file that writes
 * no sign at all has each row's sign read from its balance (MM-6).
 */
export function readTransactions(
  text: string,
  options: {
    readonly cut?: boolean;
    readonly dayFirst?: boolean | undefined;
  } = {}
): ReadTransactions | undefined {
  const cut = options.cut === true;
  const whole = cut ? text.slice(0, Math.max(0, text.lastIndexOf("\n"))) : text;
  const delimiter = delimiterOf(whole);
  const rows = parseCsv(whole, delimiter);
  const found = headerAt(rows);
  if (!found) return undefined;
  const header = rows[found.at] ?? [];
  const lines = rows.slice(found.at + 1);
  const { roles } = found;
  const order = dayOrderOf(
    lines.map((cells) => cells[roles.date] ?? ""),
    options.dayFirst ?? true
  );
  const amounts =
    roles.amount === -1
      ? []
      : lines.map((cells) => moneyOf(cells[roles.amount]));
  const suffixed = amounts.some((written) => written?.marked !== undefined);
  const signed = amounts.some((written) => (written?.minor ?? 0) < 0);
  const signs: SignsBy =
    roles.amount === -1
      ? "columns"
      : roles.marker !== -1
        ? "marker"
        : suffixed
          ? "suffix"
          : signed
            ? "signed"
            : "balance";
  const transactions: Transaction[] = [];
  const skipped: number[] = [];
  lines.forEach((cells, index) => {
    const filled = cells.filter((cell) => cell.trim() !== "");
    if (filled.length < 2) return;
    if (totalsRow.test(filled[0] ?? "") && !readsAsDate(filled[0] ?? "")) {
      skipped.push(index);
      return;
    }
    const when = isoDate(cells[roles.date], order.dayFirst);
    const who = cells[roles.payee]?.trim() ?? "";
    let minor: number | undefined;
    if (roles.amount === -1) {
      const debit = moneyOf(cells[roles.debit]);
      const credit =
        roles.credit === -1 ? undefined : moneyOf(cells[roles.credit]);
      const blank = (column: number) =>
        column === -1 || (cells[column] ?? "").trim() === "";
      minor =
        (debit === undefined && !blank(roles.debit)) ||
        (credit === undefined && !blank(roles.credit))
          ? undefined
          : Math.abs(credit?.minor ?? 0) - Math.abs(debit?.minor ?? 0);
    } else {
      const written = amounts[index];
      const mark = (cells[roles.marker] ?? "").trim().toLowerCase();
      minor =
        written === undefined
          ? undefined
          : roles.marker === -1
            ? written.minor
            : /^(?:dr|d|debit|withdrawal)\.?$/u.test(mark)
              ? -Math.abs(written.minor)
              : /^(?:cr|c|credit|deposit)\.?$/u.test(mark)
                ? Math.abs(written.minor)
                : undefined;
    }
    const balance =
      roles.balance === -1 ? undefined : moneyOf(cells[roles.balance])?.minor;
    if (when === undefined || minor === undefined || who === "") {
      skipped.push(index);
      return;
    }
    transactions.push({
      index,
      date: when,
      payee: who,
      amount: minor / 100,
      balance: balance === undefined ? undefined : balance / 100,
    });
  });
  const reading: StatementReading = {
    delimiter,
    dayFirst: order.dayFirst,
    dayOrder: order.by,
    signs,
  };
  return {
    header,
    transactions:
      signs === "balance" ? signedByBalance(transactions) : transactions,
    skipped,
    cut,
    reading,
  };
}

/** Each row's sign as its balance moves from the row before, where both print one. */
function signsIn(order: readonly Transaction[]) {
  const signs = new Map<number, number>();
  for (let at = 1; at < order.length; at += 1) {
    const before = order[at - 1];
    const tx = order[at];
    if (before?.balance === undefined || tx?.balance === undefined) continue;
    const moved =
      Math.round(tx.balance * 100) - Math.round(before.balance * 100);
    const size = Math.round(Math.abs(tx.amount) * 100);
    if (size !== 0 && moved === size) signs.set(tx.index, 1);
    else if (size !== 0 && moved === -size) signs.set(tx.index, -1);
  }
  return signs;
}

/**
 * A file that writes no sign anywhere: each row's sign from its running balance, where the row
 * before carries one (MM-6). Rows newest first run the other way, so both are tried and the one
 * more pairs agree with is kept. A row nothing proves keeps the sign it was read with.
 */
function signedByBalance(
  transactions: readonly Transaction[]
): readonly Transaction[] {
  const forward = signsIn(transactions);
  const backward = signsIn(transactions.toReversed());
  const signs = backward.size > forward.size ? backward : forward;
  return transactions.map((tx) => {
    const sign = signs.get(tx.index);
    return sign === undefined
      ? tx
      : { ...tx, amount: sign * Math.abs(tx.amount) };
  });
}

// What counting finds ---------------------------------------------------------------

const dayMs = 86_400_000;

/** Who a row is to or from, for grouping: `payeeKeyOf`, as the second look keys it too. */
const payeeKey = payeeKeyOf;

function daysBetween(a: string, b: string) {
  return Math.round(Math.abs(Date.parse(b) - Date.parse(a)) / dayMs);
}

function editDistance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 3;
}

function money(value: number) {
  return Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const weekday = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

function dayName(date: string) {
  return weekday[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? "";
}

/** A second charge of the same amount by the same payee within this many days. */
const duplicateWithinDays = 3;
/** A regular charge this many times its earlier highest, and at least this much more. */
const jumpRatio = 1.5;
const jumpAtLeast = 20;
/** A first payment this large and this round. */
const largeFirstPayment = 5000;

function scanLeads(transactions: readonly Transaction[]): Lead[] {
  const out = transactions.filter((tx) => tx.amount < 0);
  const leads: Lead[] = [];
  const byPayee = new Map<string, Transaction[]>();
  for (const tx of out) {
    const key = payeeKey(tx.payee);
    byPayee.set(key, [...(byPayee.get(key) ?? []), tx]);
  }

  for (const rows of byPayee.values()) {
    rows.forEach((tx, at) => {
      const earlier = rows
        .slice(0, at)
        .find(
          (other) =>
            other.amount === tx.amount &&
            daysBetween(other.date, tx.date) <= duplicateWithinDays
        );
      if (earlier) {
        const apart = daysBetween(earlier.date, tx.date);
        leads.push({
          kind: "duplicate",
          rows: [earlier.index, tx.index],
          reason: `${tx.payee} charged ${money(tx.amount)} again ${apart === 0 ? "the same day" : `${String(apart)} day${apart === 1 ? "" : "s"} later`} (${earlier.date} and ${tx.date}). A possible double payment.`,
        });
      }
    });
  }

  const payees = [...byPayee.entries()];
  for (const [key, rows] of payees) {
    const letters = key.replaceAll(/\d/gu, "");
    if (letters.length < 6) continue;
    const regular = payees.find(([otherKey, otherRows]) => {
      if (otherKey === key || otherRows.length <= rows.length) return false;
      const otherLetters = otherKey.replaceAll(/\d/gu, "");
      if (otherLetters === letters) return false;
      return editDistance(letters, otherLetters) <= 2;
    });
    if (!regular) continue;
    const [, regularRows] = regular;
    const name = regularRows[0]?.payee ?? "";
    for (const tx of rows) {
      leads.push({
        kind: "lookalike_payee",
        like: regular[0],
        rows: [tx.index],
        reason: `"${tx.payee}" is spelled almost like "${name}", paid ${String(regularRows.length)} times, but not quite. ${money(tx.amount)} on ${tx.date}. Check it is the same supplier before anything else goes to it.`,
      });
    }
  }

  for (const rows of byPayee.values()) {
    rows.forEach((tx, at) => {
      const before = rows.slice(0, at).map((other) => Math.abs(other.amount));
      if (before.length < 2) return;
      const highest = Math.max(...before);
      const lowest = Math.min(...before);
      const value = Math.abs(tx.amount);
      if (value >= highest * jumpRatio && value - highest >= jumpAtLeast) {
        leads.push({
          kind: "price_jump",
          rows: [tx.index],
          reason: `${tx.payee} was ${money(value)} on ${tx.date}, against ${lowest === highest ? money(highest) : `${money(lowest)} to ${money(highest)}`} before. ${(value / highest).toFixed(1)} times the earlier highest.`,
        });
      }
    });
  }

  const named = new Set(
    leads.flatMap((lead) => (lead.kind === "lookalike_payee" ? lead.rows : []))
  );
  for (const rows of byPayee.values()) {
    const [only] = rows;
    if (rows.length !== 1 || !only || named.has(only.index)) continue;
    const value = Math.abs(only.amount);
    if (value >= largeFirstPayment && value % 100 === 0) {
      const day = dayName(only.date);
      const weekend = day === "Saturday" || day === "Sunday";
      leads.push({
        kind: "large_first_payment",
        rows: [only.index],
        reason: `A round ${money(value)} to ${only.payee.replace(/^transfer to /iu, "")}, a payee not paid before in this file, on ${day} ${only.date}${weekend ? ", a weekend" : ""}. Check it was meant.`,
      });
    }
  }
  return leads;
}

// What each payee is -------------------------------------------------------------------

function categoryOf(tx: Transaction, rules: LedgerRules) {
  const lower = tx.payee.toLowerCase();
  return (
    rules.categories.find((rule) => lower.includes(rule.match.toLowerCase()))
      ?.category ?? (tx.amount > 0 ? "Income" : "Other")
  );
}

/** Regular costs that are not subscriptions, whatever their cadence. */
const notASubscription =
  /\b(?:rent|lease|payroll|salar(?:y|ies)|wages?|mortgage|loan|emi|tax|vat|gst|transfer|payout|refund)\b/iu;

type Recurring = "subscription" | "usage" | "yearly";

/**
 * What charges every month, counted in code from how a payee charges: money out in at least two
 * months and at most once a month, apart from a likely duplicate. At most two amounts is a
 * subscription, so a price change still counts; more, on about the same day each month, is a usage
 * bill, such as a cloud account, which is shown beside the subscriptions and never in their total. A payee seen in one month only,
 * such as a yearly plan, counts where the model named it. Rent and pay are regular and are neither.
 */
function recurringPayees(
  transactions: readonly Transaction[],
  duplicateRepeats: ReadonlySet<number>,
  rules: LedgerRules
) {
  const byPayee = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    if (tx.amount >= 0 || duplicateRepeats.has(tx.index)) continue;
    const key = payeeKey(tx.payee);
    byPayee.set(key, [...(byPayee.get(key) ?? []), tx]);
  }
  const named = (payee: string) => {
    const lower = payee.toLowerCase();
    return rules.subscriptions.some((name) =>
      lower.includes(name.toLowerCase())
    );
  };
  const found = new Map<string, Recurring>();
  for (const [key, rows] of byPayee) {
    const payee = rows[0]?.payee ?? "";
    if (notASubscription.test(payee)) continue;
    const months = new Set(rows.map((tx) => monthOf(tx.date)));
    const amounts = new Set(rows.map((tx) => Math.round(tx.amount * 100)));
    const monthly = months.size >= 2 && rows.length === months.size;
    // A bill comes round on about the same day each month; a café visit once a month does not.
    const days = rows.map((tx) => Number(tx.date.slice(8, 10)));
    const onCycle = Math.max(...days) - Math.min(...days) <= 6;
    if (monthly && amounts.size <= 2) found.set(key, "subscription");
    else if (monthly && onCycle) found.set(key, "usage");
    else if (months.size === 1 && named(payee)) found.set(key, "yearly");
  }
  return found;
}

function monthOf(date: string) {
  return date.slice(0, 7);
}

function cents(value: number) {
  return Math.round(value * 100) / 100;
}

/** Money added up in whole cents, so a long column does not drift by a cent. */
function sumOf(amounts: readonly number[]) {
  return (
    amounts.reduce(
      (total, amount) => total + Math.round(Math.abs(amount) * 100),
      0
    ) / 100
  );
}

// Money as the person reads it -------------------------------------------------------------

const currencies = [
  { pattern: /\busd\b|us\$/iu, code: "USD", symbol: "$" },
  { pattern: /\baud\b|a\$/iu, code: "AUD", symbol: "A$" },
  { pattern: /\bcad\b|c\$/iu, code: "CAD", symbol: "C$" },
  { pattern: /\bnzd\b|nz\$/iu, code: "NZD", symbol: "NZ$" },
  { pattern: /\bsgd\b|s\$/iu, code: "SGD", symbol: "S$" },
  { pattern: /\binr\b|₹|\brs\.?\b/iu, code: "INR", symbol: "₹" },
  { pattern: /\beur\b|€/iu, code: "EUR", symbol: "€" },
  { pattern: /\bgbp\b|£/iu, code: "GBP", symbol: "£" },
  { pattern: /\$/u, code: "", symbol: "$" },
] as const;

/** The file's currency, from what its header says, or none when it does not say. */
function currencyOf(header: readonly string[]) {
  const words = header.join(" ").replaceAll("_", " ");
  const found = currencies.find(({ pattern }) => pattern.test(words));
  return { code: found?.code ?? "", symbol: found?.symbol ?? "" };
}

/** `$9,800` for a whole amount and `$2,940.17` otherwise: money keeps its cents. */
export function shownMoney(value: number, symbol: string) {
  const amount = Math.abs(value);
  const whole = Math.round(amount * 100) % 100 === 0;
  const words = amount.toLocaleString("en-US", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${value < 0 ? "-" : ""}${symbol}${words}`;
}

// What code read of the whole file --------------------------------------------------------

/**
 * What code read of their whole export at intake (MM-STATEMENT-READER): every row, not only the
 * start the model is given, so the totals a person asks for come from all of it. Worked out in
 * code from their own file, carried in the same session frame as its words, kept nowhere else.
 */
export interface StatementDigest {
  /** Rows read as transactions, and lines that did not read as one. */
  readonly rows: number;
  readonly skipped: number;
  readonly first: string;
  readonly last: string;
  readonly symbol: string;
  readonly months: readonly {
    readonly month: string;
    readonly moneyIn: number;
    readonly moneyOut: number;
  }[];
  /** The running balance's check over every row, where the file has one. */
  readonly balance?:
    | {
        readonly pairs: number;
        readonly possible: number;
        readonly breaks: number;
        readonly owed: boolean;
        readonly order: "filed" | "reversed" | "dated";
        readonly patterns: readonly string[];
      }
    | undefined;
  /** The largest payees by money out, by the key rows are grouped by. */
  readonly payees: readonly {
    readonly payee: string;
    readonly moneyOut: number;
    readonly count: number;
  }[];
  readonly reading?: StatementReading | undefined;
}

export function statementDigest(
  read: ReadTransactions
): StatementDigest | undefined {
  const { transactions } = read;
  if (transactions.length === 0) return undefined;
  const dates = transactions.map((tx) => tx.date).toSorted();
  const byMonth = new Map<string, { moneyIn: number; moneyOut: number }>();
  const byPayee = new Map<
    string,
    { payee: string; out: number; count: number }
  >();
  for (const tx of transactions) {
    const month = byMonth.get(monthOf(tx.date)) ?? { moneyIn: 0, moneyOut: 0 };
    const minor = Math.round(tx.amount * 100);
    byMonth.set(monthOf(tx.date), {
      moneyIn: month.moneyIn + Math.max(0, minor),
      moneyOut: month.moneyOut + Math.max(0, -minor),
    });
    if (minor < 0) {
      const key = payeeKey(tx.payee);
      const payee = byPayee.get(key) ?? { payee: tx.payee, out: 0, count: 0 };
      byPayee.set(key, {
        payee: payee.payee,
        out: payee.out - minor,
        count: payee.count + 1,
      });
    }
  }
  const run = balanceRun(transactions);
  return {
    rows: transactions.length,
    skipped: read.skipped.length,
    first: dates[0] ?? "",
    last: dates.at(-1) ?? "",
    symbol: currencyOf(read.header).symbol,
    months: [...byMonth.entries()]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([month, totals]) => ({
        month,
        moneyIn: totals.moneyIn / 100,
        moneyOut: totals.moneyOut / 100,
      })),
    balance: run && {
      pairs: run.pairs,
      possible: run.possible,
      breaks: run.breaks.length,
      owed: run.owed,
      order: run.order,
      patterns: balancePatterns(run).map(({ pattern, breaks }) => {
        const tx = breaks[0]?.tx;
        return `${pattern === "one_off" ? "doesn't follow" : pattern === "misprinted" ? "printed wrong" : pattern === "sign" ? "sign the other way" : pattern === "repeated" ? "listed, balance unmoved" : "rows swapped"} on ${tx?.date ?? ""}`;
      }),
    },
    payees: [...byPayee.values()]
      .toSorted((a, b) => b.out - a.out || b.count - a.count)
      .slice(0, 5)
      .map(({ payee, out, count }) => ({
        payee: shownPayee(payee),
        moneyOut: out / 100,
        count,
      })),
    reading: read.reading,
  };
}

// The spreadsheet ------------------------------------------------------------------

interface MonthTotals {
  readonly month: string;
  readonly moneyOut: number;
  readonly moneyIn: number;
  readonly subscriptions: number;
  /** The same, with a charge marked as a likely duplicate left out. */
  readonly subscriptionsWithoutDuplicates: number;
}

interface Service {
  readonly payee: string;
  readonly kind: Recurring;
  /** What it charged each month, by month, duplicates included. */
  readonly byMonth: ReadonlyMap<string, number>;
  /** What a month normally costs: the most common month. Undefined for a usage bill. */
  readonly normal: number | undefined;
  /** For a usage bill: its lowest and highest month, leaving out a spike. */
  readonly range?: { readonly low: number; readonly high: number } | undefined;
  /** Months a usage bill jumped in. */
  readonly spikes: readonly string[];
  /** Months that include a charge marked as a likely duplicate. */
  readonly duplicateMonths: readonly string[];
  readonly notes: readonly string[];
}

export interface Ledger {
  readonly sheets: readonly SheetSpecInput[];
  readonly leads: readonly Lead[];
  readonly look: SecondLook;
  readonly services: readonly Service[];
  readonly months: readonly MonthTotals[];
  readonly byCategory: readonly {
    readonly category: string;
    readonly moneyOut: number;
  }[];
  readonly currency: { readonly code: string; readonly symbol: string };
  readonly rows: number;
  readonly skipped: number;
  /** Only the start of their file was read, so `rows` and every total cover only that much. */
  readonly cut: boolean;
}

/** A column's letters, from 0: A to Z, which is as wide as a sheet here goes (26 columns). */
function columnLetter(index: number) {
  return String.fromCodePoint(65 + index);
}

/** A bar of blocks, as long as its share of the biggest, which every viewer can draw. */
function blocks(value: number, biggest: number) {
  if (biggest <= 0 || value <= 0) return "";
  return "█".repeat(Math.max(1, Math.round((value / biggest) * 12)));
}

/**
 * A ledger's sheets with no formula in them, where `officeExtras` is off (MOF6): each total keeps
 * the value code worked out, typed as before W25.
 */
export function ledgerWithoutFormulas(
  sheets: readonly SheetSpecInput[]
): SheetSpecInput[] {
  return sheets.map((sheet) => {
    const { cellFormulas, ...rest } = sheet;
    return cellFormulas === undefined &&
      sheet.columns.every((column) => column.formula === undefined)
      ? sheet
      : {
          ...rest,
          columns: sheet.columns.map((column) => {
            const { formula, ...plain } = column;
            return formula === undefined ? column : plain;
          }),
        };
  });
}

/** Their file, as tabs: every transaction, the findings, the months and the subscriptions. */
export function buildLedger(
  read: ReadTransactions,
  rules: LedgerRules,
  others: readonly OtherFile[] = []
): Ledger {
  const { transactions } = read;
  const currency = currencyOf(read.header);
  const inCurrency = {
    shown: (value: number) => shownMoney(value, currency.symbol),
  };
  const found = scanLeads(transactions);
  const asked: Lead[] = rules.flags.flatMap((flag) => {
    const rows = transactions.filter(
      (tx) =>
        tx.payee.toLowerCase().includes(flag.match.toLowerCase()) &&
        (flag.date === undefined || tx.date === flag.date)
    );
    return rows.length === 0
      ? []
      : [
          {
            kind: "asked" as const,
            rows: rows.map((tx) => tx.index),
            reason: flag.reason,
          },
        ];
  });
  const leads = [...found, ...asked];
  const duplicateRepeats = new Set(
    found.flatMap((lead) =>
      lead.kind === "duplicate" ? lead.rows.slice(1) : []
    )
  );
  const recurring = recurringPayees(transactions, duplicateRepeats, rules);
  const kindOf = (payee: string) => recurring.get(payeeKey(payee));
  const isSubscription = (payee: string) => {
    const kind = kindOf(payee);
    return kind === "subscription" || kind === "yearly";
  };
  const look = secondLook({
    transactions,
    leads,
    skipped: read.skipped.length,
    cut: read.cut,
    usageBased: new Set(
      [...recurring].flatMap(([key, kind]) => (kind === "usage" ? [key] : []))
    ),
    others,
    money: inCurrency,
  });

  const ordered = transactions.toSorted(
    (a, b) => a.date.localeCompare(b.date) || a.index - b.index
  );
  const monthsSeen = [...new Set(ordered.map((tx) => monthOf(tx.date)))];
  const amountHeader = (words: string) =>
    currency.code === "" ? words : `${words} (${currency.code})`;

  // Which finding marks which row, numbered as the Findings tab numbers them.
  const marks = new Map<number, { number: number; finding: Finding }[]>();
  look.findings.forEach((finding, at) => {
    const row = finding.kind === "duplicate" ? finding.rows.at(-1) : undefined;
    for (const index of row === undefined ? finding.rows : [row]) {
      marks.set(index, [
        ...(marks.get(index) ?? []),
        { number: at + 1, finding },
      ]);
    }
  });
  const hasBalance = ordered.some((tx) => tx.balance !== undefined);
  const transactionRows = ordered.map((tx) => [
    tx.date,
    tx.payee,
    categoryOf(tx, rules),
    cents(tx.amount),
    ...(hasBalance
      ? [tx.balance === undefined ? null : cents(tx.balance)]
      : []),
    kindOf(tx.payee) === "usage"
      ? "Usage-based"
      : isSubscription(tx.payee)
        ? "Subscription"
        : null,
    (marks.get(tx.index) ?? [])
      .map(({ number, finding }) => `#${String(number)} ${finding.label}`)
      .join("; ") || null,
  ]);
  const toneOrder = ["suspicious", "duplicate", "unusual", "check"] as const;
  const transactionTones = ordered.flatMap((tx, row) => {
    const severities = new Set(
      (marks.get(tx.index) ?? []).map(({ finding }) => finding.severity)
    );
    const tone = toneOrder.find((severity) => severities.has(severity));
    return tone ? [{ row, tone }] : [];
  });

  const sum = (rows: readonly Transaction[]) =>
    sumOf(rows.map((tx) => tx.amount));
  const months: MonthTotals[] = monthsSeen.map((month) => {
    const inMonth = ordered.filter((tx) => monthOf(tx.date) === month);
    const subscriptions = inMonth.filter(
      (tx) => tx.amount < 0 && isSubscription(tx.payee)
    );
    return {
      month,
      moneyOut: sum(inMonth.filter((tx) => tx.amount < 0)),
      moneyIn: sum(inMonth.filter((tx) => tx.amount > 0)),
      subscriptions: sum(subscriptions),
      subscriptionsWithoutDuplicates: sum(
        subscriptions.filter((tx) => !duplicateRepeats.has(tx.index))
      ),
    };
  });

  const categories = [
    ...new Set(
      ordered.filter((tx) => tx.amount < 0).map((tx) => categoryOf(tx, rules))
    ),
  ];
  const categoryMonth = (category: string, month: string) =>
    sum(
      ordered.filter(
        (tx) =>
          tx.amount < 0 &&
          monthOf(tx.date) === month &&
          categoryOf(tx, rules) === category
      )
    );
  const byCategory = categories
    .map((category) => ({
      category,
      moneyOut: sumOf(
        monthsSeen.map((month) => categoryMonth(category, month))
      ),
    }))
    .toSorted((a, b) => b.moneyOut - a.moneyOut);
  const totalOut = sumOf(months.map((month) => month.moneyOut));
  const totalIn = sumOf(months.map((month) => month.moneyIn));
  const biggestCategory = byCategory[0]?.moneyOut ?? 0;

  // Subscriptions, one service to a row, in the order they first charged.
  const servicePayees = [
    ...new Set(
      ordered
        .filter((tx) => tx.amount < 0 && kindOf(tx.payee) !== undefined)
        .map((tx) => payeeKey(tx.payee))
    ),
  ];
  const kindRank: Readonly<Record<Recurring, number>> = {
    subscription: 0,
    yearly: 1,
    usage: 2,
  };
  const findingFor = (index: number) =>
    look.findings.find((finding) => finding.rows.at(-1) === index);
  const services: Service[] = servicePayees
    .map((key): Service => {
      const rows = ordered.filter(
        (tx) => tx.amount < 0 && payeeKey(tx.payee) === key
      );
      const kind = recurring.get(key) ?? "subscription";
      const byMonth = new Map(
        monthsSeen.flatMap((month) => {
          const inMonth = rows.filter((tx) => monthOf(tx.date) === month);
          return inMonth.length === 0 ? [] : [[month, sum(inMonth)] as const];
        })
      );
      const single = new Map(
        monthsSeen.flatMap((month) => {
          const inMonth = rows.filter(
            (tx) =>
              monthOf(tx.date) === month && !duplicateRepeats.has(tx.index)
          );
          return inMonth.length === 0 ? [] : [[month, sum(inMonth)] as const];
        })
      );
      const values = [...single.values()];
      const counts = new Map<number, number>();
      for (const value of values)
        counts.set(value, (counts.get(value) ?? 0) + 1);
      const normal =
        kind === "usage"
          ? undefined
          : values.reduce<number | undefined>(
              (best, value) =>
                best === undefined ||
                (counts.get(value) ?? 0) >= (counts.get(best) ?? 0)
                  ? value
                  : best,
              undefined
            );
      const notes: string[] = [];
      for (const tx of rows) {
        if (duplicateRepeats.has(tx.index)) {
          notes.push(
            `${monthLabel(monthOf(tx.date))} includes a duplicate charge (+${inCurrency.shown(Math.abs(tx.amount))}).`
          );
        }
      }
      if (normal !== undefined) {
        for (const [month, value] of single) {
          if (Math.round(value * 100) === Math.round(normal * 100)) continue;
          notes.push(
            Math.round(value * 100) === Math.round(normal * 200)
              ? `${monthLabel(month)} is exactly double the normal ${inCurrency.shown(normal)}: a plan change or a double bill.`
              : `${monthLabel(month)} is ${inCurrency.shown(value)}, against ${inCurrency.shown(normal)} normally.`
          );
        }
      }
      if (kind === "usage") {
        const spikes = rows.filter(
          (tx) => findingFor(tx.index)?.kind === "price_jump"
        );
        const steady = rows.filter((tx) => !spikes.includes(tx));
        const amounts = steady.map((tx) => Math.abs(tx.amount));
        if (amounts.length > 0) {
          notes.push(
            `Varies with use: ${inCurrency.shown(Math.min(...amounts))} to ${inCurrency.shown(Math.max(...amounts))} a month${spikes.length > 0 ? ", apart from the spike" : ""}.`
          );
        }
        for (const tx of spikes) {
          const before = Math.max(...amounts, 0);
          notes.push(
            `${monthLabel(monthOf(tx.date))} is ${inCurrency.shown(Math.abs(tx.amount))}${before > 0 ? `, ${(Math.abs(tx.amount) / before).toFixed(1)}x the earlier highest` : ""}.`
          );
        }
      }
      if (kind === "yearly") notes.push("Charged once in this file.");
      const spikeRows = rows.filter(
        (tx) => kind === "usage" && findingFor(tx.index)?.kind === "price_jump"
      );
      const steadyAmounts = rows
        .filter((tx) => kind === "usage" && !spikeRows.includes(tx))
        .map((tx) => Math.abs(tx.amount));
      return {
        payee: rows[0]?.payee ?? key,
        kind,
        byMonth,
        normal,
        range:
          steadyAmounts.length > 0
            ? {
                low: Math.min(...steadyAmounts),
                high: Math.max(...steadyAmounts),
              }
            : undefined,
        spikes: spikeRows.map((tx) => monthOf(tx.date)),
        duplicateMonths: rows
          .filter((tx) => duplicateRepeats.has(tx.index))
          .map((tx) => monthOf(tx.date)),
        notes,
      };
    })
    .toSorted((a, b) => kindRank[a.kind] - kindRank[b.kind]);
  const fixed = services.filter((service) => service.kind !== "usage");
  const usage = services.filter((service) => service.kind === "usage");
  const monthlyFixed = fixed.filter(
    (service) => service.kind === "subscription"
  );

  const findingsRows: (string | number | null)[][] = look.findings.map(
    (finding, at) => [
      at + 1,
      finding.label,
      finding.dates.join(" & "),
      finding.payee,
      [finding.detail, ...finding.references].join(" "),
      finding.why || null,
      finding.atStake,
    ]
  );
  const span =
    ordered.length > 0
      ? `${ordered[0]?.date ?? ""} to ${ordered.at(-1)?.date ?? ""}`
      : null;
  const checkRows = look.checks.map((check) => [
    null,
    check.ok ? "Checked OK" : "Worth knowing",
    span,
    null,
    check.detail,
    null,
    null,
  ]);

  const sheets: SheetSpecInput[] = [
    {
      name: "Transactions",
      columns: [
        { header: "Date", kind: "date" },
        { header: "Description", kind: "text" },
        { header: "Category", kind: "text" },
        { header: amountHeader("Amount"), kind: "money" },
        ...(hasBalance
          ? [{ header: amountHeader("Balance"), kind: "money" as const }]
          : []),
        { header: "Recurring", kind: "text" },
        { header: "Flag (see Findings)", kind: "text" },
      ],
      rows: transactionRows,
      tones: transactionTones,
    },
    {
      name: "Findings",
      columns: [
        { header: "#", kind: "number" },
        { header: "Type (to check, not proof of fraud)", kind: "text" },
        { header: "Date(s)", kind: "text" },
        { header: "Payee", kind: "text" },
        { header: "Detail", kind: "text", wrap: true },
        { header: "Why it matters", kind: "text", wrap: true },
        { header: amountHeader("Amount at stake"), kind: "money" },
      ],
      rows: [...findingsRows, ...checkRows],
      tones: [
        ...look.findings.map((finding, row) => ({
          row,
          tone: finding.severity,
        })),
        ...look.checks.map((check, at) => ({
          row: findingsRows.length + at,
          tone: check.ok ? ("ok" as const) : ("check" as const),
        })),
      ],
    },
    monthsSeen.length <= 12
      ? {
          name: "Monthly summary",
          columns: [
            {
              header: currency.code === "" ? "Amounts" : `In ${currency.code}`,
              kind: "text",
            },
            ...monthsSeen.map((month) => ({
              header: monthLabel(month),
              kind: "money" as const,
            })),
            // Live (W25): each row's own SUM over its months, its value worked out by the file's
            // maker beside it, so a changed month changes the total in any spreadsheet.
            {
              header: "Total",
              kind: "money",
              formula:
                monthsSeen.length > 0
                  ? `=SUM(B{r}:${columnLetter(monthsSeen.length)}{r})`
                  : undefined,
            },
            { header: "Share of spending", kind: "percent" },
            { header: "Bar", kind: "text" },
          ],
          rows: [
            [
              "Income",
              ...months.map((month) => month.moneyIn),
              totalIn,
              null,
              null,
            ],
            ...byCategory.map((row) => [
              row.category,
              ...monthsSeen.map((month) => categoryMonth(row.category, month)),
              row.moneyOut,
              totalOut > 0
                ? Math.round((row.moneyOut / totalOut) * 1000) / 1000
                : 0,
              blocks(row.moneyOut, biggestCategory),
            ]),
            [
              "Total expenses",
              ...months.map((month) => month.moneyOut),
              totalOut,
              null,
              null,
            ],
            [
              "Net (income minus expenses)",
              ...months.map((month) => cents(month.moneyIn - month.moneyOut)),
              cents(totalIn - totalOut),
              null,
              null,
            ],
          ],
          tones: [
            { row: byCategory.length + 1, tone: "total" },
            { row: byCategory.length + 2, tone: "total" },
          ],
          // Live (W25): each month's Total expenses adds up the categories above it (sheet rows 3
          // on), and its Net is Income less that, each with the value code worked out kept here.
          cellFormulas: monthsSeen.flatMap((_, at) => {
            const letter = columnLetter(at + 1);
            const expensesRow = byCategory.length + 3;
            return [
              ...(byCategory.length > 0
                ? [
                    {
                      row: byCategory.length + 1,
                      column: at + 1,
                      formula: `=SUM(${letter}3:${letter}${String(expensesRow - 1)})`,
                    },
                  ]
                : []),
              {
                row: byCategory.length + 2,
                column: at + 1,
                formula: `=${letter}2-${letter}${String(expensesRow)}`,
              },
            ];
          }),
          chart:
            byCategory.length > 0
              ? {
                  kind: "bar",
                  title: "Spending by category, by month",
                  categoryColumn: 0,
                  valueColumns: monthsSeen.map((_, at) => at + 1).slice(-8),
                  firstRow: 1,
                  lastRow: byCategory.length,
                }
              : undefined,
        }
      : {
          name: "Monthly summary",
          columns: [
            { header: "Month", kind: "text" },
            { header: amountHeader("Income"), kind: "money" },
            { header: amountHeader("Expenses"), kind: "money" },
            // Live (W25): income less expenses, with its value beside it.
            {
              header: amountHeader("Net"),
              kind: "money",
              formula: "=B{r}-C{r}",
            },
          ],
          rows: months.map((month) => [
            monthLabel(month.month),
            month.moneyIn,
            month.moneyOut,
            cents(month.moneyIn - month.moneyOut),
          ]),
          chart: {
            kind: "bar",
            title: "Income and expenses by month",
            categoryColumn: 0,
            valueColumns: [1, 2],
          },
        },
  ];

  if (services.length > 0) {
    const serviceRow = (service: Service) => [
      service.payee,
      service.kind === "usage"
        ? "Usage-based (varies)"
        : service.kind === "yearly"
          ? "Yearly or one-off"
          : "Fixed subscription",
      ...monthsSeen.map((month) => service.byMonth.get(month) ?? null),
      service.normal ?? null,
      service.notes.join(" ") || null,
    ];
    const totalRow = (
      label: string,
      group: readonly Service[],
      withoutDuplicates = false
    ) => [
      label,
      null,
      ...monthsSeen.map((month) =>
        withoutDuplicates
          ? (months.find((row) => row.month === month)
              ?.subscriptionsWithoutDuplicates ?? 0)
          : sumOf(group.map((service) => service.byMonth.get(month) ?? 0))
      ),
      group.some((service) => service.normal !== undefined)
        ? sumOf(
            group
              .filter((service) => service.kind === "subscription")
              .map((service) => service.normal ?? 0)
          )
        : null,
      null,
    ];
    const anyDuplicate = months.some(
      (month) => month.subscriptions !== month.subscriptionsWithoutDuplicates
    );
    // Services are sorted monthly subscriptions, then yearly, then usage, so each group is a run of
    // rows: `live` names it by place, for a total row's SUMs (W25). Without duplicates is typed.
    const totalsWithRuns: {
      readonly cells: ReturnType<typeof totalRow>;
      readonly live?: { readonly from: number; readonly to: number };
    }[] = [
      ...(fixed.length > 0
        ? [
            {
              cells: totalRow("Fixed subscriptions total", fixed),
              live: { from: 0, to: fixed.length - 1 },
            },
          ]
        : []),
      ...(fixed.length > 0 && anyDuplicate
        ? [{ cells: totalRow("Fixed, without the duplicates", fixed, true) }]
        : []),
      ...(usage.length > 0
        ? [
            {
              cells: totalRow("Usage-based total", usage),
              live: { from: fixed.length, to: services.length - 1 },
            },
          ]
        : []),
      ...(fixed.length > 0 && usage.length > 0
        ? [
            {
              cells: totalRow("Subscriptions and usage", services),
              live: { from: 0, to: services.length - 1 },
            },
          ]
        : []),
    ];
    const totals = totalsWithRuns.map(({ cells }) => cells);
    const normalColumn = monthsSeen.length + 2;
    // Sheet rows from 2: a total's months add up its run, and its normal monthly cost adds up the
    // monthly subscriptions, which lead the sheet, as the typed figure does.
    const sumOver = (column: number, from: number, to: number) => {
      const letter = columnLetter(column);
      return `=SUM(${letter}${String(from + 2)}:${letter}${String(to + 2)})`;
    };
    const totalFormulas: { row: number; column: number; formula: string }[] =
      [];
    for (const [at, { cells, live }] of totalsWithRuns.entries()) {
      if (live === undefined) continue;
      const row = services.length + at;
      for (const month of monthsSeen.keys()) {
        totalFormulas.push({
          row,
          column: month + 2,
          formula: sumOver(month + 2, live.from, live.to),
        });
      }
      if (cells[normalColumn] !== null && monthlyFixed.length > 0) {
        totalFormulas.push({
          row,
          column: normalColumn,
          formula: sumOver(normalColumn, 0, monthlyFixed.length - 1),
        });
      }
    }
    const charted = monthlyFixed.length > 0 ? monthlyFixed : services;
    sheets.push({
      name: "Subscriptions",
      columns: [
        { header: "Service", kind: "text" },
        { header: "Type", kind: "text" },
        ...monthsSeen.map((month) => ({
          header: monthLabel(month),
          kind: "money" as const,
        })),
        { header: "Normal monthly cost", kind: "money" },
        { header: "Notes", kind: "text", wrap: true },
      ],
      rows: [...services.map(serviceRow), ...totals],
      tones: totals.map((_, at) => ({
        row: services.length + at,
        tone: "total" as const,
      })),
      cellFormulas: totalFormulas,
      chart:
        monthsSeen.length <= 8
          ? {
              kind: "bar",
              title:
                charted === monthlyFixed
                  ? "Subscriptions by month"
                  : "Recurring costs by month",
              categoryColumn: 0,
              valueColumns: monthsSeen.map((_, at) => at + 2),
              // Services are sorted monthly subscriptions first, so those charted lead the sheet.
              firstRow: 0,
              lastRow: charted.length - 1,
            }
          : undefined,
    });
  }

  return {
    sheets,
    leads,
    look,
    services,
    months,
    byCategory,
    currency,
    rows: transactions.length,
    skipped: read.skipped.length,
    cut: read.cut,
  };
}
