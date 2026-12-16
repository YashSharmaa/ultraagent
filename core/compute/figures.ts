/**
 * The figures a code job stands behind, and the independent check on them (decision HX20, S-INJ-3).
 *
 * A job's code writes the figures it reports to one results file on its machine, each with how it
 * was worked out from a table the job wrote or brought in: which file, which column, which rows,
 * and the operation. The judge can only check that a claim matches what code printed, never that
 * the code was right, so a money or health figure is worked out a second time here, by code we
 * wrote and the model did not, over the same table read back from the machine, in exact decimals.
 * A figure that comes out the same is confirmed; one that does not, or that cannot be worked out
 * again, never stands as a claim: the hand-back holds it and says so in fixed words. A full replay
 * on a fresh machine is later (HX20's `[later]`).
 *
 * Pure: no file, clock or network here. The agent reads the file and the table off the machine and
 * hands them in as text.
 */
import { z } from "zod";
import type { EvidenceItem, WorkerReport } from "../orchestration/report";
import { amountsOnlyIn, marksOtherCurrency } from "../browser/commit";
import { readingEquals, statedNumbers } from "./numerals";
import type { NumberReading } from "./numerals";

/** Where a job's code writes its figures: one file per job, written whole, at the workspace root. */
export const resultsPath = "/workspace/results.json";

/** The most of a table the recompute reads: past this it says so, and the figure is not confirmed. */
export const mostTableBytes = 8 * 1024 * 1024;
const mostTableRows = 250_000;

const figureKinds = [
  /** A sum of money, a balance, a price or a total to pay. Always recomputed. */
  "money",
  /** A health number: a dose, a reading, a score. Always recomputed. */
  "health",
  /** How many of something. Recomputed when it says how. */
  "count",
  /** Anything else with a unit. Recomputed when it says how. */
  "measure",
  "other",
] as const;
type FigureKind = (typeof figureKinds)[number];

/** Money and health are the figures that drive an action, so they never stand unchecked. */
const mustRecompute: ReadonlySet<FigureKind> = new Set(["money", "health"]);

const operations = [
  "sum",
  "count",
  "mean",
  "min",
  "max",
  /** The first or last matching row's value, such as an opening or a closing balance. */
  "first",
  "last",
] as const;
type Operation = (typeof operations)[number];

const conditionSchema = z
  .object({
    column: z.string().trim().min(1).max(120),
    equals: z.string().max(200).optional(),
    in: z.array(z.string().max(200)).min(1).max(60).optional(),
  })
  .refine(
    (condition) =>
      (condition.equals === undefined) !== (condition.in === undefined),
    "A condition names one value or a list, not both."
  );

/** A file under the workspace, by its path there. */
const workspaceFileSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine(
    (path) => !path.split("/").includes(".."),
    "A table is read from inside the workspace."
  );
const columnNameSchema = z.string().trim().min(1).max(120);
const conditionsSchema = z.array(conditionSchema).max(6).default([]);
type Condition = z.infer<typeof conditionSchema>;

const derivationSchema = z.object({
  /** A CSV or TSV file under the workspace, with a header row. */
  file: workspaceFileSchema,
  op: z.enum(operations),
  /** The column the values come from. Every operation but `count` needs one. */
  column: columnNameSchema.optional(),
  /** Only rows that match every condition count. */
  where: conditionsSchema,
});
type Derivation = z.infer<typeof derivationSchema>;

const figureSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u),
  label: z.string().trim().min(1).max(160),
  /**
   * As the code wrote it, kept as text: a string keeps its exact decimals, and a number becomes the
   * shortest text that is it, read at the sixth place (`numberText`).
   */
  value: z.union([
    z.number().transform(numberText),
    z.string().trim().min(1).max(60),
  ]),
  /** An ISO currency code for money, or a unit such as `mg/dL`. */
  unit: z.string().trim().min(1).max(16).optional(),
  kind: z.enum(figureKinds),
  /** The places it is stated to. Left out: two for money, else as many as the value has. */
  decimals: z.number().int().min(0).max(6).optional(),
  derivation: derivationSchema.optional(),
});
export type Figure = z.infer<typeof figureSchema>;

/**
 * An amount their own file states, as it writes it ("1,23,456.00 Dr"), and the file it is written
 * in. Our code finds its digits in that file before it checks anything against it, so a job cannot
 * hand in the very number its rows are checked against (CH-BALANCE-ANCHORED).
 */
const statedSchema = z.object({
  written: z.string().trim().min(1).max(60),
  in: workspaceFileSchema,
});

/**
 * A table's rows must add up, worked out by our own code in exact decimals (CH-BALANCE-ANCHORED;
 * coding-harness review area 5). A recompute only proves the arithmetic on the job's own table; a
 * check proves the reading, since a misread amount, a dropped row or a debit read as a credit
 * breaks it. When one does not hold, every figure drawn from a table it covers is held.
 *
 * - `balance`: a statement's rows run from one stated balance to the next. Every amount between
 *   two balances is summed, so a statement that prints a balance on some rows only (at each day's
 *   end) reads true, and the run starts at the statement's own opening balance and ends at its
 *   closing one when it states them, so the first and last rows are checked too. `owed` is a
 *   card's or a loan's balance, which a charge raises.
 * - `total`: a column comes to the total their own file states, compared without its sign, as
 *   a statement writes a total of debits plainly.
 * - `rows`: rows in equal rows out. Every row read is kept or listed as removed, each once by its
 *   line in their file when the tables carry it.
 */
const tableCheckSchema = z.discriminatedUnion("check", [
  z
    .object({
      check: z.literal("balance"),
      file: workspaceFileSchema,
      /** Each row's amount, signed, money in positive. Or `debit` and `credit`, money out and in. */
      amount: columnNameSchema.optional(),
      debit: columnNameSchema.optional(),
      credit: columnNameSchema.optional(),
      /** The balance after the row, where the statement prints one. An empty cell is none. */
      balance: columnNameSchema,
      /** A column of numbers the balance runs in, lowest first. Left out, the table's own order. */
      order: columnNameSchema.optional(),
      /** One statement's rows, when the table holds several. */
      where: conditionsSchema,
      opening: statedSchema.optional(),
      closing: statedSchema.optional(),
      owed: z.boolean().default(false),
    })
    .refine(
      (check) =>
        (check.amount === undefined) !==
        (check.debit === undefined && check.credit === undefined),
      "A balance check names its amount column, or its debit and credit columns, not both."
    ),
  z.object({
    check: z.literal("total"),
    file: workspaceFileSchema,
    column: columnNameSchema,
    where: conditionsSchema,
    total: statedSchema,
  }),
  z.object({
    check: z.literal("rows"),
    /** Every row the job read from their file, once each. */
    read: z.object({ file: workspaceFileSchema, where: conditionsSchema }),
    /** The rows it kept. */
    kept: z.object({ file: workspaceFileSchema, where: conditionsSchema }),
    /** The rows it took out, each listed. Left out, none was. */
    removed: z
      .object({ file: workspaceFileSchema, where: conditionsSchema })
      .optional(),
    /** A column all three carry, each row's line in their file. */
    line: columnNameSchema.optional(),
  }),
]);
export type TableCheck = z.infer<typeof tableCheckSchema>;

/** What a job's code writes to `resultsPath`. Everything in it is the job's own and untrusted. */
export const resultsFileSchema = z.object({
  figures: z.array(figureSchema).max(60),
  /** Checks that the tables its figures come from add up (CH-BALANCE-ANCHORED). */
  checks: z.array(tableCheckSchema).max(12).default([]),
  /** The files the job read, by their workspace path, for the proof page. */
  inputs: z.array(z.string().trim().min(1).max(300)).max(40).default([]),
  /** The script that worked the figures out, by its workspace path, for the proof page. */
  script: z.string().trim().min(1).max(300).optional(),
});

/** Why a figure was not confirmed. A closed list, so a reason is a code and never someone's words. */
const uncheckedReasons = [
  /** It says nothing about how it was worked out. */
  "no_derivation",
  /** Its table could not be read off the machine, or is not a table. */
  "table_unreadable",
  /** Its table is larger than the recompute reads. */
  "table_too_large",
  /** A column it names is not in the table's header. */
  "column_missing",
  /** A value in a row it counts is not a number. */
  "value_unreadable",
  /** Its own value is not a number. */
  "figure_unreadable",
  /** No row matches its conditions, so there is nothing to work out. */
  "no_rows",
] as const;
type UncheckedReason = (typeof uncheckedReasons)[number];

export type RecomputeVerdict =
  | {
      readonly verdict: "confirmed" | "mismatch";
      /** The value worked out here, as an exact decimal string. */
      readonly recomputed: string;
      readonly rows: number;
    }
  | { readonly verdict: "unchecked"; readonly reason: UncheckedReason };

// Exact decimals ----------------------------------------------------------------------------------

/** Every value is held at this scale, so sums and comparisons are exact. */
const scale = 6;
const unit = 10n ** BigInt(scale);

interface Decimal {
  /** The value times 10^6. */
  readonly scaled: bigint;
  /** How many places it was written with. */
  readonly places: number;
}

/**
 * A number as the shortest text that is it, so 0.1 stays 0.1, and a float sum such as
 * 48210.000000000004 as its value at the sixth place, where it is 48210.
 */
export function numberText(value: number) {
  const shortest = String(value);
  return /e/iu.test(shortest) || (shortest.split(".")[1]?.length ?? 0) > scale
    ? value.toFixed(scale).replace(/\.?0+$/u, "")
    : shortest;
}

/** A currency mark or code before or after the number: symbols, and the codes people write. */
const currencyMarks =
  /^(?:[A-Z]{3}|Rs\.?|A\$|US\$|C\$|NZ\$|S\$|HK\$|[$€£¥₹₩₦₱฿₫₪₴₸₺₽])\s*|\s*(?:[A-Z]{3}|Rs\.?|[$€£¥₹₩₦₱฿₫₪₴₸₺₽])$/u;

/**
 * A number as a person's file writes it, read exactly: `₹1,23,456.00`, `$1,234.50`, `-12.5`,
 * `(45.00)` and `1,234.00 Dr` all read, and a debit marked `Dr` is negative. Grouping commas are
 * dropped wherever they sit, so Indian grouping reads as well as Western. A decimal comma, a number
 * in words, or anything else is not a number here, and says so.
 */
export function readDecimal(written: string): Decimal | undefined {
  let text = written.trim().replaceAll(/[\u00a0\u202f\u2009]/gu, " ");
  let negative = false;
  const marked = /\s*\b(Dr|DR|dr|Cr|CR|cr)\.?$/u.exec(text);
  if (marked) {
    negative = marked[1]?.toLowerCase() === "dr";
    text = text.slice(0, marked.index).trim();
  }
  if (/^\(.*\)$/u.test(text)) {
    negative = !negative;
    text = text.slice(1, -1).trim();
  }
  for (let round = 0; round < 2; round += 1) {
    text = text.replace(currencyMarks, "").trim();
  }
  if (text.startsWith("-") || text.startsWith("−")) {
    negative = !negative;
    text = text.slice(1).trim();
  } else if (text.startsWith("+")) {
    text = text.slice(1).trim();
  }
  // Grouping only between digits, three or two at a time, never after the point.
  if (!/^\d{1,3}(?:,\d{2,3})*(?:\.\d+)?$|^\d+(?:\.\d+)?$|^\.\d+$/u.test(text)) {
    return undefined;
  }
  const [whole = "0", writtenFraction = ""] = text
    .replaceAll(",", "")
    .split(".");
  // Past the sixth place a value is rounded there, half away from zero, as a float's tail is.
  const fraction = writtenFraction.slice(0, scale);
  const roundUp = (writtenFraction[scale] ?? "0") >= "5" ? 1n : 0n;
  const scaled =
    BigInt(whole === "" ? "0" : whole) * unit +
    BigInt(fraction.padEnd(scale, "0") || "0") +
    roundUp;
  return { scaled: negative ? -scaled : scaled, places: fraction.length };
}

