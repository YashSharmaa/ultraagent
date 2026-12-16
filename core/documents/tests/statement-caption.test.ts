/**
 * A statement's answer said as its file's caption, where one reply holds (MZ5; decision
 * SXS2-P3-1): what they asked first, one compact line each, every finding and each month's
 * subscription total, then the detail while room is left, then a line naming what the file holds
 * that the caption did not say. The acceptance run's 40 put two of six findings and no month in the
 * chat, then "The rest is in the Findings tab." Made-up data only, in 40's shape: 237 rows of a
 * business account from August to October, six planted items.
 */
import { describe, expect, it } from "vitest";
import { testPlane } from "@tests/helpers/control-plane";
import {
  longStatementCsv,
  longStatementRules,
  monthsFrom,
  recurringDuplicateCsv,
} from "@tests/helpers/long-statement";
import { buildLedger, ledgerRulesSchema, readTransactions } from "../ledger";
import { statementCaption, statementFileCaption } from "../statement";

/** The product's own words for the caption's last line, as the schema's defaults give them. */
const { files } = testPlane().copy;

/** A made-up account, a balance after every row, worked out so it reconciles. */
function account(rows: readonly (readonly [string, string, number])[]) {
  let balance = 4_825_000;
  return [
    "date,description,amount_usd,balance_usd",
    ...rows.map(([date, payee, amount]) => {
      balance += Math.round(amount * 100);
      return `${date},${payee},${amount.toFixed(2)},${(balance / 100).toFixed(2)}`;
    }),
  ].join("\n");
}

const months = ["2026-08", "2026-09", "2026-10"] as const;
const usage: Readonly<Record<(typeof months)[number], readonly number[]>> = {
  "2026-08": [-503.76, -223.39],
  "2026-09": [-417.19, -205.05],
  "2026-10": [-2940.17, -309.21],
};
const rows: (readonly [string, string, number])[] = [];
for (const month of months) {
  const [compute = 0, model = 0] = usage[month];
  rows.push(
    [`${month}-01`, "Docs Suite", -72],
    [`${month}-02`, "Office rent", -1800],
    [`${month}-03`, "Sketchpad", -45],
    [`${month}-05`, "Notepad Cloud", month === "2026-10" ? -192 : -96],
    [`${month}-07`, "Team Chat", -87.5],
    [`${month}-09`, "Code Host", -44],
    [`${month}-11`, "Video Calls", -15.99],
    [`${month}-15`, "Payroll", -12_000],
    [`${month}-20`, "Cloud Compute", compute],
    [`${month}-21`, "Model API", model],
    [`${month}-28`, "Payroll", -12_000],
    [`${month}-06`, "Client payout", 21_000],
    [`${month}-19`, "Client payout", 17_500]
  );
}
rows.push(
  // Planted: a same-day duplicate, a supplier paid twice, a lookalike and a large new payee.
  ["2026-09-03", "Sketchpad", -45],
  ["2026-09-12", "Harbor Design Studio", -2400],
  ["2026-09-14", "Harbor Design Studio", -2400],
  ["2026-10-02", "Harbr Design Studio", -9800],
  ["2026-10-18", "Transfer to R Mehta Consulting", -15_000]
);
// Everyday spending: each amount its own, so nothing ordinary reads as paid twice, and each payee's
// within a third of its usual, so nothing ordinary reads as a jump.
const everyday = [
  ["Fuel Stop", 62],
  ["Courier Co", 38],
  ["Team lunch", 84],
  ["Air Carrier", 219],
  ["Hotel Stay", 176],
  ["Cab Ride", 27],
  ["Stationers", 33],
  ["Market Place", 51],
  ["Coffee House", 26],
] as const;
for (let at = 0; rows.length < 237; at += 1) {
  const month = months[at % 3] ?? "2026-08";
  const day = String((at % 27) + 1).padStart(2, "0");
  const [payee, usual] = everyday[at % everyday.length] ?? everyday[0];
  rows.push([`${month}-${day}`, payee, -(usual + ((at * 17) % 900) / 100)]);
}
const csv = account(rows.toSorted((a, b) => a[0].localeCompare(b[0])));
const rules = ledgerRulesSchema.parse({
  categories: [
    { match: "Harbor", category: "Design" },
    { match: "Harbr", category: "Design" },
    { match: "Payroll", category: "Payroll" },
    { match: "rent", category: "Rent" },
    { match: "payout", category: "Income" },
  ],
});

