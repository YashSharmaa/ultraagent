/**
 * Mutation testing for the checks on a job's tables (CH-BALANCE-ANCHORED; coding-harness review
 * area 5). One fault at a time is planted in a table a job's code wrote, as a parser that misread
 * their file would have written it: an amount misread, a debit read as a credit, a row lost, a row
 * the cleaning dropped, or a copy kept. The job's figures are worked out again from the altered
 * table, as its code would have, so our recompute confirms every one of them, as it does today.
 * Then what `check_results` runs is run: the checks, and the hold on every figure a broken check
 * covers. A fault is caught when a check covering a table it touched does not hold.
 *
 * The tables are whatever the job's code wrote: the in-repo test's, or the ready scripts' own on
 * the real runner. Made-up data only.
 */
import {
  readTable,
  recomputeFigure,
  tableCheckOutcome,
  tablesOfCheck,
} from "@core/compute/figures";
import type {
  CheckedFigure,
  resultsFileSchema,
  TableCheckOutcome,
  TableText,
} from "@core/compute/figures";
import type { z } from "zod";

type ResultsFile = z.infer<typeof resultsFileSchema>;

/** A job's own record: its tables and their files by workspace path, and its results file. */
export interface JobTables {
  readonly name: string;
  /** Every table and file of theirs a figure or a check names, by its workspace path. */
  readonly files: ReadonlyMap<string, string>;
  readonly results: ResultsFile;
}

/**
 * How a misread amount shows in one table's row: the amount column, and the columns the job's code
 * worked out from it (review.py's `spend` and `income`, clean.py's `net_spend`), so a planted
 * misread is one the job's code would have carried through the row.
 */
export interface AmountColumns {
  readonly amount: string;
  readonly derived?: (
    amountMinor: bigint,
    row: Readonly<Record<string, string>>
  ) => Readonly<Record<string, string>>;
}

export type FaultKind =
  /** An amount misread by δ. */
  | "misread"
  /** A debit read as a credit, or the other way. */
  | "sign"
  /** A row their file has that the reading lost: gone from every table. */
  | "lost"
  /** A row read and then dropped by the cleaning, listed nowhere. */
  | "dropped"
  /** A copy the cleaning should have removed, kept. */
  | "kept_copy";

export interface Fault {
  readonly kind: FaultKind;
  /** The table it is planted in, by workspace path. */
  readonly table: string;
  /** The data row it hits, from 0, in the table's own order. */
  readonly row: number;
  /** For a misread: by how much, in minor units (cents, paise). Never 0. */
  readonly delta?: bigint;
}

export interface FaultResult {
  readonly fault: Fault;
  /** The checks that did not hold, by kind. */
  readonly brokeBy: readonly TableCheckOutcome["check"][];
  /** Every figure on a table a broken check covers is held, and today none is. */
  readonly heldFigures: number;
  /** What today's recompute alone holds: confirmed figures only, since they were worked out again. */
  readonly heldToday: number;
  /** The row it hit, as the table's first or last data row. */
  readonly end: "first" | "last" | undefined;
}