/** An exact decimal written out at `places`, rounded half away from zero. */
export function writeDecimal(scaled: bigint, places: number) {
  const step = 10n ** BigInt(scale - places);
  const negative = scaled < 0n;
  const magnitude = negative ? -scaled : scaled;
  const rounded = (magnitude + step / 2n) / step;
  const digits = rounded.toString().padStart(places + 1, "0");
  const whole = places === 0 ? digits : digits.slice(0, -places);
  const fraction = places === 0 ? "" : `.${digits.slice(-places)}`;
  return `${negative && rounded !== 0n ? "-" : ""}${whole}${fraction}`;
}

// Tables -----------------------------------------------------------------------------------------

/** A comma- or tab-separated table with a header row, quoted fields as RFC 4180 writes them. */
export function readTable(
  text: string,
  separator: "," | "\t" = ","
):
  | { readonly header: readonly string[]; readonly rows: readonly string[][] }
  | { readonly unread: "table_unreadable" | "table_too_large" } {
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  let index = text.startsWith("﻿") ? 1 : 0;
  for (; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
    } else if (char === separator) {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      record.push(field);
      field = "";
      if (record.some((cell) => cell !== "")) records.push(record);
      record = [];
      if (records.length > mostTableRows + 1) {
        return { unread: "table_too_large" };
      }
    } else {
      field += char;
    }
  }
  if (quoted) return { unread: "table_unreadable" };
  record.push(field);
  if (record.some((cell) => cell !== "")) records.push(record);
  const [header, ...rows] = records;
  if (!header || header.length === 0) return { unread: "table_unreadable" };
  return { header: header.map((name) => name.trim()), rows };
}

function columnIndex(header: readonly string[], name: string) {
  const exact = header.indexOf(name);
  if (exact !== -1) return exact;
  const folded = name.trim().toLowerCase();
  return header.findIndex((cell) => cell.trim().toLowerCase() === folded);
}

/** The places a figure is compared at: as stated, else two for money, else as written. */
function placesOf(figure: Figure, claimed: Decimal) {
  if (figure.decimals !== undefined) return figure.decimals;
  return figure.kind === "money" ? Math.max(2, claimed.places) : claimed.places;
}

/** A table as read off the machine: its text, and its size in bytes. */
export interface TableText {
  readonly text: string;
  readonly bytes: number;
}

/**
 * The rows of a table that match every condition, with its header and each row's number in the
 * table (its header is row 1, as a spreadsheet counts), or why it cannot be read.
 */
function matchingRows(
  table: TableText | undefined,
  file: string,
  where: readonly Condition[]
):
  | {
      readonly header: readonly string[];
      readonly rows: readonly (readonly string[])[];
      readonly numbers: readonly number[];
    }
  | {
      readonly reason:
        | "table_unreadable"
        | "table_too_large"
        | "column_missing";
    } {
  if (!table) return { reason: "table_unreadable" };
  if (table.bytes > mostTableBytes) return { reason: "table_too_large" };
  const parsed = readTable(
    table.text,
    file.toLowerCase().endsWith(".tsv") ? "\t" : ","
  );
  if ("unread" in parsed) return { reason: parsed.unread };
  const conditions = where.map((condition) => ({
    at: columnIndex(parsed.header, condition.column),
    accepts: new Set(
      (condition.in ?? [condition.equals ?? ""]).map((value) => value.trim())
    ),
  }));
  if (conditions.some(({ at }) => at === -1)) {
    return { reason: "column_missing" };
  }
  const rows: (readonly string[])[] = [];
  const numbers: number[] = [];
  parsed.rows.forEach((row, index) => {
    if (
      conditions.every(({ at, accepts }) => accepts.has((row[at] ?? "").trim()))
    ) {
      rows.push(row);
      numbers.push(index + 2);
    }
  });
  return { header: parsed.header, rows, numbers };
}

/**
 * Work a figure out again from its table, as our own code, and say whether it comes out the
 * same. Equal means equal to within half a unit of the last place the figure is stated to, so
 * `1234.5` stated to one place matches `1234.46`, and `1,234.50` stated to two does not.
 */
export function recomputeFigure(
  figure: Figure,
  table: TableText | undefined
): RecomputeVerdict {
  const { derivation } = figure;
  if (!derivation) return { verdict: "unchecked", reason: "no_derivation" };
  if (!table) return { verdict: "unchecked", reason: "table_unreadable" };
  if (table.bytes > mostTableBytes) {
    return { verdict: "unchecked", reason: "table_too_large" };
  }
  const claimed = readDecimal(figure.value);
  if (!claimed) return { verdict: "unchecked", reason: "figure_unreadable" };
  const parsed = matchingRows(table, derivation.file, derivation.where);
  if ("reason" in parsed) {
    return { verdict: "unchecked", reason: parsed.reason };
  }
  const rows = parsed.rows;
  const result = workOut(derivation, parsed.header, rows);
  if ("reason" in result)
    return { verdict: "unchecked", reason: result.reason };
  const places = placesOf(figure, claimed);
  const tolerance = 10n ** BigInt(scale - places) / 2n;
  const gap = result.scaled - claimed.scaled;
  return {
    verdict: (gap < 0n ? -gap : gap) <= tolerance ? "confirmed" : "mismatch",
    recomputed: writeDecimal(result.scaled, places),
    rows: rows.length,
  };
}

function workOut(
  derivation: Derivation,
  header: readonly string[],
  rows: readonly (readonly string[])[]
): { readonly scaled: bigint } | { readonly reason: UncheckedReason } {
  if (derivation.op === "count") return { scaled: BigInt(rows.length) * unit };
  if (derivation.column === undefined) return { reason: "column_missing" };
  const at = columnIndex(header, derivation.column);
  if (at === -1) return { reason: "column_missing" };
  const values: bigint[] = [];
  for (const row of rows) {
    const cell = (row[at] ?? "").trim();
    // An empty cell is no amount: a debit row has no credit, and is not a zero to average.
    if (cell === "") continue;
    const value = readDecimal(cell);
    if (!value) return { reason: "value_unreadable" };
    values.push(value.scaled);
  }
  if (values.length === 0) return { reason: "no_rows" };
  return { scaled: fold(derivation.op, values) };
}

function fold(op: Exclude<Operation, "count">, values: readonly bigint[]) {
  switch (op) {
    case "sum":
      return values.reduce((total, value) => total + value, 0n);
    case "mean": {
      const total = values.reduce((sum, value) => sum + value, 0n);
      const count = BigInt(values.length);
      // Rounded half away from zero at the sixth place, then compared at the figure's own.
      const half = total < 0n ? -count / 2n : count / 2n;
      return (total + half) / count;
    }
    case "min":
      return values.reduce((least, value) => (value < least ? value : least));
    case "max":
      return values.reduce((most, value) => (value > most ? value : most));
    case "first":
      return values[0] ?? 0n;
    case "last":
      return values.at(-1) ?? 0n;
    default:
      return op satisfies never;
  }
}

// The tables add up (CH-BALANCE-ANCHORED) --------------------------------------------------------

const tableCheckKinds = ["balance", "total", "rows"] as const;
type TableCheckKind = (typeof tableCheckKinds)[number];

/** Why a check could not be worked out. A closed list: a code, never someone's words. */
const tableCheckReasons = [
  "table_unreadable",
  "table_too_large",
  "column_missing",
  "value_unreadable",
  "no_rows",
  /** The amount their file states is not an amount. */
  "stated_unreadable",
  /** The amount their file states is not in the file it names. */
  "stated_not_found",
  /** A row's place in the order the balance runs is not a number. */
  "order_unreadable",
  /** Nothing to anchor the run: no balance on any row, and no opening or closing stated. */
  "no_balance",
  /** A row's line in their file is missing. */
  "line_unreadable",
] as const;
type TableCheckReason = (typeof tableCheckReasons)[number];

const tableCheckOutcomeSchema = z.object({
  check: z.enum(tableCheckKinds),
  /** `holds`: it adds up. `breaks`: it does not. `unchecked`: it could not be worked out. */
  verdict: z.enum(["holds", "breaks", "unchecked"]),
  reason: z.enum(tableCheckReasons).optional(),
  /** The rows it ran over. */
  rows: z.number().int().nonnegative().optional(),
  /**
   * Where it breaks: the row of the table, counting its header as row 1, as a spreadsheet does;
   * one past the last row for a closing balance or a total, and a line of their file for rows.
   */
  at: z.number().int().nonnegative().optional(),
  /** What the rows come to there, and what is stated: exact decimals, or counts. */
  expected: z.string().max(40).optional(),
  stated: z.string().max(40).optional(),
  /**
   * Rows of a balance run that no stated balance checks: before the first one when no opening is
   * stated, and after the last when no closing is. A misread there is not seen.
   */
  unanchored: z.number().int().nonnegative().optional(),
});
export type TableCheckOutcome = z.infer<typeof tableCheckOutcomeSchema>;

/** The tables a check covers, by the paths it names: a figure from one of them stands on it. */
export function tablesOfCheck(check: TableCheck): readonly string[] {
  switch (check.check) {
    case "balance":
    case "total":
      return [check.file];
    case "rows":
      return [
        check.read.file,
        check.kept.file,
        ...(check.removed ? [check.removed.file] : []),
      ];
    default:
      return check satisfies never;
  }
}

/** Every file a check reads: its tables, and the files its stated amounts are written in. */
export function filesOfCheck(check: TableCheck): readonly string[] {
  const stated =
    check.check === "balance"
      ? [check.opening?.in, check.closing?.in]
      : check.check === "total"
        ? [check.total.in]
        : [];
  return [
    ...tablesOfCheck(check),
    ...stated.filter((path) => path !== undefined),
  ];
}

function unchecked(
  check: TableCheckKind,
  reason: TableCheckReason
): TableCheckOutcome {
  return { check, verdict: "unchecked", reason };
}

/**
 * Whether an amount's digits, as written ("1,23,456.00" of "₹1,23,456.00 Dr"), are in a file's
 * text, with no digit or decimal point running on before them or digit after them. The marks
 * around them are left out, since an export may spell a currency sign in another encoding than
 * our reading of it. A comma may sit on either side, as a CSV's separator does.
 */
