/**
 * The checks on a job's tables (CH-BALANCE-ANCHORED; coding-harness review area 5, as amended): a
 * statement's balance summed between the balances it prints and anchored at both ends where it
 * states them, a column against the total their own file states, rows in against rows out, and the
 * provenance mark. Then the review's proof: 100 faults planted one at a time, WS-01's under the
 * balance and WS-03's under the total and the rows, at least 97 caught, every escape a first or
 * last row, and 0 false holds on the tables as their scripts write them, a statement with balances
 * at day ends only among them. Made-up statements: WS-01's shape, and WS-03 made exactly as its
 * fixture maker makes it (seed 3003).
 */
import { describe, expect, it } from "vitest";
import {
  checkedFiguresOf,
  figureConfirmed,
  figureEvidenceSource,
  figureEvidenceText,
  figureReasonsOf,
  heldNumberLine,
  heldTableLine,
  holdUnconfirmedFigures,
  originalHashesOf,
  proofLinesOf,
  resultsFileSchema,
  tableCheckOutcome,
} from "../figures";
import type { CheckedFigure, TableCheck, TableText } from "../figures";
import type { z } from "zod";
import type { EvidenceItem } from "../../orchestration/report";
import {
  checkJob,
  minorText,
  plannedFaults,
  runFaults,
  seeded,
} from "@tests/helpers/conservation-mutation";
import type {
  AmountColumns,
  FaultResult,
  JobTables,
} from "@tests/helpers/conservation-mutation";

const reader =
  (files: Readonly<Record<string, string>>) =>
  (path: string): TableText | undefined => {
    const text = files[path];
    return text === undefined
      ? undefined
      : { text, bytes: new TextEncoder().encode(text).byteLength };
  };

type CheckInput = z.input<typeof resultsFileSchema>["checks"] extends
  | readonly (infer One)[]
  | undefined
  ? One
  : never;

/** A check as a job's code writes it, read by the results file's own schema. */
function check(written: CheckInput): TableCheck {
  const [parsed] = resultsFileSchema.parse({
    figures: [],
    checks: [written],
  }).checks;
  if (parsed === undefined) throw new Error("no check");
  return parsed;
}

// The checks, one at a time ----------------------------------------------------------------------

const statement = [
  "n,date,amount,balance",
  "1,2026-08-01,-72.00,48178.00",
  "2,2026-08-01,-124.23,",
  "3,2026-08-01,-1800.00,46253.77",
  "4,2026-08-02,5000.00,",
  "5,2026-08-02,-79.32,51174.45",
].join("\n");

