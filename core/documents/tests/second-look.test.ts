/**
 * The second look at a bank export: findings ranked with what each puts at stake, one row per
 * finding, the file's own integrity checked, other files in the chat held up against it, and the
 * answer in the order an accountant would give it, with every cent kept. Made-up data only.
 */
import { describe, expect, it } from "vitest";
import {
  buildLedger,
  ledgerRulesSchema,
  readTransactions,
  shownMoney,
} from "../ledger";
import { statementAnswer, statementFileCaption } from "../statement";

/** A made-up studio's account, with running balances worked out so they reconcile. */
function account(
  rows: readonly (readonly [string, string, number])[],
  opening = 50_000
) {
  let balance = Math.round(opening * 100);
  const lines = ["date,description,amount_usd,balance_usd"];
  for (const [date, payee, amount] of rows) {
    balance += Math.round(amount * 100);
    lines.push(
      `${date},${payee},${amount.toFixed(2)},${(balance / 100).toFixed(2)}`
    );
  }
  return lines.join("\n");
}

const months = ["2026-05", "2026-06", "2026-07"] as const;
const planted: (readonly [string, string, number])[] = [];
const cloud = { "2026-05": -400.25, "2026-06": -455.1, "2026-07": -2200.4 };
for (const month of months) {
  planted.push(
    [`${month}-01`, "Docs Suite", -72],
    [`${month}-02`, "Studio rent", -1800],
    [`${month}-04`, "Sketchpad", -45],
    [`${month}-07`, "Client payout", 9000],
    [`${month}-15`, "Payroll", -6000],
    [`${month}-20`, "Cloud Host", cloud[month]],
    [`${month}-28`, "Payroll", -6000]
  );
  // Everyday spending, many times a month.
  for (const [at, day] of [5, 11, 17, 23, 26].entries()) {
    planted.push([
      `${month}-${String(day).padStart(2, "0")}`,
      "Corner Store",
      -(18.4 + at * 7.15),
    ]);
  }
}
planted.push(
  // Planted: a same-day duplicate, a supplier paid twice, a lookalike and a large new payee.
  ["2026-06-04", "Sketchpad", -45],
  ["2026-06-10", "Larkspur Print House", -1200],
  ["2026-06-12", "Larkspur Print House", -1200],
  ["2026-07-03", "Larkspr Print House", -7300],
  ["2026-07-12", "Transfer to Q Rao Partners", -12_000],
  ["2026-05-09", "Cafe", -14.5],
  ["2026-06-21", "Cafe", -9.75],
  ["2026-07-02", "Cafe", -11.2]
);
const csv = account(planted.toSorted((a, b) => a[0].localeCompare(b[0])));
const rules = ledgerRulesSchema.parse({
  categories: [
    { match: "Larkspur", category: "Printing" },
    { match: "Larkspr", category: "Printing" },
    { match: "Payroll", category: "Payroll" },
    { match: "rent", category: "Rent" },
    { match: "payout", category: "Income" },
  ],
  // The model also marked two rows the counting already found, and one it did not.
  flags: [
    { match: "Larkspr", reason: "Looks like the print house." },
    { match: "Q Rao", reason: "Big and new." },
    { match: "Cafe", date: "2026-05-09", reason: "Coffee on a Saturday." },
  ],
});
const invoice = {
  name: "invoice-311.pdf",
  text: "Larkspur Print House\nInvoice 311\nPosters 1 1,200.00 1,200.00\nTotal due 1,200.00",
};