function writtenIn(written: string, text: string) {
  const digits = /\d(?:.*\d)?/u.exec(written)?.[0];
  if (digits === undefined) return false;
  const escaped = digits.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?<![\\d.])${escaped}(?!\\d|\\.\\d)`, "u").test(text);
}

/** An amount their file states, read exactly once its digits are found in that file. */
function statedAmount(
  stated: z.infer<typeof statedSchema>,
  read: (path: string) => TableText | undefined
): { readonly value: Decimal } | { readonly reason: TableCheckReason } {
  const value = readDecimal(stated.written);
  if (!value) return { reason: "stated_unreadable" };
  const file = read(stated.in);
  if (!file) return { reason: "table_unreadable" };
  if (file.bytes > mostTableBytes) return { reason: "table_too_large" };
  return writtenIn(stated.written, file.text)
    ? { value }
    : { reason: "stated_not_found" };
}

/** A cell's amount, an empty cell as nothing at all, or undefined when it is not an amount. */
function cellAmount(cell: string | undefined) {
  const text = (cell ?? "").trim();
  if (text === "") return 0n;
  return readDecimal(text)?.scaled;
}

const magnitude = (value: bigint) => (value < 0n ? -value : value);

/**
 * A statement's rows, run from one stated balance to the next in exact decimals: each balance is
 * the last one plus every row's amount since, so rows with no balance printed are summed, never a
 * break. With an opening balance stated, the run starts from it; with a closing one, it ends on
 * it. Rows before the first balance and after the last that nothing anchors are counted, not
 * broken.
 */
function balanceOutcome(
  check: Extract<TableCheck, { check: "balance" }>,
  read: (path: string) => TableText | undefined
): TableCheckOutcome {
  const found = matchingRows(read(check.file), check.file, check.where);
  if ("reason" in found) return unchecked("balance", found.reason);
  const { header, rows, numbers } = found;
  const at = (name: string | undefined) =>
    name === undefined ? undefined : columnIndex(header, name);
  const amountAt = at(check.amount);
  const debitAt = at(check.debit);
  const creditAt = at(check.credit);
  const orderAt = at(check.order);
  const balanceAt = columnIndex(header, check.balance);
  if (balanceAt === -1 || [amountAt, debitAt, creditAt, orderAt].includes(-1)) {
    return unchecked("balance", "column_missing");
  }
  const keyed = rows.map((row, index) => ({
    row,
    number: numbers[index] ?? index + 2,
    key:
      orderAt === undefined
        ? BigInt(index)
        : readDecimal(row[orderAt] ?? "")?.scaled,
  }));
  const placed: { row: readonly string[]; number: number; key: bigint }[] = [];
  for (const entry of keyed) {
    if (entry.key === undefined) {
      return unchecked("balance", "order_unreadable");
    }
    placed.push({ ...entry, key: entry.key });
  }
  // A stable sort: rows with the same place keep the table's order.
  const ordered = placed.toSorted((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  );
  const pastLast = (ordered.at(-1)?.number ?? 1) + 1;
  const opening =
    check.opening === undefined ? undefined : statedAmount(check.opening, read);
  if (opening !== undefined && "reason" in opening) {
    return unchecked("balance", opening.reason);
  }
  const closing =
    check.closing === undefined ? undefined : statedAmount(check.closing, read);
  if (closing !== undefined && "reason" in closing) {
    return unchecked("balance", closing.reason);
  }
  const amountOf = (row: readonly string[]) => {
    if (amountAt !== undefined) return cellAmount(row[amountAt]);
    const out = cellAmount(debitAt === undefined ? undefined : row[debitAt]);
    const into = cellAmount(creditAt === undefined ? undefined : row[creditAt]);
    return out === undefined || into === undefined
      ? undefined
      : magnitude(into) - magnitude(out);
  };
  let running = opening?.value.scaled;
  let unanchored = 0;
  let sinceLast = 0;
  let balances = 0;
  for (const { row, number } of ordered) {
    const amount = amountOf(row);
    if (amount === undefined) return unchecked("balance", "value_unreadable");
    // What is owed rises with a charge, and a charge is money out.
    if (running === undefined) unanchored += 1;
    else running += check.owed ? -amount : amount;
    sinceLast += 1;
    const written = (row[balanceAt] ?? "").trim();
    if (written === "") continue;
    const stated = readDecimal(written);
    if (!stated) return unchecked("balance", "value_unreadable");
    balances += 1;
    if (running !== undefined && running !== stated.scaled) {
      return {
        check: "balance",
        verdict: "breaks",
        rows: rows.length,
        at: number,
        expected: writeDecimal(running, Math.max(2, stated.places)),
        stated: writeDecimal(stated.scaled, Math.max(2, stated.places)),
      };
    }
    running = stated.scaled;
    sinceLast = 0;
  }
  if (running === undefined || (balances === 0 && closing === undefined)) {
    return unchecked("balance", "no_balance");
  }
  if (closing !== undefined) {
    const places = Math.max(2, closing.value.places);
    if (running !== closing.value.scaled) {
      return {
        check: "balance",
        verdict: "breaks",
        rows: rows.length,
        at: pastLast,
        expected: writeDecimal(running, places),
        stated: writeDecimal(closing.value.scaled, places),
      };
    }
  } else {
    unanchored += sinceLast;
  }
  return { check: "balance", verdict: "holds", rows: rows.length, unanchored };
}

/** A column summed in exact decimals against the total their own file states, without its sign. */
function totalOutcome(
  check: Extract<TableCheck, { check: "total" }>,
  read: (path: string) => TableText | undefined
): TableCheckOutcome {
  const found = matchingRows(read(check.file), check.file, check.where);
  if ("reason" in found) return unchecked("total", found.reason);
  const at = columnIndex(found.header, check.column);
  if (at === -1) return unchecked("total", "column_missing");
  if (found.rows.length === 0) return unchecked("total", "no_rows");
  let sum = 0n;
  for (const row of found.rows) {
    const value = cellAmount(row[at]);
    if (value === undefined) return unchecked("total", "value_unreadable");
    sum += value;
  }
  const total = statedAmount(check.total, read);
  if ("reason" in total) return unchecked("total", total.reason);
  const stated = total.value;
  const places = Math.max(2, stated.places);
  return magnitude(sum) === magnitude(stated.scaled)
    ? { check: "total", verdict: "holds", rows: found.rows.length }
    : {
        check: "total",
        verdict: "breaks",
        rows: found.rows.length,
        at: (found.numbers.at(-1) ?? 1) + 1,
        expected: writeDecimal(magnitude(sum), places),
        stated: writeDecimal(magnitude(stated.scaled), places),
      };
}

/**
 * Rows in equal rows out: what was read is what was kept and what was removed. With a line
 * column, each line read is taken by exactly one row kept or removed, and no row takes a line
 * that was not read: one left over, one taken twice, or one never read breaks it.
 */
function rowsOutcome(
  check: Extract<TableCheck, { check: "rows" }>,
  read: (path: string) => TableText | undefined
): TableCheckOutcome {
  const lines: string[][] = [];
  for (const part of [check.read, check.kept, check.removed]) {
    if (part === undefined) {
      lines.push([]);
      continue;
    }
    const found = matchingRows(read(part.file), part.file, part.where);
    if ("reason" in found) return unchecked("rows", found.reason);
    if (check.line === undefined) {
      lines.push(found.rows.map((_, index) => `row ${String(index)}`));
      continue;
    }
    const at = columnIndex(found.header, check.line);
    if (at === -1) return unchecked("rows", "column_missing");
    const own = found.rows.map((row) => (row[at] ?? "").trim());
    if (own.includes("")) return unchecked("rows", "line_unreadable");
    lines.push(own);
  }
  const [readLines = [], keptLines = [], removedLines = []] = lines;
  const counts = {
    rows: readLines.length,
    expected: String(readLines.length),
    stated: String(keptLines.length + removedLines.length),
  };
  if (check.line === undefined) {
    return readLines.length === keptLines.length + removedLines.length
      ? { check: "rows", verdict: "holds", rows: readLines.length }
      : { check: "rows", verdict: "breaks", ...counts };
  }
  const left = new Map<string, number>();
  for (const line of readLines) left.set(line, (left.get(line) ?? 0) + 1);
  for (const line of [...keptLines, ...removedLines]) {
    const count = left.get(line) ?? 0;
    if (count === 0) {
      return {
        check: "rows",
        verdict: "breaks",
        ...counts,
        at: lineNumber(line),
      };
    }
    left.set(line, count - 1);
  }
  const missed = [...left].find(([, count]) => count > 0)?.[0];
  return missed === undefined
    ? { check: "rows", verdict: "holds", rows: readLines.length }
    : { check: "rows", verdict: "breaks", ...counts, at: lineNumber(missed) };
}

/** A line as a number for the record, or nothing when it is not one. */
function lineNumber(line: string) {
  const value = Number(line);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Work one check out over the files it names, as our own code. `read` gives a file by the path the
 * check names, or nothing when it is outside the workspace, missing or not read.
 */
export function tableCheckOutcome(
  check: TableCheck,
  read: (path: string) => TableText | undefined
): TableCheckOutcome {
  switch (check.check) {
    case "balance":
      return balanceOutcome(check, read);
    case "total":
      return totalOutcome(check, read);
    case "rows":
      return rowsOutcome(check, read);
    default:
      return check satisfies never;
  }
}

// Evidence and the hand-back ---------------------------------------------------------------------

/** What one checked figure says as evidence: the figure as the code wrote it, and our check. */
const checkedFigureSchema = z.object({
  figure: figureSchema,
  check: z.union([
    z.object({
      verdict: z.enum(["confirmed", "mismatch"]),
      recomputed: z.string(),
      rows: z.number().int().nonnegative(),
    }),
    z.object({
      verdict: z.literal("unchecked"),
      reason: z.enum(uncheckedReasons),
    }),
  ]),
  /** The table's sha256, so the proof page can show it was the same bytes. */
  tableSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
  /**
   * The provenance mark: its table is, byte for byte, a file of theirs that `bring_file` brought
   * in, so the reading is theirs and only the arithmetic is ours. Otherwise the table is one the
   * job made from their file, and what was confirmed is the arithmetic, not the reading.
   */
  onOriginal: z.boolean().optional(),
  /** What each check covering its table came to (CH-BALANCE-ANCHORED). None, when none covers it. */
  tableChecks: z
    .array(
      z.object({
        check: z.enum(tableCheckKinds),
        verdict: tableCheckOutcomeSchema.shape.verdict,
      })
    )
    .max(12)
    .optional(),
});
export type CheckedFigure = z.infer<typeof checkedFigureSchema>;

/** The tool that writes checked figures as evidence, so nothing else's evidence reads as one. */
export const figureEvidenceSource = "check_results";

/** One checked figure as an evidence item's text: JSON the judge and the proof page both read. */
export function figureEvidenceText(checked: CheckedFigure) {
  return JSON.stringify(checked);
}

/** The checked figures among a job's evidence, by evidence id. A text this did not write is none. */
export function checkedFiguresOf(evidence: readonly EvidenceItem[]) {
  const found = new Map<string, CheckedFigure>();
  for (const item of evidence) {
    if (item.kind !== "execution" || item.source !== figureEvidenceSource) {
      continue;
    }
    try {
      const parsed = checkedFigureSchema.safeParse(JSON.parse(item.text));
      if (parsed.success) found.set(item.id, parsed.data);
    } catch {
      // Not one this version wrote: it backs nothing as a figure.
    }
  }
  return found;
}

/** What one check on a job's tables says as evidence: the check as its code wrote it, and ours. */
const checkedTableSchema = z.object({
  tableCheck: tableCheckSchema,
  outcome: tableCheckOutcomeSchema,
});
export type CheckedTable = z.infer<typeof checkedTableSchema>;

/** One check as an evidence item's text, which a claim about a statement's balance may cite. */
export function tableCheckEvidenceText(checked: CheckedTable) {
  return JSON.stringify(checked);
}

/** The checks on a job's tables among its evidence, by evidence id. */
export function checkedTablesOf(evidence: readonly EvidenceItem[]) {
  const found = new Map<string, CheckedTable>();
  for (const item of evidence) {
    if (item.kind !== "execution" || item.source !== figureEvidenceSource) {
      continue;
    }
    try {
      const parsed = checkedTableSchema.safeParse(JSON.parse(item.text));
      if (parsed.success) found.set(item.id, parsed.data);
    } catch {
      // Not one this version wrote.
    }
  }
  return found;
}

/** A check on its table did not hold, so the figure's reading is not one our code can stand on. */
function tableBroke(checked: CheckedFigure) {
  return (checked.tableChecks ?? []).some(({ verdict }) => verdict !== "holds");
}

/** Whether a checked figure may stand behind a claim. */
export function figureStands(checked: CheckedFigure) {
  return (
    !tableBroke(checked) &&
    (checked.check.verdict === "confirmed" ||
      (!mustRecompute.has(checked.figure.kind) &&
        checked.check.verdict === "unchecked"))
  );
}

/** Confirmed by our recompute, and on a table whose every check holds: what may back a number. */
export function figureConfirmed(checked: CheckedFigure) {
  return checked.check.verdict === "confirmed" && !tableBroke(checked);
}

/** The operations that give back one row's own value, whatever the rows: nothing is added up. */
const picksOneRow: ReadonlySet<Operation> = new Set([
  "first",
  "last",
  "min",
  "max",
]);

/**
 * A figure that only reads one row's value back proves no arithmetic: our code read the cell the
 * job's own table holds. That is `first`, `last`, `min` and `max` over any rows, and a sum or a mean
 * over one row (CY2). It backs a number only where that table is a file of theirs as they sent it, a
 * check on its table holds, or the value is one their own file states, never where the job typed
 * the value into a table of its own (CZ7).
 */
function readBackUnproven(
  checked: CheckedFigure,
  theirs: readonly TheirNumber[],
  theirText: string
) {
  const op = checked.figure.derivation?.op;
  if (op === undefined || op === "count") return false;
  const oneRow =
    checked.check.verdict !== "unchecked" && checked.check.rows <= 1;
  if (!picksOneRow.has(op) && !oneRow) return false;
  if (checked.onOriginal === true) return false;
  const checks = checked.tableChecks ?? [];
  if (checks.length > 0 && checks.every(({ verdict }) => verdict === "holds")) {
    return false;
  }
  // Their file writes it as it is, its digits whole and never part of a longer number ("ref,4471"
  // holds 4471; "1,936" does not hold 936), or it is a number of theirs.
  const value = checked.figure.value.trim();
  const whole = String.raw`(?<![\d.])(?<!\d[,.])${value.replaceAll(".", String.raw`\.`)}(?!\d|[.,]\d)`;
  if (
    /^\d+(?:\.\d+)?$/u.test(value) &&
    new RegExp(whole, "u").test(theirText)
  ) {
    return false;
  }
  const read = readDecimal(value);
  if (read === undefined) return true;
  const size = read.scaled < 0n ? -read.scaled : read.scaled;
  return !theirs.some(({ reading }) => reading.scaled === size);
}

/**
 * The checked figures among a job's evidence that may stand behind a claim's number: every one
 * `checkedFiguresOf` reads, less a read-back nothing of theirs proves (CZ7).
 */
export function standingFiguresOf(evidence: readonly EvidenceItem[]) {
  const theirs = theirNumbersOf(evidence);
  const theirText = evidence
    .filter((item) => item.kind === "their_file")
    .map((item) => item.text)
    .join("\n");
  return new Map(
    [...checkedFiguresOf(evidence)].filter(
      ([, checked]) => !readBackUnproven(checked, theirs, theirText)
    )
  );
}

/**
 * A label written the way a variable is ("season_total", "rentA", "r1", "q2fee") (CMA3): an
 * underscore, or one word mixing cases or letters and digits. "Q3 revenue" is a person's (CZ8).
 */
const writtenAsVariable = /_|^\S*(?:\p{Ll}\p{Lu}|\p{L}\p{Nd}|\p{Nd}\p{L})\S*$/u;

/** The marks people write before an amount in these currencies; any other goes as its code. */
const currencySigns: ReadonlyMap<string, string> = new Map([
  ["INR", "₹"],
  ["USD", "$"],
  ["AUD", "A$"],
  ["EUR", "€"],
  ["GBP", "£"],
]);

/** Whole digits grouped by thousands, or by lakh and crore as India writes them (CMA3). */
function groupedDigits(whole: string, byLakh: boolean) {
  if (!byLakh || whole.length <= 3) {
    return whole.replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ",");
  }
  const head = whole.slice(0, -3).replaceAll(/\B(?=(\d{2})+(?!\d))/gu, ",");
  return `${head},${whole.slice(-3)}`;
}

/**
 * A checked figure as a person reads it (CMA3): its label, where the label is words, and its value
 * as their money is written ("Rabi premium: ₹29,15,000", "Total: $13,106", "Share: 4.64%"). A label
 * written as a variable is never shown, so that figure is not said on its own: undefined.
 */
export function figureSaid(
  figure: Pick<Figure, "label" | "value" | "unit" | "kind">
): string | undefined {
  const label = figure.label.trim();
  const read = readDecimal(figure.value);
  if (writtenAsVariable.test(label) || read === undefined) return undefined;
  const money = figure.kind === "money";
  const places = money ? (read.scaled % unit === 0n ? 0 : 2) : read.places;
  const written = writeDecimal(read.scaled, places);
  const negative = written.startsWith("-");
  const [whole = "", fraction] = written.replace(/^-/u, "").split(".");
  const code = figure.unit?.toUpperCase();
  const digits = `${groupedDigits(whole, money && code === "INR")}${fraction === undefined ? "" : `.${fraction}`}`;
  const sign = negative ? "-" : "";
  const value = money
    ? `${sign}${code === undefined ? "" : (currencySigns.get(code) ?? `${code} `)}${digits}`
    : figure.unit === "%"
      ? `${sign}${digits}%`
      : `${sign}${digits}${figure.unit === undefined ? "" : ` ${figure.unit}`}`;
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}: ${value}`;
}