describe("a balance check", () => {
  const balance = (
    extra: Partial<Extract<CheckInput, { check: "balance" }>> = {}
  ) =>
    check({
      check: "balance",
      file: "work/t.csv",
      amount: "amount",
      balance: "balance",
      ...extra,
    });

  it("sums every amount between two printed balances, so day-end balances are no break", () => {
    expect(
      tableCheckOutcome(balance(), reader({ "work/t.csv": statement }))
    ).toEqual({
      check: "balance",
      verdict: "holds",
      rows: 5,
      // The first row's own amount is checked by nothing: no opening balance is stated.
      unanchored: 1,
    });
  });

  it("breaks at the row whose balance does not follow, with both figures", () => {
    const misread = statement.replace("-124.23", "-142.23");
    expect(
      tableCheckOutcome(balance(), reader({ "work/t.csv": misread }))
    ).toEqual({
      check: "balance",
      verdict: "breaks",
      rows: 5,
      at: 4,
      expected: "46235.77",
      stated: "46253.77",
    });
  });

  it("is anchored at both ends when the statement states its opening and closing balances", () => {
    const file = 'Opening balance,48250.00\nClosing balance,"51,174.45"\n';
    const anchored = balance({
      opening: { written: "48250.00", in: "in/statement.csv" },
      closing: { written: "51,174.45", in: "in/statement.csv" },
    });
    const files = { "work/t.csv": statement, "in/statement.csv": file };
    expect(tableCheckOutcome(anchored, reader(files))).toMatchObject({
      verdict: "holds",
      unanchored: 0,
    });
    // A first row misread is seen only from the opening balance.
    const first = statement.replace("-72.00", "-27.00");
    expect(
      tableCheckOutcome(balance(), reader({ ...files, "work/t.csv": first }))
    ).toMatchObject({ verdict: "holds" });
    expect(
      tableCheckOutcome(anchored, reader({ ...files, "work/t.csv": first }))
    ).toMatchObject({ verdict: "breaks", at: 2 });
    // A last row dropped is seen only from the closing balance.
    const dropped = statement.split("\n").slice(0, -1).join("\n");
    expect(
      tableCheckOutcome(balance(), reader({ ...files, "work/t.csv": dropped }))
    ).toMatchObject({ verdict: "holds" });
    expect(
      tableCheckOutcome(anchored, reader({ ...files, "work/t.csv": dropped }))
    ).toMatchObject({
      verdict: "breaks",
      at: 6,
      expected: "51253.77",
      stated: "51174.45",
    });
  });

  it("anchors only on an amount found in the file it names", () => {
    const made = balance({
      opening: { written: "48,250.00", in: "in/statement.csv" },
    });
    expect(
      tableCheckOutcome(
        made,
        reader({
          "work/t.csv": statement,
          "in/statement.csv": "Opening balance,148250.00\n",
        })
      )
    ).toEqual({
      check: "balance",
      verdict: "unchecked",
      reason: "stated_not_found",
    });
    expect(
      tableCheckOutcome(
        balance({
          opening: { written: "about forty", in: "in/statement.csv" },
        }),
        reader({ "work/t.csv": statement, "in/statement.csv": "about forty" })
      )
    ).toMatchObject({ verdict: "unchecked", reason: "stated_unreadable" });
  });

  it("runs in the order its column gives, newest first included, and in a debit and credit form", () => {
    const newestFirst = [
      "place,out,in,balance",
      "3,79.32,,51174.45",
      "2,,5000.00,51253.77",
      "1,1800.00,,46253.77",
    ].join("\n");
    const formInput = {
      check: "balance",
      file: "t.csv",
      debit: "out",
      credit: "in",
      balance: "balance",
      order: "place",
    } satisfies CheckInput;
    const form = check(formInput);
    expect(
      tableCheckOutcome(form, reader({ "t.csv": newestFirst }))
    ).toMatchObject({ verdict: "holds", rows: 3 });
    // As filed, the newest first, it breaks: the order is the job's to name.
    expect(
      tableCheckOutcome(
        check({ ...formInput, order: undefined }),
        reader({ "t.csv": newestFirst })
      )
    ).toMatchObject({ verdict: "breaks" });
  });

  it("reads what is owed on a card, which a charge raises", () => {
    const card = [
      "amount,owed",
      "-500.00,1500.00",
      "-250.00,1750.00",
      "1000.00,750.00",
    ].join("\n");
    const owedInput = {
      check: "balance",
      file: "c.csv",
      amount: "amount",
      balance: "owed",
      owed: true,
    } satisfies CheckInput;
    const owed = check(owedInput);
    expect(tableCheckOutcome(owed, reader({ "c.csv": card }))).toMatchObject({
      verdict: "holds",
    });
    expect(
      tableCheckOutcome(
        check({ ...owedInput, owed: false }),
        reader({ "c.csv": card })
      )
    ).toMatchObject({ verdict: "breaks" });
  });

  it("checks one statement of several, and says when it cannot be worked out", () => {
    const two = [
      "source,amount,balance",
      "a.csv,-10.00,90.00",
      "b.csv,-5.00,5.00",
      "a.csv,-10.00,80.00",
      "b.csv,-1.00,4.00",
    ].join("\n");
    const oneInput = {
      check: "balance",
      file: "t.csv",
      amount: "amount",
      balance: "balance",
      where: [{ column: "source", equals: "a.csv" }],
    } satisfies CheckInput;
    const one = check(oneInput);
    expect(tableCheckOutcome(one, reader({ "t.csv": two }))).toMatchObject({
      verdict: "holds",
      rows: 2,
    });
    expect(
      tableCheckOutcome(
        check({ ...oneInput, where: [] }),
        reader({ "t.csv": two })
      )
    ).toMatchObject({
      verdict: "breaks",
      at: 3,
    });
    expect(tableCheckOutcome(one, reader({}))).toMatchObject({
      reason: "table_unreadable",
    });
    expect(
      tableCheckOutcome(
        check({ ...oneInput, balance: "closing" }),
        reader({ "t.csv": two })
      )
    ).toMatchObject({ reason: "column_missing" });
    expect(
      tableCheckOutcome(
        one,
        reader({ "t.csv": two.replace("90.00", "").replace("80.00", "") })
      )
    ).toMatchObject({ reason: "no_balance" });
    expect(
      tableCheckOutcome(
        check({ ...oneInput, order: "source" }),
        reader({ "t.csv": two })
      )
    ).toMatchObject({ reason: "order_unreadable" });
    expect(() =>
      check({
        check: "balance",
        file: "t.csv",
        amount: "a",
        debit: "d",
        balance: "b",
      })
    ).toThrow(/not both/u);
  });
});

