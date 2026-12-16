import { describe, expect, it } from "vitest";
import {
  buildLedger,
  ledgerRulesSchema,
  parseCsv,
  readTransactions,
} from "../ledger";
import { statementAnswer, statementFileCaption } from "../statement";

/** Made up: a studio's account over two months, with four things planted. */
const csv = [
  "Date,Description,Amount,Balance",
  "2026-05-01,Canva,-12.99,9000",
  "2026-05-02,Office rent,-1500.00,7500",
  "2026-05-03,Bluebird Printing Co,-300.00,7200",
  "2026-05-10,Client payment,2500.00,9700",
  "2026-05-20,Bluebird Printing Co,-310.00,9390",
  "2026-06-01,Canva,-12.99,9377.01",
  "2026-06-01,Canva,-12.99,9364.02",
  "2026-06-02,Office rent,-1500.00,7864.02",
  "2026-06-03,Bluebird Printng Co,-4200.00,3664.02",
  "2026-06-07,Transfer to R Sen Advisory,-6000.00,-2335.98",
  '2026-06-20,"Bluebird Printing Co",-920.00,-3255.98',
].join("\n");

describe("a bank export as a spreadsheet", () => {
  const read = readTransactions(csv);
  const ledger = read
    ? buildLedger(
        read,
        ledgerRulesSchema.parse({
          categories: [{ match: "bluebird", category: "Printing" }],
          subscriptions: ["Canva"],
        })
      )
    : undefined;

  it("reads every row, quotes and all", () => {
    expect(parseCsv('a,"b, ""c"""\n1,2')).toEqual([
      ["a", 'b, "c"'],
      ["1", "2"],
    ]);
    expect(read?.transactions).toHaveLength(11);
    expect(read?.skipped).toEqual([]);
  });

  it("finds the four planted leads by counting, and nothing else", () => {
    expect(ledger?.leads.map((lead) => lead.kind).toSorted()).toEqual([
      "duplicate",
      "large_first_payment",
      "lookalike_payee",
      "price_jump",
    ]);
    expect(
      ledger?.leads.find((lead) => lead.kind === "large_first_payment")?.reason
    ).toContain(
      "R Sen Advisory, a payee not paid before in this file, on Sunday 2026-06-07, a weekend"
    );
  });

  it("keeps every row, marks rather than removes, and works out the months exactly", () => {
    const transactions = ledger?.sheets[0];
    expect(transactions?.rows).toHaveLength(11);
    expect(transactions?.tones?.length).toBe(4);
    expect(ledger?.months).toEqual([
      {
        month: "2026-05",
        moneyOut: 2122.99,
        moneyIn: 2500,
        subscriptions: 12.99,
        subscriptionsWithoutDuplicates: 12.99,
      },
      {
        month: "2026-06",
        moneyOut: 12645.98,
        moneyIn: 0,
        subscriptions: 25.98,
        subscriptionsWithoutDuplicates: 12.99,
      },
    ]);
    expect(ledger?.sheets.map((sheet) => sheet.name)).toEqual([
      "Transactions",
      "Findings",
      "Monthly summary",
      "Subscriptions",
    ]);
    // The chart draws the categories and leaves out income, the total and the net.
    expect(ledger?.sheets[2]?.chart).toMatchObject({
      valueColumns: [1, 2],
      firstRow: 1,
      lastRow: 2,
    });
    expect(ledger?.sheets[2]?.rows.map((row) => row[0])).toEqual([
      "Income",
      "Other",
      "Printing",
      "Total expenses",
      "Net (income minus expenses)",
    ]);
  });

  it("reads a debit and credit export, day first", () => {
    const other = readTransactions(
      "Txn Date,Narration,Debit,Credit\n13/05/2026,Tea,40,\n14/05/2026,Salary,,50000"
    );
    expect(other?.transactions.map((tx) => [tx.date, tx.amount])).toEqual([
      ["2026-05-13", -40],
      ["2026-05-14", 50_000],
    ]);
  });

  it("is not a bank export when it has no dates or amounts", () => {
    expect(readTransactions("name,colour\nann,red")).toBeUndefined();
  });
});