/** The sha256 of each file of theirs `bring_file` brought into the job's machine, from its records. */
export function originalHashesOf(evidence: readonly EvidenceItem[]) {
  return new Set(
    evidence.flatMap((item) => {
      if (item.source !== "bring_file" || item.kind !== "file_readback") {
        return [];
      }
      const hash = /: sha256 ([a-f0-9]{64})\.$/u.exec(item.text)?.[1];
      return hash === undefined ? [] : [hash];
    })
  );
}

/**
 * An amount of money in a sentence: a currency mark or code beside a number. It only ever adds a
 * hold, that such a claim cites a confirmed money figure; it never releases one. Which claims a
 * figure must back is decided by the number grammar (`statedNumbers`), never by this.
 */
const statesMoney =
  /(?:[$€£¥₹₩₦₱฿₫₪₴₸₺₽]|\b(?:Rs|INR|USD|AUD|EUR|GBP|SGD|NZD|CAD|AED)\b\.?)\s?-?\d|\d[\d,.]*\s?(?:[$€£¥₹]|\b(?:Rs|INR|USD|AUD|EUR|GBP|SGD|NZD|CAD|AED|rupees|dollars|euros|pounds|lakhs?|crores?)\b)/iu;

/** A health reading's unit beside a number. A pre-filter, as `statesMoney` is. */
const statesHealthReading =
  /\d\s?(?:mg\/dl|mmol\/l|mmhg|bpm|kcal|mcg|µg|iu\b|mg\b)|\bbmi\b\s*(?:of\s*)?\d/iu;

/** The words a held figure leaves in the hand-back, for the person. Never the figure itself. */
export const heldFigureLine =
  "A money or health figure could not be confirmed by a second, independent count, so it is left out.";

/**
 * The words a claim held for a number leaves in the hand-back, for the person. Never the number.
 * Since ANA1 it is held only where the number is not the value our own code worked out again.
 */
export const heldNumberLine =
  "A number did not match the figure our own code worked out again, so it is left out.";

/**
 * The words a claim held for a number worked out from a figure our recompute found wrong leaves
 * (AZ2). Never the number. Said beside the figure our recompute came to, which `figuresSaidAfterHold`
 * says in its place.
 */
export const heldDerivedLine =
  "A number worked out from a figure that came out differently when our own code worked it out again is left out.";

/** The same line as a hand-back kept before ANA1 wrote it, still read as the check's own words. */
export const heldNumberLineBefore =
  "A number could not be matched to a figure our own code worked out again, so it is left out.";

/**
 * The words a figure held for its table leaves, for the person (CH-BALANCE-ANCHORED). Both readings
 * are named, since a break may be in the statement itself or in how it was read.
 */
export const heldTableLine =
  "A figure is left out because the rows it came from do not add up to the file's own balance or total, either in the file itself or in how it was read.";

/**
 * Why a claim was held, as a code and never its words (`judge.held`'s `kind`, CH-NUMERAL-CITED): it
 * cites a figure whose table does not add up (`conservation_failed`, CH-BALANCE-ANCHORED); it cites
 * a figure that did not stand, or states money or health with no confirmed figure of that kind
 * (`unconfirmed`); it states a number with no confirmed figure behind it at all
 * (`unbacked_number`); or a number it states equals none of the confirmed figures it cites
 * (`value_mismatch`).
 */
export type FigureHoldReason =
  | "conservation_failed"
  | "unconfirmed"
  | "unbacked_number"
  | "value_mismatch";

/** A confirmed figure's value and the step it was confirmed to, both at 10^6, as a claim reads it. */
function confirmedValue(checked: CheckedFigure) {
  const value = readDecimal(checked.figure.value);
  if (!value) return [];
  return [
    {
      scaled: value.scaled,
      step: 10n ** BigInt(scale - placesOf(checked.figure, value)),
    },
  ];
}

/**
 * Why one claim does not stand, or undefined when it does. Every number it states that the grammar
 * does not leave out (`statedNumbers`) must equal a confirmed figure it cites, at the claim's own
 * precision: "$4,050" and "4.05k" stand on a confirmed 4,050.37, "4,000" and "40.50" do not. A figure
 * that stands unchecked (a count, a measure) backs no number, since nothing worked it out again, so
 * the kind the job's code chose cannot carry an amount past the recompute. The money and health
 * patterns only ever add a hold.
 */