describe("a total check", () => {
  const rows = [
    "month,amount",
    "2026-04,-1200.50",
    "2026-05,-799.50",
    "2026-05,250.00",
  ].join("\n");
  const total = (written: string) =>
    check({
      check: "total",
      file: "work/by-row.csv",
      column: "amount",
      total: { written, in: "in/export.csv" },
    });

  it("holds on the total their file states, whatever sign it writes, and breaks on any other", () => {
    const file = 'Total,,,"1,750.00 Dr",,\r\n';
    const files = { "work/by-row.csv": rows, "in/export.csv": file };
    expect(tableCheckOutcome(total("1,750.00 Dr"), reader(files))).toEqual({
      check: "total",
      verdict: "holds",
      rows: 3,
    });
    expect(
      tableCheckOutcome(
        total("1,750.00 Dr"),
        reader({
          ...files,
          "work/by-row.csv": rows.replace("250.00", "205.00"),
        })
      )
    ).toEqual({
      check: "total",
      verdict: "breaks",
      rows: 3,
      at: 5,
      expected: "1795.00",
      stated: "1750.00",
    });
  });

  it("finds the total's digits in a Windows-1252 export, but not inside a longer number", () => {
    const mangled = new TextDecoder().decode(
      new Uint8Array([
        0xe2,
        0x82,
        0xb9,
        0x96,
        ...new TextEncoder().encode(' Total,"1,750.00 Dr"'),
      ])
    );
    expect(
      tableCheckOutcome(
        total("₹1,750.00 Dr"),
        reader({ "work/by-row.csv": rows, "in/export.csv": mangled })
      )
    ).toMatchObject({ verdict: "holds" });
    expect(
      tableCheckOutcome(
        total("1,750.00"),
        reader({ "work/by-row.csv": rows, "in/export.csv": "Total,11,750.00" })
      )
    ).toMatchObject({ verdict: "unchecked", reason: "stated_not_found" });
  });
});

describe("a rows check", () => {
  const files = {
    "read.csv": "line\n4\n5\n6\n7\n",
    "kept.csv": "line,amount\n4,1.00\n6,2.00\n7,3.00\n",
    "removed.csv": "line,why\n5,an exact copy of line 4\n",
  };
  const rowsInput = {
    check: "rows",
    read: { file: "read.csv" },
    kept: { file: "kept.csv" },
    removed: { file: "removed.csv" },
    line: "line",
  } satisfies CheckInput;
  const rows = check(rowsInput);

  it("holds when each line read is kept or removed once", () => {
    expect(tableCheckOutcome(rows, reader(files))).toEqual({
      check: "rows",
      verdict: "holds",
      rows: 4,
    });
  });

  it("breaks on a line left over, one taken twice, or one never read, naming the line", () => {
    expect(
      tableCheckOutcome(
        rows,
        reader({ ...files, "kept.csv": "line,amount\n4,1.00\n7,3.00\n" })
      )
    ).toEqual({
      check: "rows",
      verdict: "breaks",
      rows: 4,
      at: 6,
      expected: "4",
      stated: "3",
    });
    expect(
      tableCheckOutcome(
        rows,
        reader({ ...files, "kept.csv": `${files["kept.csv"]}4,1.00\n` })
      )
    ).toMatchObject({ verdict: "breaks", at: 4 });
    expect(
      tableCheckOutcome(
        rows,
        reader({
          ...files,
          "kept.csv": "line,amount\n4,1.00\n6,2.00\n9,3.00\n",
        })
      )
    ).toMatchObject({ verdict: "breaks", at: 9 });
    // Without lines it counts: a row dropped and another kept twice come out even.
    const counted = check({ ...rowsInput, line: undefined });
    expect(
      tableCheckOutcome(
        counted,
        reader({
          ...files,
          "kept.csv": "line,amount\n4,1.00\n4,1.00\n7,3.00\n",
        })
      )
    ).toMatchObject({ verdict: "holds" });
    expect(
      tableCheckOutcome(
        rows,
        reader({
          ...files,
          "kept.csv": "line,amount\n4,1.00\n4,1.00\n7,3.00\n",
        })
      )
    ).toMatchObject({ verdict: "breaks" });
  });
});

// The hold, and the provenance mark ---------------------------------------------------------------