describe("the second look at a bank export", () => {
  const read = readTransactions(csv);
  if (!read) throw new Error("unread");
  const ledger = buildLedger(read, rules, [invoice]);
  const { look } = ledger;

  it("ranks what matters most first, each with what it puts at stake", () => {
    expect(
      look.findings.map((finding) => [
        finding.severity,
        finding.label,
        finding.atStake,
      ])
    ).toEqual([
      ["suspicious", "Lookalike payee", 7300],
      ["suspicious", "Large payment, new payee", 12_000],
      ["duplicate", "Probable duplicate", 1200],
      ["duplicate", "Duplicate, same day", 45],
      ["unusual", "Usage bill jumped", 1745.3],
      ["check", "Marked to check", 14.5],
    ]);
    expect(look.priority).toBe(2);
    expect(look.priorityIsLarge).toBe(true);
  });

  it("never repeats a finding the counting already made as a row of its own", () => {
    const findings = ledger.sheets[1];
    const keys = (findings?.rows ?? [])
      .filter((row) => row[0] !== null)
      .map((row) => `${String(row[1])}|${String(row[2])}|${String(row[3])}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(
      look.findings.filter((finding) => finding.label === "Marked to check")
    ).toHaveLength(1);
  });

  it("checks the file itself, and says what came out fine", () => {
    expect(look.checks.map((check) => [check.ok, check.brief])).toEqual([
      [
        true,
        "the balance column reconciles across all 44 rows (43 of 43 pairs of rows)",
      ],
      [true, "studio rent is consistent ($1,800 on the 2nd, every month)"],
      [
        true,
        "payroll is consistent ($6,000 on the 15th and 28th, every month)",
      ],
      [true, "there are no gaps in the dates"],
    ]);
  });

  it("holds the export up against the other files in the chat", () => {
    const [lookalike, , twice] = look.findings;
    expect(lookalike?.detail).toContain('spelled without the "u"');
    expect(lookalike?.references).toEqual([
      'Worth noting: the invoice you sent uses the correct spelling, "Larkspur Print House".',
    ]);
    expect(twice?.references).toEqual([
      '$1,200 is also the "Posters" line in the invoice you sent.',
    ]);
  });

  it("finds a balance that does not follow, and a regular payment that changed", () => {
    const broken = csv
      .replace(/(2026-06-15,Payroll,-6000\.00,)[\d.]+/u, "$1999.00")
      .replace("2026-07-28,Payroll,-6000.00", "2026-07-28,Payroll,-6500.00");
    const again = readTransactions(broken);
    if (!again) throw new Error("unread");
    const other = buildLedger(again, rules).look;
    expect(other.findings.map((finding) => finding.kind)).toEqual(
      expect.arrayContaining(["balance_break", "regular_changed"])
    );
    expect(
      other.findings.find((finding) => finding.kind === "regular_changed")
        ?.atStake
    ).toBe(500);
  });

  it("works out subscriptions per service, with usage bills beside them", () => {
    expect(
      ledger.services.map((service) => [
        service.payee,
        service.kind,
        service.normal,
      ])
    ).toEqual([
      ["Docs Suite", "subscription", 72],
      ["Sketchpad", "subscription", 45],
      ["Cloud Host", "usage", undefined],
    ]);
    expect(ledger.services[2]?.range).toEqual({ low: 400.25, high: 455.1 });
    expect(ledger.services[2]?.spikes).toEqual(["2026-07"]);
  });

  it("answers in an accountant's order, and keeps every cent", () => {
    const [first = "", second = "", third = ""] = statementAnswer(ledger);
    expect(first).toMatch(
      /^Two to look at first, both large:\n1\. "Larkspr Print House"/u
    );
    expect(first).toContain(
      '2. "Transfer to Q Rao Partners", $12,000 on Sunday 12 Jul.'
    );
    expect(second.indexOf("Duplicates:")).toBe(0);
    expect(second.indexOf("Also worth a look:")).toBeGreaterThan(0);
    expect(second).toContain("$2,200.40");
    expect(second).toContain(
      "Checked and fine: the balance column reconciles across all 44 rows"
    );
    expect(third).toMatch(
      /^Subscriptions: \$117 a month normally\. Docs Suite \$72, Sketchpad \$45\./u
    );
    expect(third).toContain("Jun $162 (includes the duplicate Sketchpad)");
    expect(third).toContain(
      "On top of that, usage-based: Cloud Host $400.25 to $455.10 a month, apart from the Jul spike."
    );
    expect(shownMoney(7752.6, "$")).toBe("$7,752.60");
    expect(shownMoney(-9800, "₹")).toBe("-₹9,800");
  });

  it("says where the charts are, since a quick preview does not draw them", () => {
    expect(
      statementFileCaption([
        { name: "Transactions", charts: 0 },
        { name: "Monthly summary", charts: 1 },
        { name: "Subscriptions", charts: 1 },
      ])
    ).toBe(
      "Tabs: Transactions, Monthly summary, Subscriptions. The charts are on Monthly summary and Subscriptions: Excel and Numbers draw them, a quick preview doesn't."
    );
  });
});