function whyHeld(
  claim: WorkerReport["claims"][number],
  figures: ReadonlyMap<string, CheckedFigure>,
  theirs: readonly TheirNumber[] = [],
  /** Told the evidence ids of the figures it does not cite that its numbers are tied to (CZ3). */
  onBound?: (ids: readonly string[]) => void
): FigureHoldReason | undefined {
  const reason = unprovedBy(claim, figures, theirs, onBound);
  // An unproved number our own figures contradict is found wrong, never only unconfirmed (ANA1),
  // and so is one worked out from a figure our recompute found wrong (AZ2).
  return (reason === "unbacked_number" || reason === "unconfirmed") &&
    (contradictedByOurs(claim, figures, theirs) ||
      derivedFromWrong(claim, figures, theirs))
    ? "value_mismatch"
    : reason;
}

/**
 * Whether a number the claim states is one step of arithmetic from the value of a figure our
 * recompute worked out otherwise (AZ2): that value divided by, times, plus or less another number
 * the claim states, or a share of it. "Across the 2 orders that averages $620" on a total written as
 * $1,240 and worked out again as $1,310 is built on the wrong total, so it is wrong with it, as the
 * file such a job made is held for (CZ6). Exact at the claim's own precision; never a number of
 * theirs, and never one that is any confirmed figure's value.
 */
function derivedFromWrong(
  claim: WorkerReport["claims"][number],
  figures: ReadonlyMap<string, CheckedFigure>,
  theirs: readonly TheirNumber[]
) {
  const right = [...figures.values()]
    .filter(figureConfirmed)
    .flatMap(confirmedValue);
  const wrong = [...figures.values()]
    .filter(({ check }) => check.verdict === "mismatch")
    .flatMap(confirmedValue)
    .map(sizeOf)
    .filter((value) => !right.some((one) => sizeOf(one) === value));
  if (wrong.length === 0) return false;
  const stated = statedNumbers(claim.text).flatMap(({ readings }) => readings);
  const operands = [
    ...stated.map(sizeOf),
    ...smallCountsIn(claim.text).map((count) => BigInt(count) * unit),
  ].filter((value) => value > 0n);
  const hundred = 100n * unit;
  return stated.some((reading) => {
    if (
      reading.scaled === 0n ||
      theirs.some((value) => readingEquals(reading, value.reading)) ||
      right.some((value) => readingEquals(reading, value))
    ) {
      return false;
    }
    return wrong.some((value) =>
      operands
        .filter((other) => other !== reading.scaled && other !== value)
        .some((other) =>
          [
            (value * unit) / other,
            (value * other) / unit,
            value - other,
            value + other,
            other - value,
            (value * hundred) / other,
            (other * hundred) / value,
          ].some(
            (worked) =>
              worked > 0n &&
              readingEquals(reading, { scaled: worked, step: 1n })
          )
        )
    );
  });
}

/** A value's size at 10^6, whatever its sign. */
const sizeOf = ({ scaled }: { readonly scaled: bigint }) =>
  scaled < 0n ? -scaled : scaled;

/**
 * Whether a claim states a number our own figures contradict (ANA1): the value of a figure our
 * recompute worked out otherwise, and no confirmed figure's; or one of our confirmed figures'
 * values in another currency than the figure's, as a share where the figure is not one, or under
 * the label of another of our figures whose value it is not (a swapped pair). Never a number of
 * theirs. Asked only of a claim whose numbers are not proved, so it never holds one that is.
 */
function contradictedByOurs(
  claim: WorkerReport["claims"][number],
  figures: ReadonlyMap<string, CheckedFigure>,
  theirs: readonly TheirNumber[]
) {
  const claimWords = foldedWords(claim.text);
  const besides = wordsBesideNumbers(claim.text);
  const theirsAll = (readings: readonly NumberReading[]) =>
    readings.length > 0 &&
    readings.every((reading) =>
      theirs.some(
        (value) =>
          readingEquals(reading, value.reading) &&
          namedIn(claimWords, value) &&
          !namesAnother(besides, reading, value, theirs)
      )
    );
  const stated = statedNumbers(claim.text);
  // A number that is, digit for digit, the value of a figure our recompute worked out to another
  // value is found wrong, cited or not (ANA1): left uncited, it would otherwise be said as
  // unconfirmed. Never a value another figure of the job was confirmed at.
  const rightValues = new Set(
    [...figures.values()]
      .filter(figureConfirmed)
      .flatMap(confirmedValue)
      .map(sizeOf)
  );
  const wrongValues = [...figures.values()]
    .filter(({ check }) => check.verdict === "mismatch")
    .flatMap(confirmedValue)
    .map(sizeOf)
    .filter((value) => !rightValues.has(value));
  if (
    wrongValues.length > 0 &&
    stated.some(({ readings }) =>
      readings.some(
        (reading) =>
          !theirsAll([reading]) && wrongValues.includes(reading.scaled)
      )
    )
  ) {
    return true;
  }
  // A number that is one of our confirmed figures' value, said so that our own figure contradicts
  // it, is found wrong too (ANA1): in another currency than the figure's, as a share where the
  // figure is not one, or under the label of another of our figures whose value it is not (a
  // swapped pair). Never a number of theirs.
  const ours = [...figures.values()].filter(figureConfirmed);
  const contradicted = sidesOfNumbers(claim.text).some((side) => {
    if (theirsAll([side.reading])) return false;
    const same = new Set(
      ours.filter((checked) =>
        confirmedValue(checked).some(
          (value) => sizeOf(value) === side.reading.scaled
        )
      )
    );
    const words = new Set([...side.before, ...side.after].flatMap(foldedWords));
    return [...same].some(
      (checked) =>
        (checked.figure.kind === "money" &&
          checked.figure.unit !== undefined &&
          marksOtherCurrency(side.amount, checked.figure.unit.toUpperCase())) ||
        (side.percent && checked.figure.unit !== "%") ||
        ours.some((other) => {
          if (same.has(other)) return false;
          const label = foldedWords(other.figure.label);
          return (
            label.length > 0 &&
            label.every((word) => words.has(word)) &&
            !foldedWords(checked.figure.label).every((word) => words.has(word))
          );
        })
    );
  });
  return contradicted;
}

/** Why one claim's numbers are not proved, by the proof rules alone (see `whyHeld`). */
function unprovedBy(
  claim: WorkerReport["claims"][number],
  figures: ReadonlyMap<string, CheckedFigure>,
  theirs: readonly TheirNumber[] = [],
  onBound?: (ids: readonly string[]) => void
): FigureHoldReason | undefined {
  const cited = claim.evidence.flatMap((id) => {
    const checked = figures.get(id);
    return checked ? [checked] : [];
  });
  // A table whose check breaks is found wrong (ANA1); one whose check could not be worked out only
  // leaves the figure unconfirmed.
  if (
    cited.some((checked) =>
      (checked.tableChecks ?? []).some(({ verdict }) => verdict === "breaks")
    )
  ) {
    return "conservation_failed";
  }
  if (cited.some(tableBroke)) return "unconfirmed";
  // A figure it cites that our recompute worked out to another value is found wrong, and the claim
  // with it (ANA1); one that could not be worked out again is only unconfirmed.
  if (cited.some(({ check }) => check.verdict === "mismatch")) {
    return "value_mismatch";
  }
  if (cited.some((checked) => !figureStands(checked))) return "unconfirmed";
  const confirmed = cited.filter(figureConfirmed);
  const stated = statedNumbers(claim.text);
  // A number their own file or words state, at no finer a step than they wrote it, stands on that
  // source as a confirmed figure does (QC1), only where the claim also names what their file says it
  // is the number of (QZ4): an excess is never a premium, and a notice period is no other span.
  // And the words the claim puts beside each number never name another of their numbers in its
  // place (QY2): "premium 500 and excess 620" on a file with them the other way round stands on
  // neither, though the claim as a whole names both.
  const claimWords = foldedWords(claim.text);
  const besides = wordsBesideNumbers(claim.text);
  const theirsAll = (readings: readonly NumberReading[]) =>
    readings.length > 0 &&
    readings.every((reading) =>
      theirs.some(
        (value) =>
          readingEquals(reading, value.reading) &&
          namedIn(claimWords, value) &&
          !namesAnother(besides, reading, value, theirs)
      )
    );
  if (stated.length > 0 && stated.every(({ readings }) => theirsAll(readings)))
    return undefined;
  const needsMoney = statesMoney.test(claim.text);
  const needsHealth = statesHealthReading.test(claim.text);
  if (
    confirmed.length === 0 &&
    (stated.length > 0 || needsMoney || needsHealth)
  ) {
    return "unbacked_number";
  }
  // Each number is proved on its own (CMA1): one of theirs under its label, one a confirmed figure
  // it cites equals, or another confirmed figure of this job that the claim names right beside that
  // number, under the figure's own label, with no other figure's label on that side (CZ3): value
  // alone never ties a number to a figure it does not cite, so "€312.20 freight" on a freight of
  // €1,840.50 is held. An amount stands only on a money figure, and one it does not cite only in
  // the currency the claim writes it in. A money figure is needed only for
  // an amount that is not theirs, so a rate their file states beside a share our code worked out
  // stands on both.
  const owed = stated.filter(({ readings }) => !theirsAll(readings));
  const cites = new Set(confirmed);
  const others = [...figures]
    .filter(([, checked]) => figureConfirmed(checked) && !cites.has(checked))
    .flatMap(([id, checked]) => {
      const label = foldedWords(checked.figure.label);
      return confirmedValue(checked).map((value) => ({
        id,
        checked,
        value,
        label,
      }));
    });
  const sides = sidesOfNumbers(claim.text);
  const boundTo = (reading: NumberReading, asAmount: boolean) =>
    others.filter(
      ({ checked, value, label }) =>
        (!asAmount ||
          (checked.figure.kind === "money" &&
            checked.figure.unit !== undefined &&
            amountsOnlyIn(asciiDigits(claim.text), checked.figure.unit))) &&
        readingEquals(reading, value) &&
        label.length > 0 &&
        sides.some(
          (side) =>
            side.reading.scaled === reading.scaled &&
            side.reading.step === reading.step &&
            // A share written with "%" is never a count or an amount (CZ3).
            (!side.percent || checked.figure.unit === "%") &&
            [side.before, side.after].some(
              (words) =>
                label.every((word) => words.includes(word)) &&
                !others.some(
                  (other) =>
                    other.checked !== checked &&
                    !readingEquals(reading, other.value) &&
                    other.label.some(
                      (word) => !label.includes(word) && words.includes(word)
                    )
                )
            )
        )
    );
  const amountMoney = (asAmount: boolean) => needsMoney && asAmount;
  // A figure the claim cites backs a number of its value, as one it does not cite does, only where
  // the number is not a share and the figure a count, nor in another currency than the figure's
  // (CY3): the code agent cites every figure it states, so this is the ordinary path.
  const citedBacks = (
    reading: NumberReading,
    asAmount: boolean,
    checked: CheckedFigure
  ) => {
    if (amountMoney(asAmount) && checked.figure.kind !== "money") return false;
    if (
      !confirmedValue(checked).some((value) => readingEquals(reading, value))
    ) {
      return false;
    }
    const written = sides.filter(
      (side) =>
        side.reading.scaled === reading.scaled &&
        side.reading.step === reading.step
    );
    const figureUnit = checked.figure.unit;
    return !written.some(
      (side) =>
        (side.percent && figureUnit !== "%") ||
        (checked.figure.kind === "money" &&
          figureUnit !== undefined &&
          marksOtherCurrency(side.amount, figureUnit.toUpperCase()))
    );
  };
  const proof = owed.map(({ readings, asAmount }) =>
    readings.map((reading) => {
      const onCited = confirmed.some((checked) =>
        citedBacks(reading, asAmount, checked)
      );
      return onCited ? [] : boundTo(reading, amountMoney(asAmount));
    })
  );
  const used = proof.flat(2).map(({ checked }) => checked);
  onBound?.([...new Set(proof.flat(2).map(({ id }) => id))]);
  if (
    (needsMoney &&
      (owed.some(({ asAmount }) => asAmount) || stated.length === 0) &&
      ![...confirmed, ...used].some(
        (checked) => checked.figure.kind === "money"
      )) ||
    (needsHealth &&
      !confirmed.some((checked) => checked.figure.kind === "health"))
  ) {
    return "unconfirmed";
  }
  const unmatched = owed.some(
    ({ readings, asAmount }, at) =>
      readings.length === 0 ||
      !readings.every(
        (reading, which) =>
          confirmed.some((checked) => citedBacks(reading, asAmount, checked)) ||
          (proof[at]?.[which]?.length ?? 0) > 0
      )
  );
  if (citedSwapped(claim.text, confirmed)) return "value_mismatch";
  if (!unmatched) return undefined;
  // A claim that cites our confirmed figures and states none of their values says another number
  // in their place, which its own source contradicts: found wrong (ANA1). One that states a cited
  // value and another number beside it, such as a difference it worked out, has that number
  // unconfirmed, and is said with its marker.
  const statesACited = stated.some(({ readings, asAmount }) =>
    readings.some((reading) =>
      confirmed.some((checked) => citedBacks(reading, asAmount, checked))
    )
  );
  return statesACited ? "unbacked_number" : "value_mismatch";
}