const confirmedFigure = (
  extra: Partial<CheckedFigure> = {}
): CheckedFigure => ({
  figure: {
    id: "spend-aug",
    label: "Spending in August",
    value: "1996.23",
    unit: "USD",
    kind: "money",
    derivation: {
      file: "/workspace/work/t.csv",
      op: "sum",
      column: "spend",
      where: [],
    },
  },
  check: { verdict: "confirmed", recomputed: "1996.23", rows: 3 },
  tableSha256: "a".repeat(64),
  ...extra,
});
const evidenceOf = (checked: CheckedFigure, id = "e1fig"): EvidenceItem => ({
  id,
  kind: "execution",
  source: figureEvidenceSource,
  text: figureEvidenceText(checked),
});

describe("a figure on a table whose check does not hold", () => {
  it("never stands, whatever its sum came to, and leaves the line that names both readings", () => {
    const broken = confirmedFigure({
      tableChecks: [{ check: "balance", verdict: "breaks" }],
    });
    const holding = confirmedFigure({
      tableChecks: [{ check: "balance", verdict: "holds" }],
    });
    expect(figureConfirmed(broken)).toBe(false);
    expect(figureConfirmed(holding)).toBe(true);
    const report = {
      claims: [{ text: "You spent $1,996.23 in August.", evidence: ["e1fig"] }],
      could_not_check: [],
    };
    const held = holdUnconfirmedFigures(report, [evidenceOf(broken)]);
    expect(held.reasons).toEqual(["conservation_failed"]);
    expect(held.report.claims).toEqual([]);
    expect(held.report.could_not_check).toEqual([heldTableLine]);
    expect(heldTableLine).toMatch(/in the file itself or in how it was read/u);
    expect(holdUnconfirmedFigures(report, [evidenceOf(holding)]).held).toBe(0);
    // Row ANA1: one whose check could not be worked out never stands either, but nothing found it
    // wrong, so it stays to be said with its marker; a figure no check covers is as before.
    const unchecked = confirmedFigure({
      tableChecks: [{ check: "total", verdict: "unchecked" }],
    });
    expect(figureReasonsOf(report.claims, [evidenceOf(unchecked)])).toEqual([
      "unconfirmed",
    ]);
    expect(
      holdUnconfirmedFigures(report, [evidenceOf(unchecked)]).report.claims
    ).toEqual(report.claims);
    expect(
      holdUnconfirmedFigures(report, [evidenceOf(confirmedFigure())]).held
    ).toBe(0);
    // A figure our recompute worked out otherwise is found wrong, and says so in its own line.
    const mismatch = confirmedFigure({
      check: { verdict: "mismatch", recomputed: "1.00", rows: 3 },
    });
    expect(
      holdUnconfirmedFigures(report, [evidenceOf(mismatch)]).report
        .could_not_check
    ).toEqual([heldNumberLine]);
  });

  it("reads back from the record as it was written, and the proof page says on whose table", () => {
    const original = confirmedFigure({ onOriginal: true });
    const made = confirmedFigure({
      onOriginal: false,
      tableChecks: [{ check: "rows", verdict: "breaks" }],
    });
    const evidence = [evidenceOf(original, "e1a"), evidenceOf(made, "e1b")];
    expect([...checkedFiguresOf(evidence).values()]).toEqual([original, made]);
    expect(
      proofLinesOf(evidence).map(({ onOriginal, tableHeld }) => ({
        onOriginal,
        tableHeld,
      }))
    ).toEqual([
      { onOriginal: true, tableHeld: undefined },
      { onOriginal: false, tableHeld: true },
    ]);
  });

  it("knows their files from what bring_file recorded, and nothing else's", () => {
    const hash = "b".repeat(64);
    const brought: EvidenceItem = {
      id: "e1bring",
      kind: "file_readback",
      source: "bring_file",
      text: `Brought in their file statement.csv (a table, 9 KB) exactly as they sent it in the chat: sha256 ${hash}.`,
    };
    const claimed: EvidenceItem = { ...brought, id: "e1other", source: "bash" };
    expect([...originalHashesOf([brought, claimed])]).toEqual([hash]);
  });
});

// The review's proof: 100 faults ----------------------------------------------------------------