describe("a statement's answer as its file's caption (SXS2-P3-1)", () => {
  const read = readTransactions(csv);
  if (!read) throw new Error("unread");
  const ledger = buildLedger(read, rules);
  const tabs = statementFileCaption(
    ledger.sheets.map((sheet) => ({
      name: sheet.name,
      charts: sheet.chart === undefined ? 0 : 1,
    }))
  );
  const caption = statementCaption(
    ledger,
    { room: 1000 - tabs.length - 2, most: 1000 },
    files
  );

  it("reads the 237 rows and finds the six planted items", () => {
    expect(ledger.rows).toBe(237);
    expect(ledger.look.findings.map((finding) => finding.label)).toEqual([
      "Lookalike payee",
      "Large payment, new payee",
      "Probable duplicate",
      "Duplicate, same day",
      "Usage bill jumped",
      "Charge jumped",
    ]);
  });

  it("says every finding and each month's subscription total, in one caption", () => {
    const { text } = caption;
    expect(text.length).toBeLessThanOrEqual(1000);
    // Each month's total, with why one differs (40: "tell me what we spend on subscriptions each
    // month" was only in the file).
    expect(text).toContain("Aug $360.49");
    expect(text).toContain("Sep $405.49 (includes the duplicate Sketchpad)");
    expect(text).toContain("Oct $456.49 (Notepad Cloud at double)");
    // Both duplicates, and every other finding, each as a whole line.
    expect(text).toContain(
      "Sketchpad charged $45 twice on the same day, 3 Sep."
    );
    expect(text).toContain(
      "Harbor Design Studio: $2,400 twice, 12 Sep and 14 Sep."
    );
    expect(text).toContain(
      '"Harbr Design Studio" took $9,800 on 2 Oct, a near-copy of Harbor Design Studio.'
    );
    expect(text).toContain(
      '"Transfer to R Mehta Consulting", $15,000 on Sunday 18 Oct'
    );
    expect(text).toContain("Notepad Cloud charged $192 on 5 Oct");
    expect(text).toContain("Cloud Compute jumped to $2,940.17 on 20 Oct");
    for (const finding of ledger.look.findings) {
      expect(text).toContain(finding.brief ?? finding.detail);
    }
    // In the order an accountant gives them.
    expect(text).toMatch(/^Two to look at first, both large:\n1\. "Harbr/u);
    expect(text.indexOf("Duplicates:")).toBeGreaterThan(0);
    expect(text.indexOf("Also worth a look:")).toBeGreaterThan(
      text.indexOf("Duplicates:")
    );
    expect(text.indexOf("Subscriptions by month:")).toBeGreaterThan(
      text.indexOf("Also worth a look:")
    );
  });

  it("leaves the file's own line its room, and names what it left, by tab", () => {
    expect(caption.text.length).toBeLessThanOrEqual(1000 - tabs.length - 2);
    expect(caption.text).not.toContain("The rest is in the Findings tab.");
    // Every finding and month went, so what is left is the detail, each named by its tab.
    expect(caption.left).toEqual(["why", "checks", "services", "usage"]);
    expect(caption.text.split("\n\n").at(-1)).toBe(
      "In the Findings tab: why each one matters and what checked out fine. In the Subscriptions tab: each subscription's cost and the usage-based bills."
    );
  });

  it("says the detail in its place while room is left, and names nothing it said", () => {
    const roomy = statementCaption(ledger, { room: 4000, most: 4000 }, files);
    expect(roomy.left).toEqual([]);
    expect(roomy.text).toContain(
      "That is the classic payment-diversion pattern."
    );
    expect(roomy.text).toContain(
      "Subscriptions: $360.49 a month normally. Docs Suite $72"
    );
    expect(roomy.text).toContain("Checked and fine:");
    expect(roomy.text).toContain("On top of that, usage-based: Cloud Compute");
    expect(roomy.text).not.toMatch(/In the \w+ tab: /u);
  });

  it("where even the compact lines run past the caption, counts the findings it could not say", () => {
    const tight = statementCaption(ledger, { room: 520, most: 520 }, files);
    const { text } = tight;
    expect(text.length).toBeLessThanOrEqual(520);
    expect(tight.left).toContain("findings");
    expect(text).toMatch(/In the Findings tab: \d more to check/u);
    // The first thing to check is never the one left out.
    expect(text).toContain('"Harbr Design Studio"');
    // Whatever it says is whole: every line is a finding's whole line, a head or the last line.
    const lines = text.split("\n").filter((line) => line !== "");
    const notWhole = lines
      .map((line) => line.replace(/^(?:\d+\. |- )/u, ""))
      .filter(
        (said) =>
          !ledger.look.findings.some(
            (finding) => said === (finding.brief ?? finding.detail)
          ) &&
          !said.endsWith(":") &&
          !said.startsWith("Subscriptions by month:") &&
          !said.startsWith("In the ")
      );
    expect(notWhole).toEqual([]);
  });

  it.each([
    ["a phone's tight caption", 450],
    ["a tighter one", 360],
  ] as const)(
    "with %s, still one caption: every line whole, and it ends on what it left, by tab",
    (_case, chars) => {
      const tight = statementCaption(
        ledger,
        { room: chars, most: chars },
        files
      );
      expect(tight.text.length).toBeLessThanOrEqual(chars);
      expect(tight.text.split("\n\n").at(-1)).toMatch(/^In the \w+ tab: /u);
      // The first thing to check is never the one left out while anything else is said.
      expect(tight.text).toContain('"Harbr Design Studio"');
      for (const line of tight.text.split("\n")) {
        const said = line.replace(/^(?:\d+\. |- )/u, "");
        expect(
          said === "" ||
            said.endsWith(":") ||
            said.startsWith("Subscriptions by month:") ||
            said.startsWith("In the ") ||
            ledger.look.findings.some(
              (finding) => said === (finding.brief ?? finding.detail)
            )
        ).toBe(true);
      }
    }
  );

  it("is never left out of the one message, even where nothing but its last line fits", () => {
    // Before the cold check this was no caption at all, and the answer went as a message of its
    // own ahead of the file: two messages where one reply holds (SXS2-P3-6).
    const least = statementCaption(ledger, { room: 80, most: 80 }, files);
    expect(least.text).toMatch(/^In the Findings tab: 6 more to check/u);
    expect(least.left).toContain("findings");
    expect(least.left).toContain("months");
  });
});

/** A long account (`tests/helpers/long-statement.ts`) as its ledger, and its caption's room. */
function longLedger(exported: string) {
  const read = readTransactions(exported);
  if (!read) throw new Error("unread");
  const built = buildLedger(read, ledgerRulesSchema.parse(longStatementRules));
  const line = statementFileCaption(
    built.sheets.map((sheet) => ({
      name: sheet.name,
      charts: sheet.chart === undefined ? 0 : 1,
    }))
  );
  return { ledger: built, room: 1000 - line.length - 2 };
}

/** The month-by-month line of a caption, without its head. */
const monthLine = (text: string) =>
  /^Subscriptions by month: (.+)\.$/mu.exec(text)?.[1] ?? "";

/** A month's short name with no year after it, and not the start of a run that ends with one. */
const yearless =
  /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b(?! 20\d\d| to )/u;

describe("a long statement's caption, where one reply holds (SXS2-P3-6)", () => {
  it("34 months with a duplicate that recurs: one caption, every month in one line, each named with its year", () => {
    // Sketchpad charged twice on the same day in every fourth month.
    const { ledger: long, room } = longLedger(recurringDuplicateCsv());
    expect(long.months).toHaveLength(34);
    expect(
      long.look.findings.filter((finding) => finding.severity === "duplicate")
    ).toHaveLength(10);
    const caption = statementCaption(long, { room, most: 1000 }, files);
    // One caption, where before the cold check there was none and the answer went on its own.
    expect(caption.text.length).toBeLessThanOrEqual(1000);
    expect(caption.text).toMatch(
      /^Two to look at first, both large:\n1\. "Harbr/u
    );
    // Every month in one line: the usual total once, and each other total with its months, each
    // named with its year, since 34 months repeat month names and "Jan ... Jan" says nothing.
    expect(monthLine(caption.text)).toBe(
      "$360.49 a month, except $405.49 in Apr 2024, Aug 2024, Dec 2024, Apr 2025, Aug 2025, Dec 2025, Apr 2026 and Aug to Sep 2026; $456.49 in Oct 2026"
    );
    // A date in a finding carries its year too: "3 Apr" was any of three Aprils.
    expect(caption.text).not.toMatch(yearless);
    expect(caption.text).toContain(
      "- Sketchpad charged $45 twice on the same day, 3 Apr 2024."
    );
    // The duplicates are said ahead of why a month differs, and whatever went unsaid is counted
    // by its tab, with every line said whole.
    expect(
      long.look.findings.filter(
        (finding) =>
          finding.severity === "duplicate" &&
          caption.text.includes(`- ${finding.brief ?? finding.detail}`)
      ).length
    ).toBeGreaterThanOrEqual(6);
    expect(caption.left).toContain("monthWhy");
    expect(caption.text.split("\n\n").at(-1)).toMatch(
      /^In the Findings tab: \d+ more to check/u
    );
    for (const line of caption.text.split("\n")) {
      const said = line.replace(/^(?:\d+\. |- )/u, "");
      expect(
        said === "" ||
          said.endsWith(":") ||
          said.startsWith("Subscriptions by month:") ||
          said.startsWith("Checked and fine:") ||
          said.startsWith("In the ") ||
          long.look.findings.some(
            (finding) => said === (finding.brief ?? finding.detail)
          )
      ).toBe(true);
    }
  });

  it("12 months with four price changes: every duplicate and every jump said, the months' reasons the first to go", () => {
    const { ledger: priced, room } = longLedger(
      longStatementCsv({
        months: monthsFrom("2025-11", 12),
        priced: [
          { payee: "Docs Suite", before: "2026-02", price: 64 },
          { payee: "Sketchpad", before: "2026-04", price: 40 },
          { payee: "Team Chat", before: "2026-07", price: 80 },
          { payee: "Code Host", before: "2026-08", price: 40 },
        ],
      })
    );
    expect(priced.look.findings.map((finding) => finding.label)).toEqual([
      "Lookalike payee",
      "Large payment, new payee",
      "Probable duplicate",
      "Duplicate, same day",
      "Usage bill jumped",
      "Charge jumped",
    ]);
    const caption = statementCaption(priced, { room, most: 1000 }, files);
    // Within the file's own line's room: before, 999 characters left it out, with the same-day
    // duplicate and both jumps.
    expect(caption.text.length).toBeLessThanOrEqual(room);
    for (const finding of priced.look.findings) {
      expect(caption.text).toContain(finding.brief ?? finding.detail);
    }
    // Twelve months, each month name once: no year is needed, and months that run the same fold.
    expect(monthLine(caption.text)).toBe(
      "Nov to Jan $335.99 each, Feb to Mar $343.99 each, Apr to Jun $348.99 each, Jul $356.49, Aug $360.49, Sep $405.49, Oct $456.49"
    );
    // Why a month differs went first, and the caption's last line says the tab holds it.
    expect(caption.left).toContain("monthWhy");
    expect(caption.text.split("\n\n").at(-1)).toContain(
      "In the Subscriptions tab: why some months differ,"
    );
  });

  it("18 months with two price changes: every finding said, each month named with its year", () => {
    const { ledger: priced, room } = longLedger(
      longStatementCsv({
        months: monthsFrom("2025-05", 18),
        priced: [
          { payee: "Docs Suite", before: "2025-12", price: 64 },
          { payee: "Team Chat", before: "2026-06", price: 80 },
        ],
      })
    );
    const caption = statementCaption(priced, { room, most: 1000 }, files);
    expect(caption.text.length).toBeLessThanOrEqual(1000);
    // Before, both duplicates and both jumps went unsaid behind 18 months said one by one.
    for (const finding of priced.look.findings) {
      expect(caption.text).toContain(finding.brief ?? finding.detail);
    }
    expect(monthLine(caption.text)).toBe(
      "May to Nov 2025 $344.99 each, Dec 2025 to May 2026 $352.99 each, Jun to Aug 2026 $360.49 each, Sep 2026 $405.49, Oct 2026 $456.49"
    );
    expect(caption.text).not.toMatch(yearless);
  });

  it("at every size, a caption, within it, and no finding unsaid while why a month differs is said", () => {
    const { ledger: priced } = longLedger(
      longStatementCsv({
        months: monthsFrom("2025-11", 12),
        priced: [
          { payee: "Docs Suite", before: "2026-02", price: 64 },
          { payee: "Sketchpad", before: "2026-04", price: 40 },
          { payee: "Team Chat", before: "2026-07", price: 80 },
          { payee: "Code Host", before: "2026-08", price: 40 },
        ],
      })
    );
    for (let most = 400; most <= 1500; most += 25) {
      const caption = statementCaption(
        priced,
        { room: most - 148, most },
        files
      );
      expect(caption.text.length).toBeLessThanOrEqual(most);
      // Whatever it left, its last line names by tab.
      expect(
        caption.left.length === 0 ||
          /^In the \w+ tab: /u.test(caption.text.split("\n\n").at(-1) ?? "")
      ).toBe(true);
      // A month's reason in brackets is said only where every finding is (SXS2-P3-6).
      expect(
        !caption.left.includes("findings") ||
          !monthLine(caption.text).includes("(")
      ).toBe(true);
    }
  });
});