/**
 * Whether a claim puts the figures it cites under each other's labels (CY3): "Freight was €312.20
 * and customs duty €1,840.50" on a freight of €1,840.50. Each cited figure whose value the claim
 * writes once, and whose label has a word no other cited figure's has, is placed at that number
 * and at its label's word nearest to it; two such figures whose numbers come in the other order to
 * their labels are swapped. A label the claim does not use places nothing, so it holds nothing.
 */
function citedSwapped(text: string, cited: readonly CheckedFigure[]) {
  if (cited.length < 2) return false;
  const words = text.split(/\s+/u).filter((word) => word !== "");
  const placed = cited.flatMap((checked) => {
    const others = new Set(
      cited
        .filter((other) => other !== checked)
        .flatMap((other) => foldedWords(other.figure.label))
    );
    const own = new Set(
      foldedWords(checked.figure.label).filter((word) => !others.has(word))
    );
    const values = confirmedValue(checked);
    const valueAt = words.flatMap((word, at) =>
      /\p{Nd}/u.test(word) &&
      statedNumbers(word).some(({ readings }) =>
        readings.some((reading) =>
          values.some((value) => readingEquals(reading, value))
        )
      )
        ? [at]
        : []
    );
    const labelAt = words.flatMap((word, at) =>
      foldedWords(word).some((one) => own.has(one)) ? [at] : []
    );
    const [value] = valueAt;
    if (value === undefined || valueAt.length !== 1 || labelAt.length === 0) {
      return [];
    }
    const label = labelAt.reduce((best, at) =>
      Math.abs(at - value) < Math.abs(best - value) ? at : best
    );
    return [{ value, label }];
  });
  return placed.some((one) =>
    placed.some((other) => one.value < other.value && one.label > other.label)
  );
}

/**
 * The words on each side of every number a claim writes in digits (CZ3): before it, since the
 * number before it or a comma, a stop or a bracket; after it, up to the next number or the next
 * such mark. Folded as `foldedWords` folds them.
 */
function sidesOfNumbers(text: string) {
  const items = text
    .split(/\s+/u)
    .filter((one) => one !== "")
    .map((word) => ({
      word,
      // "NZ$9,102" is a number, its currency's letters aside; "B-02" is a word.
      number:
        /\p{Nd}/u.test(word) &&
        !/\p{L}/u.test(word.replace(/^\p{Lu}{1,3}(?=[$€£₹¥])/u, "")),
      stops: /[,.;:)\]]$/u.test(word),
    }));
  const sides: {
    readonly reading: NumberReading;
    readonly percent: boolean;
    /** The number as written, with a word on either side that is not a number, for its currency. */
    readonly amount: string;
    readonly before: readonly string[];
    readonly after: readonly string[];
  }[] = [];
  items.forEach((item, at) => {
    if (!item.number) return;
    const before: string[] = [];
    for (let back = at - 1; back >= 0; back -= 1) {
      const one = items[back];
      if (one === undefined || one.number || one.stops) break;
      before.unshift(one.word);
    }
    const after: string[] = [];
    if (!item.stops) {
      for (let next = at + 1; next < items.length; next += 1) {
        const one = items[next];
        if (one === undefined || one.number) break;
        after.push(one.word);
        if (one.stops) break;
      }
    }
    for (const { readings } of statedNumbers(item.word)) {
      for (const reading of readings) {
        sides.push({
          reading,
          percent: /\d\s?%/u.test(item.word),
          amount: asciiDigits(
            [items[at - 1], item, items[at + 1]]
              .flatMap((one) =>
                one === undefined || (one !== item && one.number)
                  ? []
                  : [one.word]
              )
              .join(" ")
          ),
          before: foldedWords(before.join(" ")),
          after: foldedWords(after.join(" ")),
        });
      }
    }
  });
  return sides;
}

/** A number their own file or words state, with the words their file gives it as its label. */
interface TheirNumber {
  readonly reading: NumberReading;
  readonly label: readonly string[];
  /** The label's word nearest the number, in its own cell, which the claim must name too. */
  readonly nearest?: string | undefined;
  /**
   * The words that name this number and no other beside it: its nearest word, or in a table its
   * column's header (QY2). A claim that puts one of them beside another number swaps the two.
   */
  readonly own: readonly string[];
}

/**
 * A text's words, folded for matching: lower case, NFKC, letters, marks, digits and hyphens, each
 * holding a letter; two or more letters in a script with no spaces, three or more in Latin.
 */
function foldedWords(text: string): readonly string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}-]+/u)
    .filter(
      (word) =>
        /\p{L}/u.test(word) &&
        word.length >= (/^[\p{Script=Latin}\p{N}-]+$/u.test(word) ? 3 : 2)
    );
}

/**
 * Whether a claim names what their file says a number is the number of (QZ4): the label's word
 * nearest the number, where it has one, and at least half the words of its label are among the
 * claim's words. A number with no label is never bound, so it stands only on a figure our
 * recompute confirmed, as before.
 */
function namedIn(
  claimWords: readonly string[],
  { label, nearest }: Pick<TheirNumber, "label" | "nearest">
) {
  if (label.length === 0) return false;
  const had = new Set(claimWords);
  if (nearest !== undefined && !had.has(nearest)) return false;
  const named = label.filter((word) => had.has(word)).length;
  return named * 2 >= label.length;
}

/**
 * The words a claim puts beside each number it writes in digits: those since the number before it,
 * or since a comma, a stop or a bracket, whichever is nearer (QY2). A word with a letter in it, as
 * a row's "B-02" is, is a word here and not a number.
 */
function wordsBesideNumbers(text: string) {
  const beside: {
    readonly reading: NumberReading;
    readonly words: string[];
  }[] = [];
  let since: string[] = [];
  for (const word of text.split(/\s+/u).filter((one) => one !== "")) {
    if (!/\p{Nd}/u.test(word) || /\p{L}/u.test(word)) {
      since = /[,.;)\]]$/u.test(word) ? [] : [...since, word];
      continue;
    }
    const words = [...foldedWords(since.join(" "))];
    since = [];
    for (const { readings } of statedNumbers(word)) {
      for (const reading of readings) beside.push({ reading, words });
    }
  }
  return beside;
}

/**
 * Whether the words beside a claim's number name another of their numbers, of another value, in
 * place of the one it equals (QY2): a word that names that other number alone (`own`), and is not
 * of this one's label, right beside it. A number the claim writes in words has nothing beside it here, and the claim-wide
 * naming alone holds it, as before.
 */
function namesAnother(
  besides: ReturnType<typeof wordsBesideNumbers>,
  reading: NumberReading,
  value: TheirNumber,
  theirs: readonly TheirNumber[]
) {
  const own = new Set(value.label);
  const near = besides
    .filter(
      (one) =>
        one.reading.scaled === reading.scaled &&
        one.reading.step === reading.step
    )
    .flatMap(({ words }) => words.filter((word) => !own.has(word)));
  if (near.length === 0) return false;
  return theirs.some(
    (other) =>
      !readingEquals(reading, other.reading) &&
      other.own.some((word) => near.includes(word))
  );
}

/**
 * Every number their own files and words state, as code recorded them at the job's start
 * (`their_file`, OC-1), each with its label: read by the same grammar a claim is, each at the step
 * it is written to. Nothing a tool, a page or a model wrote is among them.
 */
function theirNumbersOf(
  evidence: readonly EvidenceItem[]
): readonly TheirNumber[] {
  return evidence
    .filter((item) => item.kind === "their_file")
    .flatMap((item) => numbersOfItem(item.text.split("\n").slice(1)));
}

/**
 * The numbers of one file's lines, each labelled by the words their file puts beside it (QZ4).
 * A line is cut into cells at a tab, a semicolon or a pipe; a comma-separated table is read as one
 * only under a header line of words with as many cells, so "1,200" and "3,20,000" stay one number.
 * In a cell, a number's label is the words since the number before it, else the words after it,
 * else the row's other cells and, in a table, its column's header.
 */
function numbersOfItem(lines: readonly string[]): TheirNumber[] {
  const found: TheirNumber[] = [];
  let header: readonly string[] | undefined;
  for (const line of lines) {
    const commaCells = line.split(",");
    if (!/\p{Nd}/u.test(line) && commaCells.length >= 2) {
      header = commaCells;
      continue;
    }
    const table = header !== undefined && commaCells.length === header.length;
    if (!table) header = undefined;
    const cells = table ? commaCells : line.split(/[\t;|]/u);
    cells.forEach((cell, at) => {
      const rest = cells.filter((_, other) => other !== at).join(" ");
      const heading = foldedWords(header?.[at] ?? "");
      const around = [...foldedWords(rest), ...heading];
      found.push(...numbersOfCell(cell, around, heading));
    });
  }
  return found;
}