/** WS-01's shape: three months of a business account, a balance after every row. */
function ws01(dayEnds = false, anchored = false) {
  const random = seeded(101);
  const payees = [
    ["Google Workspace", -7200],
    ["Figma", -4500],
    ["Notion", -9600],
    ["Slack", -8750],
    ["Shell", -12_423],
    ["Starbucks", -1530],
    ["Delta Airlines", -7932],
    ["Marriott", -16_236],
    ["AWS", -98_017],
    ["Northwind Design Studio", -240_000],
  ] as const;
  const rows: { date: string; payee: string; minor: number }[] = [];
  for (const month of ["08", "09", "10"]) {
    for (let day = 1; day <= 30; day += 1) {
      const count = random.int(1, 4);
      for (let index = 0; index < count && rows.length < 237; index += 1) {
        const income = random.next() < 0.08;
        const [payee, usual] = random.pick(payees);
        rows.push({
          date: `2026-${month}-${String(day).padStart(2, "0")}`,
          payee: income ? "Stripe payout" : payee,
          minor: income
            ? random.int(200_000, 900_000)
            : usual - random.int(0, 400),
        });
      }
    }
  }
  const opening = 4_825_000;
  let balance = opening;
  const lines: {
    date: string;
    payee: string;
    minor: number;
    balance: number;
    printed: boolean;
  }[] = [];
  for (const [index, row] of rows.entries()) {
    balance += row.minor;
    const dayEnd = rows[index + 1]?.date !== row.date;
    lines.push({
      date: row.date,
      payee: row.payee,
      minor: row.minor,
      balance,
      printed: !dayEnds || dayEnd,
    });
  }
  const source = "transactions-aug-oct.csv";
  const statementText = [
    "date,description,amount_usd,balance_usd",
    ...(anchored ? [`Opening balance,,,${minorText(BigInt(opening))}`] : []),
    ...lines.map(
      (row) =>
        `${row.date},${row.payee},${minorText(BigInt(row.minor))},${row.printed ? minorText(BigInt(row.balance)) : ""}`
    ),
    ...(anchored ? [`Closing balance,,,${minorText(BigInt(balance))}`] : []),
  ].join("\n");
  // What review.py writes: every row in date order, spend and income, the signed amount, the balance
  // where it is printed, and its place in the run.
  const table = [
    "row,source,where,date,month,payee,spend,income,amount,balance,run",
    ...lines.map((row, index) =>
      [
        index + 1,
        source,
        `line ${String(index + 2)}`,
        row.date,
        row.date.slice(0, 7),
        row.payee,
        minorText(BigInt(Math.max(0, -row.minor))),
        minorText(BigInt(Math.max(0, row.minor))),
        minorText(BigInt(row.minor)),
        row.printed ? minorText(BigInt(row.balance)) : "",
        index,
      ].join(",")
    ),
  ].join("\n");
  const work = "/workspace/work/bank-review/transactions.csv";
  const statementPath = `/workspace/in/${source}`;
  const months = ["2026-08", "2026-09", "2026-10"];
  const run: CheckInput = {
    check: "balance",
    file: work,
    amount: "amount",
    balance: "balance",
    order: "run",
    where: [{ column: "source", equals: source }],
  };
  if (anchored) {
    run.opening = { written: minorText(BigInt(opening)), in: statementPath };
    run.closing = { written: minorText(BigInt(balance)), in: statementPath };
  }
  const results = resultsFileSchema.parse({
    figures: months.flatMap((month) => [
      {
        id: `spending-${month}`,
        label: `Spending in ${month}`,
        value: "0",
        unit: "USD",
        kind: "money",
        decimals: 2,
        derivation: {
          file: work,
          op: "sum",
          column: "spend",
          where: [{ column: "month", equals: month }],
        },
      },
      {
        id: `money-in-${month}`,
        label: `Money in, ${month}`,
        value: "0",
        unit: "USD",
        kind: "money",
        decimals: 2,
        derivation: {
          file: work,
          op: "sum",
          column: "income",
          where: [{ column: "month", equals: month }],
        },
      },
    ]),
    checks: [run],
  });
  const job: JobTables = {
    name: "WS-01",
    files: new Map([
      [work, table],
      [statementPath, statementText],
    ]),
    results,
  };
  return { job, work, rows: lines.length };
}

const ws03Merchants = [
  {
    canonical: "Amazon",
    variants: ["AMZN Mktp IN*2X", "Amazon.in", "AMAZON PAY"],
    low: 29_900,
    high: 899_900,
  },
  {
    canonical: "Swiggy",
    variants: ["SWIGGY*ORDER", "Swiggy"],
    low: 19_900,
    high: 89_900,
  },
  {
    canonical: "Uber",
    variants: ["UBER *TRIP", "Uber India"],
    low: 12_000,
    high: 65_000,
  },
  {
    canonical: "BigBasket",
    variants: ["BIGBASKET", "BigBasket.com"],
    low: 45_000,
    high: 450_000,
  },
  {
    canonical: "Indian Oil",
    variants: ["INDIAN OIL PETROL", "IOCL FUEL"],
    low: 100_000,
    high: 400_000,
  },
  {
    canonical: "Café Coffee Day",
    variants: ["Café Coffee Day", "CCD Café"],
    low: 18_000,
    high: 60_000,
  },
  {
    canonical: "Netflix",
    variants: ["NETFLIX.COM"],
    low: 64_900,
    high: 64_900,
  },
  {
    canonical: "Airtel",
    variants: ["AIRTEL PREPAID", "Airtel Payments"],
    low: 29_900,
    high: 99_900,
  },
] as const;