describe("subscriptions, found from how a payee charges", () => {
  const months = [
    "Date,Description,Amount",
    "2026-08-01,Docs Suite,-72.00",
    "2026-08-02,Office rent,-1800.00",
    "2026-08-05,Notes App,-96.00",
    "2026-08-20,Cloud Host,-503.76",
    "2026-08-21,Coffee,-4.50",
    "2026-08-22,Coffee,-5.10",
    "2026-09-01,Docs Suite,-72.00",
    "2026-09-02,Office rent,-1800.00",
    "2026-09-05,Notes App,-96.00",
    "2026-09-20,Cloud Host,-417.19",
    "2026-09-21,Coffee,-4.50",
    "2026-10-01,Docs Suite,-72.00",
    "2026-10-02,Office rent,-1800.00",
    "2026-10-05,Notes App,-192.00",
    "2026-10-20,Cloud Host,-2940.17",
    "2026-10-09,Yearly Planner,-30.00",
  ].join("\n");

  it("counts a monthly charge even when the model names none, and leaves out rent and usage bills", () => {
    const read = readTransactions(months);
    if (!read) throw new Error("unread");
    const ledger = buildLedger(
      read,
      ledgerRulesSchema.parse({
        // The model named the cloud host and a yearly plan, and missed the rest.
        subscriptions: ["Cloud Host", "Yearly Planner"],
      })
    );
    expect(ledger.months.map(({ subscriptions }) => subscriptions)).toEqual([
      168, 168, 294,
    ]);
  });
});

// Intake hands the model only the start of a long export, cut at a character count, so the cut
// can fall inside a row (decision HX26). Made up.
describe("an export only the start of which was read", () => {
  const whole = [
    "Date,Description,Amount",
    "2026-03-01,Office rent,-1500.00",
    "2026-03-04,Canva,-12.99",
    "2026-03-09,Client payment,2400.00",
    "2026-03-14,Bluebird Printing Co,-123.45",
  ].join("\n");
  // Cut inside the last row's amount, as a slice at a character count can be.
  const start = whole.slice(0, whole.indexOf("-123.45") + 3);

  it("leaves out a row the cut may have split, rather than read -123.45 as -12", () => {
    expect(start.endsWith("-12")).toBe(true);
    const read = readTransactions(start, { cut: true });
    expect(read?.cut).toBe(true);
    expect(read?.transactions.map((tx) => tx.amount)).toEqual([
      -1500, -12.99, 2400,
    ]);
    // Read whole, nothing is left out and nothing is said.
    const all = readTransactions(whole);
    expect(all?.cut).toBe(false);
    expect(all?.transactions).toHaveLength(4);
  });

  it("says in the answer, on the sheet and with the file that it covers only the rows it read", () => {
    const read = readTransactions(start, { cut: true });
    if (!read) throw new Error("unread");
    const ledger = buildLedger(read, ledgerRulesSchema.parse({}));
    expect(ledger.cut).toBe(true);
    expect(ledger.look.checks[0]).toMatchObject({
      ok: false,
      detail:
        "Only the start of the file reached me: 3 rows, 1 Mar to 9 Mar. The rest wasn't read, so every total and finding here covers only these rows.",
    });
    expect(statementAnswer(ledger).join("\n")).toContain(
      "Worth knowing: only the start of the file reached me (3 rows, up to 9 Mar), so the totals cover only those"
    );
    const findings = ledger.sheets.find((sheet) => sheet.name === "Findings");
    expect(findings?.rows.flat()).toContain(ledger.look.checks[0]?.detail);
    expect(
      statementFileCaption([{ name: "Transactions", charts: 0 }], {
        cutAfterRows: ledger.rows,
      })
    ).toBe(
      "Only the start of your file reached me, so this holds its first 3 rows. Tabs: Transactions."
    );
    const told = buildLedger(
      readTransactions(whole) ?? read,
      ledgerRulesSchema.parse({})
    );
    expect(told.cut).toBe(false);
    expect(
      told.look.checks.map((check) => check.detail).join(" ")
    ).not.toContain("Only the start");
  });
});