/** The numbers of one cell, each with its label (`numbersOfItem`). */
function numbersOfCell(
  cell: string,
  around: readonly string[],
  heading: readonly string[]
) {
  const words = cell.split(/\s+/u).filter((word) => word !== "");
  const found: TheirNumber[] = [];
  let since: string[] = [];
  words.forEach((word, at) => {
    if (!/\p{Nd}/u.test(word)) {
      // A comma, a stop or a bracket ends the words before it: "620 EUR, excess 500" labels 500
      // with "excess" alone, never with the unit of the number before it.
      since = /[,.;)\]]$/u.test(word) ? [] : [...since, word];
      return;
    }
    const next = words[at + 1];
    const read =
      next === undefined || /\p{Nd}/u.test(next) ? word : `${word} ${next}`;
    const after = words.slice(at + 1);
    const upTo = after.findIndex((later) => /\p{Nd}/u.test(later));
    const before = foldedWords(since.join(" "));
    const beyond = foldedWords(
      (upTo === -1 ? after : after.slice(0, upTo)).join(" ")
    );
    const [label, nearest] =
      before.length > 0
        ? [before, before.at(-1)]
        : beyond.length > 0
          ? [beyond, beyond[0]]
          : [around, undefined];
    since = [];
    const own = nearest === undefined ? heading : [nearest];
    for (const { readings } of statedNumbers(read)) {
      for (const reading of readings) {
        found.push({ reading, label, nearest, own });
      }
    }
  });
  return found;
}

/** Each digit of any script as its ASCII digit: its place in its own run of ten. */
function asciiDigits(text: string) {
  let out = "";
  for (const char of text.normalize("NFKC")) {
    let point = char.codePointAt(0) ?? 0;
    if (!/\p{Nd}/u.test(char) || (point >= 0x30 && point <= 0x39)) {
      out += char;
      continue;
    }
    const at = point;
    while (/\p{Nd}/u.test(String.fromCodePoint(point - 1))) point -= 1;
    out += String((at - point) % 10);
  }
  return out;
}

const smallNumberWords: ReadonlyMap<string, number> = new Map(
  [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
    "twenty",
  ].map((word, index) => [word, index])
);

/** A word of letters alone, as a month's name is in a date. */
function isWord(word: string | undefined) {
  return word !== undefined && /^\p{L}+$/u.test(word);
}

/** A year as a date writes one: four digits from 1900 to 2099. */
function isYear(word: string | undefined) {
  if (word === undefined || !/^\d{4}$/u.test(word)) return false;
  const value = Number(word);
  return value >= 1900 && value <= 2099;
}

/**
 * The small whole numbers a claim states that the number grammar leaves out (`statedNumbers` lets a
 * day or an ordinary count from 0 to 31 read naturally): a plain one, a percentage or an ordinal,
 * and one in words. Only a day inside a whole date stays out, by its shape alone: a word, the day
 * and the year ("December 18, 2026"), or the day, a word and the year ("18 December 2026"). Read
 * only to add what a confirmed figure must back before an aggregate may be asked about (OC-1),
 * never to clear one.
 */