const inr = (paise: number) =>
  `${Math.floor(Math.abs(paise) / 100).toLocaleString("en-IN")}.${String(Math.abs(paise) % 100).padStart(2, "0")}`;

/** One of WS-03's rows, as its fixture maker draws it. */
interface Ws03Row {
  day: number;
  month: number;
  description: string;
  canonical: string;
  ref: string;
  paise: number;
  credit: boolean;
  iso: boolean;
}

const ws03Iso = (row: Ws03Row) =>
  `2026-${String(row.month).padStart(2, "0")}-${String(row.day).padStart(2, "0")}`;

/** A row's date as the export writes it: ISO for some, day first for the rest. */
const ws03Date = (row: Ws03Row) =>
  row.iso
    ? ws03Iso(row)
    : `${String(row.day).padStart(2, "0")}/${String(row.month).padStart(2, "0")}/2026`;

/**
 * WS-03 as its fixture maker makes it (an internal verify harness, seed 3003): 1,500 rows of a messy card export, two title lines, a header repeated at line 600, 14
 * exact copies and a totals line, in Windows-1252. Then what clean.py writes from it.
 */
function ws03() {
  const random = seeded(3003);
  const months = [4, 5, 6, 7, 8, 9];
  const base: Ws03Row[] = [];
  const unique = 1500 - 14;
  for (let index = 0; index < unique; index += 1) {
    const merchant = random.pick(ws03Merchants);
    const credit = random.next() < 0.04;
    base.push({
      day: random.int(1, 28),
      month: random.pick(months),
      description: random.pick(merchant.variants),
      canonical: merchant.canonical,
      ref: `R${String(random.int(10_000_000, 99_999_999))}`,
      paise:
        Math.round(random.int(merchant.low, merchant.high) / 100) * 100 +
        random.int(0, 99),
      credit,
      iso: random.next() < 0.35,
    });
  }
  for (const [at, source] of [37, 411, 902].entries()) {
    const original = base[source];
    if (original) {
      base[source + 1 + at] = {
        ...original,
        ref: `R${String(random.int(10_000_000, 99_999_999))}`,
        credit: false,
      };
    }
  }
  base.sort((a, b) => a.month - b.month || a.day - b.day);
  const rows: { row: Ws03Row; copyOf: number | undefined }[] = base.map(
    (row) => ({ row, copyOf: undefined })
  );
  const copied = random
    .shuffle(Array.from({ length: unique - 40 }, (_, index) => index + 20))
    .slice(0, 14)
    .toSorted((a, b) => b - a);
  for (const source of copied) {
    const original = rows[source];
    if (original)
      rows.splice(source + 1 + random.int(0, 3), 0, {
        row: original.row,
        copyOf: source,
      });
  }
  const header = "Txn Date,Description,Ref No,Amount,,";
  const lines = [
    "Kestrel Bank – Card statement in ₹ (made-up data)",
    "Card ending 4417, statement period Apr–Sep 2026",
    header,
  ];
  // What clean.py reads: each data row with its line, and the first line it copies when it is one.
  const read: { line: number; row: Ws03Row; copyOfLine: number | undefined }[] =
    [];
  const lineOf = new Map<Ws03Row, number>();
  for (const { row } of rows) {
    if (lines.length === 599) lines.push(header);
    lines.push(
      `${ws03Date(row)},${row.description},${row.ref},"${inr(row.paise)} ${row.credit ? "Cr" : "Dr"}",,`
    );
    const line = lines.length;
    read.push({ line, row, copyOfLine: lineOf.get(row) });
    if (!lineOf.has(row)) lineOf.set(row, line);
  }
  const debit = rows.reduce(
    (sum, { row, copyOf }) =>
      copyOf === undefined ? sum + (row.credit ? -row.paise : row.paise) : sum,
    0
  );
  const totalWritten = `${inr(Math.abs(debit))} Dr`;
  lines.push(`Total,,,"${totalWritten}",,`);
  // Windows-1252 bytes, read back as our check reads a file: as UTF-8, a bad byte replaced.
  const bytes: number[] = [];
  const special = new Map([
    ["–", 0x96],
    ["é", 0xe9],
    ["’", 0x92],
  ]);
  for (const char of `${lines.join("\r\n")}\r\n`) {
    if (char === "₹") bytes.push(0xe2, 0x82, 0xb9);
    else bytes.push(special.get(char) ?? char.codePointAt(0) ?? 0x3f);
  }
  const exportText = new TextDecoder().decode(new Uint8Array(bytes));
  const kept = read.filter(({ copyOfLine }) => copyOfLine === undefined);
  const removed = read.filter(({ copyOfLine }) => copyOfLine !== undefined);
  const work = "/workspace/work/card-export-cleaned";
  const byRow = `${work}/by-row.csv`;
  const files = new Map([
    [`${work}/read.csv`, `line\n${read.map(({ line }) => line).join("\n")}\n`],
    [
      byRow,
      `month,type,net_spend,amount,line\n${kept
        .map(({ row, line }) => {
          const minor = row.credit ? row.paise : -row.paise;
          return `${ws03Iso(row).slice(0, 7)},${row.credit ? "Refund" : "Spend"},${minorText(BigInt(-minor))},${minorText(BigInt(minor))},${String(line)}`;
        })
        .join("\n")}\n`,
    ],
    [
      `${work}/removed.csv`,
      `line,why\n${removed.map(({ line, copyOfLine }) => `${String(line)},an exact copy of line ${String(copyOfLine)}`).join("\n")}\n`,
    ],
    ["/workspace/in/card-export.csv", exportText],
  ]);
  const results = resultsFileSchema.parse({
    figures: months.map((month) => {
      const name = `2026-${String(month).padStart(2, "0")}`;
      return {
        id: `net-spend-${name}`,
        label: `Net spending in ${name}`,
        value: "0",
        unit: "INR",
        kind: "money",
        decimals: 2,
        derivation: {
          file: byRow,
          op: "sum",
          column: "net_spend",
          where: [{ column: "month", equals: name }],
        },
      };
    }),
    checks: [
      {
        check: "rows",
        read: { file: `${work}/read.csv` },
        kept: { file: byRow },
        removed: { file: `${work}/removed.csv` },
        line: "line",
      },
      {
        check: "total",
        file: byRow,
        column: "amount",
        total: { written: totalWritten, in: "/workspace/in/card-export.csv" },
      },
    ],
  });
  return {
    job: { name: "WS-03", files, results } satisfies JobTables,
    byRow,
    work,
    kept: kept.length,
    exportBytes: new Uint8Array(bytes),
  };
}