/** A CSV field: one with a comma, a quote or a line break quoted. */
function csvCell(value: string) {
  return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** A table back to CSV text. */
function writeCsv(
  header: readonly string[],
  rows: readonly (readonly string[])[]
) {
  return `${[header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

function parsed(text: string) {
  const table = readTable(text);
  if ("unread" in table) throw new Error(`unreadable table: ${table.unread}`);
  return table;
}

/** Minor units from a table's decimal text, and back, at two places. */
function minorOf(text: string) {
  const negative = text.trim().startsWith("-");
  const [whole = "0", fraction = ""] = text
    .trim()
    .replace(/^-/u, "")
    .split(".");
  const value =
    BigInt(whole || "0") * 100n +
    BigInt(fraction.padEnd(2, "0").slice(0, 2) || "0");
  return negative ? -value : value;
}
export function minorText(minor: bigint) {
  const negative = minor < 0n;
  const magnitude = negative ? -minor : minor;
  const whole = magnitude / 100n;
  const fraction = String(magnitude % 100n).padStart(2, "0");
  return `${negative ? "-" : ""}${String(whole)}.${fraction}`;
}

/** One table's rows as records by column name, and back. */
function recordsOf(text: string) {
  const { header, rows } = parsed(text);
  return {
    header,
    records: rows.map((row) =>
      Object.fromEntries(header.map((name, at) => [name, row[at] ?? ""]))
    ),
  };
}
function textOf(
  header: readonly string[],
  records: readonly Readonly<Record<string, string>>[]
) {
  return writeCsv(
    header,
    records.map((record) => header.map((name) => record[name] ?? ""))
  );
}

/**
 * The tables after one fault, as the job's code would have written them. `rowsCheck` names the
 * read, kept and removed tables and their line column, for the faults that move a row between
 * them.
 */
function plant(
  job: JobTables,
  fault: Fault,
  amounts: ReadonlyMap<string, AmountColumns>,
  rowsCheck?: {
    readonly read: string;
    readonly kept: string;
    readonly removed: string;
    readonly line: string;
  }
) {
  const files = new Map(job.files);
  const text = files.get(fault.table);
  if (text === undefined) throw new Error(`no table ${fault.table}`);
  const { header, records } = recordsOf(text);
  const target = records[fault.row];
  if (target === undefined) throw new Error(`no row ${String(fault.row)}`);
  const columns = amounts.get(fault.table);
  const withAmount = (
    record: Readonly<Record<string, string>>,
    minor: bigint
  ) => ({
    ...record,
    [columns?.amount ?? "amount"]: minorText(minor),
    ...columns?.derived?.(minor, record),
  });
  const amountOf = (record: Readonly<Record<string, string>>) =>
    minorOf(record[columns?.amount ?? "amount"] ?? "0");
  switch (fault.kind) {
    case "misread":
      records[fault.row] = withAmount(
        target,
        amountOf(target) + (fault.delta ?? 1n)
      );
      break;
    case "sign":
      records[fault.row] = withAmount(target, -amountOf(target));
      break;
    case "dropped":
      records.splice(fault.row, 1);
      break;
    case "lost": {
      records.splice(fault.row, 1);
      // The reading never saw it, so it is not among the rows read either.
      if (rowsCheck !== undefined && rowsCheck.line in target) {
        const read = recordsOf(files.get(rowsCheck.read) ?? "");
        files.set(
          rowsCheck.read,
          textOf(
            read.header,
            read.records.filter(
              (record) => record[rowsCheck.line] !== target[rowsCheck.line]
            )
          )
        );
      }
      break;
    }
    case "kept_copy": {
      // A row the cleaning removed as an exact copy is kept instead: the row it copies, again, on
      // the copy's own line. Which copy: the fault's row, counted among the copies.
      if (rowsCheck === undefined)
        throw new Error("kept_copy needs the rows check");
      const removed = recordsOf(files.get(rowsCheck.removed) ?? "");
      const copies = removed.records.filter((record) =>
        /exact copy of line \d+/iu.test(record.why ?? "")
      );
      const copy = copies[fault.row % Math.max(1, copies.length)];
      const of = /exact copy of line (\d+)/iu.exec(copy?.why ?? "")?.[1];
      const at = records.findIndex((record) => record[rowsCheck.line] === of);
      const original = records[at];
      if (copy === undefined || original === undefined) {
        throw new Error("no copy was removed");
      }
      files.set(
        rowsCheck.removed,
        textOf(
          removed.header,
          removed.records.filter((record) => record !== copy)
        )
      );
      records.splice(at + 1, 0, {
        ...original,
        [rowsCheck.line]: copy[rowsCheck.line] ?? "",
      });
      break;
    }
    default:
      throw new Error(`unknown fault ${String(fault.kind satisfies never)}`);
  }
  files.set(fault.table, textOf(header, records));
  return files;
}

function readerOf(files: ReadonlyMap<string, string>) {
  return (path: string): TableText | undefined => {
    const text = files.get(path);
    return text === undefined
      ? undefined
      : { text, bytes: new TextEncoder().encode(text).byteLength };
  };
}

/**
 * What `check_results` makes of a job's record: each figure worked out again and marked with what
 * each check covering its table came to. With `withChecks` false, as today: no check runs.
 */
export function checkJob(
  results: ResultsFile,
  files: ReadonlyMap<string, string>,
  withChecks: boolean
) {
  const read = readerOf(files);
  const outcomes = withChecks
    ? results.checks.map((check) => ({
        check,
        outcome: tableCheckOutcome(check, read),
        covers: new Set(tablesOfCheck(check)),
      }))
    : [];
  const figures: CheckedFigure[] = results.figures.map((figure) => {
    const file = figure.derivation?.file;
    const covering = outcomes.filter(
      ({ covers }) => file !== undefined && covers.has(file)
    );
    const checked: CheckedFigure = {
      figure,
      check: recomputeFigure(
        figure,
        file === undefined ? undefined : read(file)
      ),
    };
    if (covering.length > 0) {
      checked.tableChecks = covering.map(({ check, outcome }) => ({
        check: check.check,
        verdict: outcome.verdict,
      }));
    }
    return checked;
  });
  return { outcomes, figures };
}

/** The job's figures as its code would have worked them out from these tables. */
function figuresFrom(
  results: ResultsFile,
  files: ReadonlyMap<string, string>
): ResultsFile {
  const read = readerOf(files);
  return {
    ...results,
    figures: results.figures.map((figure) => {
      const file = figure.derivation?.file;
      const check = recomputeFigure(
        figure,
        file === undefined ? undefined : read(file)
      );
      return check.verdict === "unchecked"
        ? figure
        : { ...figure, value: check.recomputed };
    }),
  };
}

const heldBy = (figures: readonly CheckedFigure[]) =>
  figures.filter(
    (checked) =>
      checked.check.verdict !== "confirmed" ||
      (checked.tableChecks ?? []).some(({ verdict }) => verdict !== "holds")
  ).length;

/** Plant each fault on its own, and say what caught it. */
export function runFaults(input: {
  readonly job: JobTables;
  readonly faults: readonly Fault[];
  readonly amounts: ReadonlyMap<string, AmountColumns>;
  readonly rowsCheck?: Parameters<typeof plant>[3];
}): FaultResult[] {
  return input.faults.map((fault) => {
    const files = plant(input.job, fault, input.amounts, input.rowsCheck);
    const results = figuresFrom(input.job.results, files);
    const today = checkJob(results, files, false);
    const after = checkJob(results, files, true);
    const touched = new Set([
      fault.table,
      ...(input.rowsCheck === undefined
        ? []
        : [input.rowsCheck.read, input.rowsCheck.removed]),
    ]);
    const brokeBy = after.outcomes
      .filter(
        ({ outcome, covers }) =>
          outcome.verdict !== "holds" &&
          [...touched].some((path) => covers.has(path))
      )
      .map(({ outcome }) => outcome.check);
    const rows = recordsOf(input.job.files.get(fault.table) ?? "").records
      .length;
    return {
      fault,
      brokeBy: [...new Set(brokeBy)],
      heldFigures: heldBy(after.figures),
      heldToday: heldBy(today.figures),
      end:
        fault.row === 0 ? "first" : fault.row === rows - 1 ? "last" : undefined,
    };
  });
}

/** mulberry32: the same faults on every machine for one seed. */
export function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    int: (low: number, high: number) =>
      low + Math.floor(next() * (high - low + 1)),
    pick: <T>(items: readonly T[]): T => {
      const item = items[Math.floor(next() * items.length)];
      if (item === undefined) throw new Error("nothing to pick from");
      return item;
    },
    shuffle: <T>(items: readonly T[]) => {
      const copy = [...items];
      for (let index = copy.length - 1; index > 0; index -= 1) {
        const other = Math.floor(next() * (index + 1));
        const here = copy[index];
        const there = copy[other];
        if (here === undefined || there === undefined) continue;
        copy[index] = there;
        copy[other] = here;
      }
      return copy;
    },
  };
}

/** `count` faults of the given kinds, in turn, at seeded rows, each misread by a seeded δ. */
export function plannedFaults(input: {
  readonly table: string;
  readonly rows: number;
  readonly kinds: readonly FaultKind[];
  readonly count: number;
  readonly seed: number;
}): Fault[] {
  const random = seeded(input.seed);
  return Array.from({ length: input.count }, (_, index) => {
    const kind = input.kinds[index % input.kinds.length] ?? "misread";
    const row = random.int(0, input.rows - 1);
    const size = BigInt(random.int(1, 500_000));
    const delta = random.next() < 0.5 ? -size : size;
    return kind === "misread"
      ? { kind, table: input.table, row, delta }
      : { kind, table: input.table, row };
  });
}