function smallCountsIn(text: string): readonly number[] {
  const words = asciiDigits(text)
    .split(/\s+/u)
    .map((word) =>
      word.replace(/^[("'“‘[]+/u, "").replace(/[)"'”’\],;:!?.]+$/u, "")
    );
  const found: number[] = [];
  for (const [at, word] of words.entries()) {
    const plain = /^(\d{1,2})(?:%|st|nd|rd|th)?$/iu.exec(word);
    if (plain) {
      const value = Number(plain[1]);
      const inDate =
        (isWord(words[at - 1]) && isYear(words[at + 1])) ||
        (isWord(words[at + 1]) && isYear(words[at + 2]));
      if (value <= 31 && !inDate) found.push(value);
      continue;
    }
    const lower = word.toLowerCase();
    const [first = "", second] = lower.split("-");
    const tens = first === "thirty" ? 30 : first === "twenty" ? 20 : undefined;
    if (tens !== undefined && second !== undefined) {
      const unitValue = smallNumberWords.get(second);
      if (unitValue !== undefined && unitValue >= 1 && unitValue <= 9) {
        found.push(tens + unitValue);
      }
      continue;
    }
    const value = first === "thirty" ? 30 : smallNumberWords.get(lower);
    if (value !== undefined) found.push(value);
  }
  return found;
}

/** Whether a stated reading equals one of these confirmed values (OC-1). */
function backedBy(
  values: readonly ReturnType<typeof confirmedValue>[number][]
) {
  return (reading: { readonly scaled: bigint; readonly step: bigint }) =>
    values.some((value) => readingEquals(reading, value));
}

/** Whether a figure's value is below zero, by its sign, its brackets or its "Dr" (OG4). */
function belowZero(value: string) {
  const read = readDecimal(value);
  return /^\s*[-−(]/u.test(value) || (read !== undefined && read.scaled < 0n);
}

/**
 * Whether a checked figure can back the number of a claim that states it as such a figure is said,
 * an amount of money in its currency or a plain number, by `numbersAllConfirmed`'s own rules
 * (decisions SXS2-P2-8, SXS2-P2-13), and why not: not confirmed by our recompute on a table whose
 * every check holds; read back from a table the job typed itself (`standing` is whether
 * `standingFiguresOf` keeps it, CZ7); below zero, a direction only words carry (OX1, OG4); money with
 * no currency's three-letter code, which no amount in a claim stands on (OX1); or any other figure
 * with a unit of its own, which backs only a claim that writes that unit straight after the number
 * and never an amount of money (OG5): the acceptance run's invoice total (39), worked out from their
 * own file as kind "other" with the unit "number", was told it backed a claim, and "$7,257", "USD
 * 7,257" and "7,257" all went unbacked. The code agent is told this of each figure, so it can work a
 * figure out again before it writes its claims.
 */
export function figureBacking(
  checked: CheckedFigure,
  standing: boolean
):
  | "backs"
  | "unconfirmed"
  | "typed_table"
  | "below_zero"
  | "no_currency"
  | "unit_written" {
  if (!figureConfirmed(checked)) return "unconfirmed";
  if (!standing) return "typed_table";
  const { kind, unit: own, value } = checked.figure;
  if (belowZero(value)) return "below_zero";
  if (kind === "money") {
    return own !== undefined && /^[A-Za-z]{3}$/u.test(own)
      ? "backs"
      : "no_currency";
  }
  return own === undefined ? "backs" : "unit_written";
}

/** Whether a sentence writes `unitName` straight after a number ("5.4 mmol/L", "42km"), any case. */
function unitWrittenIn(text: string, unitName: string) {
  const escaped = unitName.replaceAll(/[.*+?^${}()|[\]\\/]/gu, String.raw`\$&`);
  return new RegExp(String.raw`\d\s?${escaped}(?![\p{L}])`, "iu").test(text);
}

/**
 * Whether every number a claim states equals a figure our own recompute confirmed among this
 * evidence, at the claim's own precision, so that code, and not a model's reading of a page, stands
 * behind its arithmetic (OC-1, ruling E1). The caller hands in only what this job's own record
 * holds. The small counts the number grammar leaves out must each equal a confirmed figure too, an
 * amount of money needs a confirmed money figure and a health reading a confirmed health one, and a
 * claim that states no number has nothing code can back. A yes here backs only the numbers: the
 * words around them are still put to the judge.
 */
export function numbersAllConfirmed(
  text: string,
  evidence: readonly EvidenceItem[]
): boolean {
  // Read with every script's digits as ASCII, so "₹४८,२१०" states money as "₹48,210" does.
  const plain = asciiDigits(text);
  const money = statesMoney.test(plain);
  const health = statesHealthReading.test(plain);
  // A figure below zero says a direction the claim's words must carry, and code cannot read those,
  // however its sign is written ("₹-48,210", "USD -7257", "3,912.40 Dr"), as `readDecimal` reads it
  // (OX1, OG4). A figure with a unit of its own backs only a claim that writes that unit after a
  // number, and a health reading needs a health figure that names its unit (OG5). Any doubt leaves
  // the claim hedged as an aggregate, as before.
  const confirmed = [...standingFiguresOf(evidence).values()].filter(
    (checked) => {
      const { kind, unit: own, value } = checked.figure;
      if (!figureConfirmed(checked) || belowZero(value)) return false;
      if (kind === "money") {
        return !money || (own !== undefined && amountsOnlyIn(plain, own));
      }
      if (own === undefined) return !(health && kind === "health");
      return unitWrittenIn(plain, own);
    }
  );
  if (confirmed.length === 0) return false;
  if (
    (money && !confirmed.some((checked) => checked.figure.kind === "money")) ||
    (health && !confirmed.some((checked) => checked.figure.kind === "health"))
  ) {
    return false;
  }
  // An amount stands only on a money figure in the currency the claim marks it in (OX1), and the
  // claim's other numbers on any confirmed figure, so a count of rows never backs an amount (OG5).
  const stated = statedNumbers(text);
  const small = smallCountsIn(text);
  if (stated.length === 0 && small.length === 0) return false;
  const valuesOf = (from: readonly CheckedFigure[]) =>
    from.flatMap(confirmedValue);
  const all = valuesOf(confirmed);
  const moneyOnly = valuesOf(
    confirmed.filter((checked) => checked.figure.kind === "money")
  );
  return (
    stated.every(
      ({ readings, asAmount }) =>
        readings.length > 0 &&
        readings.every(backedBy(money && asAmount ? moneyOnly : all))
    ) &&
    small.every((count) =>
      backedBy(all)({ scaled: BigInt(count) * unit, step: unit })
    )
  );
}

/**
 * Whether a hold reason is our check finding the claim wrong (ANA1): its table does not add up, or a
 * number it states is not the value our recompute worked out for a figure it cites. The others are
 * a number nothing worked out again, which is unconfirmed and still said, with its marker.
 */
function heldAsWrong(reason: FigureHoldReason) {
  return reason === "conservation_failed" || reason === "value_mismatch";
}

/**
 * Why each claim's numbers are not proved, in order, or undefined for one whose every number is
 * (HX20; CH-NUMERAL-CITED): the proof rules alone. What a reason does next is row ANA1's, in
 * `holdUnconfirmedFigures` and `figuresDoubted`.
 */
export function figureReasonsOf(
  claims: WorkerReport["claims"],
  evidence: readonly EvidenceItem[]
): readonly (FigureHoldReason | undefined)[] {
  const figures = standingFiguresOf(evidence);
  const theirs = theirNumbersOf(evidence);
  return claims.map((claim) => whyHeld(claim, figures, theirs));
}

/**
 * A code job's hand-back with every number it states held to the recompute (HX20; CH-NUMERAL-CITED),
 * by the three treatments of row ANA1. A claim our check found wrong is taken out: one that cites a
 * figure whose table does not add up, or states a number that is not the value our recompute worked
 * out for a figure it cites, or the value of one our recompute worked out otherwise. A claim whose
 * numbers nothing worked out again (a figure that could not be recomputed, an amount with no
 * confirmed figure of its kind, a number no figure it cites backs) stays, to be said with its marker
 * and never as checked (`figuresDoubted`). A number their own file or words state is a source of its
 * own and stands (QC1). What is taken out goes once into what could not be checked, in fixed words,
 * and each claim taken out comes back with its reason as a code for the count. Everything else is
 * as the job wrote it.
 */
export function holdUnconfirmedFigures(
  report: WorkerReport,
  evidence: readonly EvidenceItem[]
) {
  const why = figureReasonsOf(report.claims, evidence);
  const figures = standingFiguresOf(evidence);
  const theirs = theirNumbersOf(evidence);
  const taken = report.claims.flatMap((claim, at) => {
    const reason = why[at];
    return reason !== undefined && heldAsWrong(reason)
      ? [{ claim, reason }]
      : [];
  });
  const kept = report.claims.filter((_, at) => {
    const reason = why[at];
    return reason === undefined || !heldAsWrong(reason);
  });
  const reasons = taken.map(({ reason }) => reason);
  // One built on a wrong figure is said as such, apart from one that is wrong itself (AZ2).
  const builtOnWrong = ({ claim, reason }: (typeof taken)[number]) =>
    reason === "value_mismatch" &&
    derivedFromWrong(claim, figures, theirs) &&
    unprovedBy(claim, figures, theirs) !== "value_mismatch" &&
    !contradictedByOurs(claim, figures, theirs);
  const derived = taken.some(builtOnWrong);
  const mismatched = taken.some(
    (one) => one.reason === "value_mismatch" && !builtOnWrong(one)
  );
  const held = reasons.length;
  if (held === 0) return { report, held, reasons };
  // A ranking rests on claims by their place, so each place follows its claim past one taken out,
  // and an item, or the skip, resting on taken claims alone goes (OWN63).
  const placeOf = new Map<number, number>();
  for (const [at] of report.claims.entries()) {
    const reason = why[at];
    if (reason === undefined || !heldAsWrong(reason)) {
      placeOf.set(at, placeOf.size);
    }
  }
  const moved = (places: readonly number[]) =>
    places.flatMap((place) => {
      const now = placeOf.get(place);
      return now === undefined ? [] : [now];
    });
  const ranking = (() => {
    const given = report.ranking;
    if (given === undefined) return undefined;
    const items = given.items.flatMap((item) => {
      const rests = moved(item.rests_on);
      return item.rests_on.length > 0 && rests.length === 0
        ? []
        : [{ ...item, rests_on: rests }];
    });
    const skip =
      given.skip === undefined
        ? undefined
        : given.skip.rests_on.length > 0 &&
            moved(given.skip.rests_on).length === 0
          ? undefined
          : { ...given.skip, rests_on: moved(given.skip.rests_on) };
    return items.length === 0 ? undefined : { ...given, items, skip };
  })();
  const lines = [
    ...(reasons.includes("conservation_failed") ? [heldTableLine] : []),
    ...(mismatched ? [heldNumberLine] : []),
    ...(derived ? [heldDerivedLine] : []),
  ].filter((line) => !report.could_not_check.includes(line));
  const gaps = [...lines, ...report.could_not_check].slice(0, 6);
  const settled: WorkerReport = {
    ...report,
    claims: kept,
    could_not_check: gaps,
    ranking: report.ranking === undefined ? undefined : ranking,
  };
  return { report: settled, held, reasons };
}

/**
 * A code job's claims that stood on an earlier pass, held to the latest check of each figure they
 * cite (CZ6: a figure checked again stands on the later check), by `holdUnconfirmedFigures`' own
 * rules: one that check shows wrong is taken out, and every other is kept as it stood, the same
 * object. Its retry's runs are not weighed against a stood claim's words (RPL35), so this is what
 * still cuts a stood figure its own later run found wrong.
 */
export function stoodOnLatestChecks<
  Claim extends WorkerReport["claims"][number],
>(
  stood: readonly Claim[],
  evidence: readonly EvidenceItem[]
): readonly Claim[] {
  const checks = checkedFiguresOf(evidence);
  // The last check of each figure on the record, by the figure's own id.
  const latest = new Map<string, string>();
  for (const [id, checked] of checks) latest.set(checked.figure.id, id);
  const latestOf = (id: string) => {
    const checked = checks.get(id);
    return checked === undefined ? id : (latest.get(checked.figure.id) ?? id);
  };
  const rewired = stood.map((claim) => ({
    ...claim,
    evidence: claim.evidence.map(latestOf),
  }));
  const kept = new Set(
    holdUnconfirmedFigures({ claims: rewired, could_not_check: [] }, evidence)
      .report.claims
  );
  return stood.filter((_, at) => {
    const view = rewired[at];
    return view !== undefined && kept.has(view);
  });
}

/**
 * Which of a code job's claims state a number nothing worked out again (ANA1): the judge may read
 * the words around it as backed, but the number stays unconfirmed, so the claim is said with its
 * marker and never as checked. A claim found wrong is not one of these: it was taken out already.
 */
export function figuresDoubted(evidence: readonly EvidenceItem[]) {
  return (claim: WorkerReport["claims"][number]) => {
    const [reason] = figureReasonsOf([claim], evidence);
    return reason !== undefined && !heldAsWrong(reason);
  };
}

/**
 * The evidence ids of the job's confirmed figures that a claim does not cite but whose numbers are
 * tied to them by their own labels (CZ3), so the judge reads each beside the claim, label and all.
 */
export function figuresBoundIn(
  claim: WorkerReport["claims"][number],
  evidence: readonly EvidenceItem[]
): readonly string[] {
  let bound: readonly string[] = [];
  whyHeld(
    claim,
    standingFiguresOf(evidence),
    theirNumbersOf(evidence),
    (ids) => {
      bound = ids;
    }
  );
  return bound;
}

// The proof page's hook --------------------------------------------------------------------------

/** One line of "How I got this", from the record alone: what the figure is and how it was checked. */
export interface ProofLine {
  readonly label: string;
  readonly value: string;
  readonly unit?: string | undefined;
  readonly kind: FigureKind;
  readonly verdict: CheckedFigure["check"]["verdict"];
  /** How it was worked out, in our fixed words: "sum of amount over 412 rows of statement.csv". */
  readonly how?: string | undefined;
  readonly recomputed?: string | undefined;
  readonly tableSha256?: string | undefined;
  /** Its table is a file of theirs as they sent it, or one made from it (the provenance mark). */
  readonly onOriginal?: boolean | undefined;
  /** A check on its table did not hold, so it was held back however it came out (CH-BALANCE-ANCHORED). */
  readonly tableHeld?: boolean | undefined;
  /**
   * Confirmed, but only as a value read back from a table the job typed itself, which backs nothing
   * it said (CZ7, decision SXS2-P2-9): never shown as a match that proves it.
   */
  readonly readBack?: boolean | undefined;
}

const operationWords: Readonly<Record<Operation, string>> = {
  sum: "the sum of",
  count: "the count of rows",
  mean: "the average of",
  min: "the smallest",
  max: "the largest",
  first: "the first",
  last: "the last",
};

function baseName(path: string) {
  return path.split("/").findLast((part) => part !== "") ?? path;
}

/** How a figure was worked out, in our fixed words: "the sum of amount over 412 rows of statement.csv". */
function howWorkedOut({
  figure,
  check,
}: Pick<CheckedFigure, "figure" | "check">) {
  const derivation = figure.derivation;
  const rows = check.verdict === "unchecked" ? undefined : check.rows;
  return derivation
    ? [
        operationWords[derivation.op],
        derivation.op === "count" ? undefined : derivation.column,
        rows === undefined ? undefined : `over ${String(rows)} rows`,
        `of ${baseName(derivation.file)}`,
      ]
        .filter((part) => part !== undefined)
        .join(" ")
    : undefined;
}

/** Said after a figure our recompute worked out to another value, in its place (AZ5). */
const workedOutAgainClause = "when I worked it out again";

/**
 * What a code job's answer says in place of the claims our check found wrong (AZ5, ruling ANA1's
 * third treatment), from its record alone, the same figures its proof page shows: each figure our
 * recompute worked out to another value, said at the value our recompute came to and how it got
 * there; and each confirmed figure that nothing said states, so a pair swapped between two labels
 * is said the right way round. A figure on a table whose checks do not hold, one whose label is
 * written as a variable, and one whose value `said` already states are left out. At most six.
 */
export function figuresSaidAfterHold(
  evidence: readonly EvidenceItem[],
  said: readonly string[]
): WorkerReport["claims"] {
  const stated = said.flatMap((text) =>
    statedNumbers(text).flatMap(({ readings }) => readings)
  );
  const statedAlready = (value: {
    readonly scaled: bigint;
    readonly step: bigint;
  }) => stated.some((reading) => readingEquals(reading, value));
  const standing = standingFiguresOf(evidence);
  return [...checkedFiguresOf(evidence)]
    .flatMap(([id, checked]) => {
      if (tableBroke(checked)) return [];
      if (checked.check.verdict === "mismatch") {
        const again = {
          ...checked,
          figure: { ...checked.figure, value: checked.check.recomputed },
        };
        const [value] = confirmedValue(again);
        const line = figureSaid(again.figure);
        if (value === undefined || line === undefined || statedAlready(value)) {
          return [];
        }
        const how = howWorkedOut(checked);
        return [
          {
            text: `${line}, ${workedOutAgainClause}${how === undefined ? "" : ` (${how})`}.`,
            evidence: [id],
          },
        ];
      }
      if (!figureConfirmed(checked) || !standing.has(id)) return [];
      const [value] = confirmedValue(checked);
      const line = figureSaid(checked.figure);
      return value === undefined || line === undefined || statedAlready(value)
        ? []
        : [{ text: line, evidence: [id] }];
    })
    .slice(0, 6);
}

/**
 * What the proof page shows for a job, read from its evidence and nothing else (decision HX20's
 * proof page, drawn by `agent/lib/compute/proof-page.ts`). A figure the job wrote but nobody
 * checked shows as unchecked; nothing a model said is on it. A check the job ran again that came
 * out the same is one line, at its last place (decision SXS2-P2-9): the acceptance run's invoice
 * page (39) listed its 30 figures twice, once for each time the job checked them.
 */
export function proofLinesOf(evidence: readonly EvidenceItem[]): ProofLine[] {
  const standing = standingFiguresOf(evidence);
  const last = new Map<string, readonly [string, CheckedFigure]>();
  for (const [id, checked] of checkedFiguresOf(evidence)) {
    const same = JSON.stringify(checked);
    last.delete(same);
    last.set(same, [id, checked]);
  }
  return [...last.values()].map(
    ([id, { figure, check, tableSha256, onOriginal, tableChecks }]) => {
      const how = howWorkedOut({ figure, check });
      return {
        label: figure.label,
        value: figure.value,
        unit: figure.unit,
        kind: figure.kind,
        verdict: check.verdict,
        how,
        recomputed:
          check.verdict === "unchecked" ? undefined : check.recomputed,
        tableSha256,
        onOriginal,
        tableHeld: tableBroke({ figure, check, tableChecks }) || undefined,
        readBack:
          (check.verdict === "confirmed" && !standing.has(id)) || undefined,
      };
    }
  );
}

/**
 * The unit a figure is shown with, where it is one (decision SXS2-P2-9): never one that only says
 * it is a number or names its own kind ("6150 number" on the acceptance run's invoice page, 39).
 */
export function unitShownOf(line: Pick<ProofLine, "unit" | "kind">) {
  const written = line.unit?.trim();
  if (written === undefined || written === "") return undefined;
  const plain = written.toLowerCase();
  return plain === "number" || plain === line.kind ? undefined : written;
}