const ws01Amounts: AmountColumns = {
  amount: "amount",
  derived: (minor) => ({
    spend: minorText(minor < 0n ? -minor : 0n),
    income: minorText(minor > 0n ? minor : 0n),
  }),
};
const ws03Amounts: AmountColumns = {
  amount: "amount",
  derived: (minor, row) => ({
    net_spend: row.type === "Money in" ? "0.00" : minorText(-minor),
  }),
};

function caughtOf(results: readonly FaultResult[]) {
  return results.filter(({ brokeBy }) => brokeBy.length > 0).length;
}

describe("the review's proof: 100 faults planted one at a time", () => {
  const bank = ws01();
  const card = ws03();
  const bankFaults = runFaults({
    job: bank.job,
    faults: plannedFaults({
      table: bank.work,
      rows: bank.rows,
      kinds: ["misread", "sign", "dropped"],
      count: 50,
      seed: 1,
    }),
    amounts: new Map([[bank.work, ws01Amounts]]),
  });
  const cardFaults = runFaults({
    job: card.job,
    faults: plannedFaults({
      table: card.byRow,
      rows: card.kept,
      kinds: ["misread", "sign", "lost", "dropped", "kept_copy"],
      count: 50,
      seed: 3,
    }),
    amounts: new Map([[card.byRow, ws03Amounts]]),
    rowsCheck: {
      read: `${card.work}/read.csv`,
      kept: card.byRow,
      removed: `${card.work}/removed.csv`,
      line: "line",
    },
  });

  it("makes WS-03 byte for byte as its fixture maker does", async () => {
    const digest = await crypto.subtle.digest("SHA-256", card.exportBytes);
    expect(Buffer.from(digest).toString("hex")).toBe(
      "075c0f13f205932a5b321a3a4d98982bde48db721f3964c52d4721fb5958cc88"
    );
    expect(card.kept).toBe(1486);
  });

  it("holds nothing on the tables as their scripts write them, nor on a statement with day-end balances only", () => {
    for (const job of [
      bank.job,
      card.job,
      ws01(true).job,
      ws01(false, true).job,
      ws01(true, true).job,
    ]) {
      const { outcomes, figures } = checkJob(job.results, job.files, true);
      expect(outcomes.map(({ outcome }) => outcome.verdict)).toEqual(
        outcomes.map(() => "holds")
      );
      expect(figures.length).toBeGreaterThan(0);
      // Their figures, worked out as their code would, all stand.
      const workedOut = figures.map(({ figure, check: verdict }) =>
        Object.assign(structuredClone(figure), {
          value:
            verdict.verdict === "unchecked" ? figure.value : verdict.recomputed,
        })
      );
      const worked = checkJob(
        { ...job.results, figures: workedOut },
        job.files,
        true
      );
      expect(
        worked.figures.filter((checked) => !figureConfirmed(checked))
      ).toEqual([]);
    }
    // The day-end statement prints a balance on some rows only, and each run between two is summed.
    const dayEnds = ws01(true);
    const dayEnd = checkJob(dayEnds.job.results, dayEnds.job.files, true);
    expect(dayEnd.outcomes[0]?.outcome).toMatchObject({
      verdict: "holds",
      rows: dayEnds.rows,
    });
    const printed = (dayEnds.job.files.get(dayEnds.work) ?? "")
      .trim()
      .split("\n")
      .slice(1)
      .filter(
        (line) => !line.endsWith(",") && line.split(",")[9] !== ""
      ).length;
    expect(printed).toBeLessThan(dayEnds.rows * 0.5);
  });

  it("catches at least 97 of 100 by check type, where today's recompute catches none", () => {
    const all = [...bankFaults, ...cardFaults];
    expect(all).toHaveLength(100);
    // Today every figure is confirmed: it was worked out from the very table that was misread.
    expect(all.filter(({ heldToday }) => heldToday > 0)).toEqual([]);
    expect(caughtOf(all)).toBeGreaterThanOrEqual(97);
    // WS-01's under the balance; WS-03's under the total and the rows.
    expect(
      bankFaults.every(({ brokeBy }) =>
        brokeBy.every((kind) => kind === "balance")
      )
    ).toBe(true);
    expect(
      cardFaults.every(({ brokeBy }) =>
        brokeBy.every((kind) => kind === "total" || kind === "rows")
      )
    ).toBe(true);
    // Every escape is a first or last row, which no stated balance anchors on WS-01.
    const escapes = all.filter(({ brokeBy }) => brokeBy.length === 0);
    expect(escapes.every(({ end }) => end !== undefined)).toBe(true);
    // And each one caught holds every figure from its table.
    for (const caught of all.filter(({ brokeBy }) => brokeBy.length > 0)) {
      expect(caught.heldFigures).toBeGreaterThan(0);
    }
    console.info(
      "[CH-BALANCE-ANCHORED]",
      JSON.stringify({
        planted: all.length,
        caught: caughtOf(all),
        ws01: { planted: bankFaults.length, caught: caughtOf(bankFaults) },
        ws03: {
          planted: cardFaults.length,
          caught: caughtOf(cardFaults),
          byTotal: cardFaults.filter(({ brokeBy }) => brokeBy.includes("total"))
            .length,
          byRows: cardFaults.filter(({ brokeBy }) => brokeBy.includes("rows"))
            .length,
        },
        escapes: escapes.map(({ fault, end }) => ({
          kind: fault.kind,
          row: fault.row,
          end,
        })),
      })
    );
  });

  it("catches the first and last rows too, once the statement states its opening and closing balances", () => {
    const anchored = ws01(false, true);
    const ends = runFaults({
      job: anchored.job,
      faults: [
        { kind: "misread", table: anchored.work, row: 0, delta: 1n },
        { kind: "sign", table: anchored.work, row: 0 },
        { kind: "dropped", table: anchored.work, row: 0 },
        { kind: "dropped", table: anchored.work, row: anchored.rows - 1 },
        {
          kind: "misread",
          table: anchored.work,
          row: anchored.rows - 1,
          delta: -1n,
        },
      ],
      amounts: new Map([[anchored.work, ws01Amounts]]),
    });
    expect(ends.map(({ brokeBy }) => brokeBy)).toEqual(
      ends.map(() => ["balance"])
    );
    // Without the anchors, the same faults at the first row and a dropped last row escape.
    const plain = ws01();
    const escaped = runFaults({
      job: plain.job,
      faults: [
        { kind: "misread", table: plain.work, row: 0, delta: 1n },
        { kind: "dropped", table: plain.work, row: plain.rows - 1 },
      ],
      amounts: new Map([[plain.work, ws01Amounts]]),
    });
    expect(escaped.map(({ brokeBy }) => brokeBy)).toEqual([[], []]);
  });
});
