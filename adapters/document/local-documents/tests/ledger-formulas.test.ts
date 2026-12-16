/**
 * A ledger made from their bank export keeps its totals live (W25): the monthly summary's Total is
 * each row's own SUM over its months, and a long summary's Net is income less expenses, each
 * written with the value worked out here beside it, so a phone's viewer shows the figure and Excel,
 * Numbers or Sheets recompute it when a month is changed. Before this the totals were typed values
 * (acceptance scenario 04, where no total was kept live). The Total expenses row, the Net row
 * and the Subscriptions totals are cells with a formula of their own; where office extras are off
 * (MOF6) every one is a typed value again. Made-up rows only.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  buildLedger,
  ledgerRulesSchema,
  ledgerWithoutFormulas,
  readTransactions,
} from "@core/documents/ledger";
import { documentSpecSchema } from "@core/ports/document";
import { createLocalDocumentsPort } from "../port";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };

const csv = [
  "Date,Description,Amount,Balance",
  "2026-05-01,Canva,-12.99,9000",
  "2026-05-02,Office rent,-1500.00,7500",
  "2026-05-03,Bluebird Printing Co,-300.00,7200",
  "2026-05-10,Client payment,2500.00,9700",
  "2026-06-01,Canva,-12.99,9687.01",
  "2026-06-02,Office rent,-1500.00,8187.01",
  "2026-06-03,Bluebird Printing Co,-4200.17,3986.84",
].join("\n");

function ledgerOf(text: string) {
  const read = readTransactions(text);
  if (!read) throw new Error("not read");
  return buildLedger(
    read,
    ledgerRulesSchema.parse({
      categories: [{ match: "bluebird", category: "Printing" }],
      subscriptions: ["Canva"],
    })
  );
}

async function rendered(ledger: ReturnType<typeof ledgerOf>) {
  return port.render(
    {
      spec: documentSpecSchema.parse({
        format: "xlsx",
        title: "Statement",
        sheets: ledger.sheets,
      }),
      author: "Test",
      createdAt: Date.parse("2026-11-20T00:00:00Z"),
    },
    ctl
  );
}

const part = (bytes: Uint8Array, name: string) =>
  strFromU8(unzipSync(bytes)[name] ?? new Uint8Array());

describe("a ledger's totals are live formulas with their values (W25)", () => {
  it("gives the monthly summary's Total column each row's own SUM over its months", () => {
    const ledger = ledgerOf(csv);
    const summary = ledger.sheets.find(
      (sheet) => sheet.name === "Monthly summary"
    );
    const total = summary?.columns.find((column) => column.header === "Total");
    expect(total?.formula).toBe("=SUM(B{r}:C{r})");
  });

  it("writes each Total with its value, matching the sums code did to the cent", async () => {
    const ledger = ledgerOf(csv);
    const file = await rendered(ledger);
    const sheetAt =
      ledger.sheets.findIndex((sheet) => sheet.name === "Monthly summary") + 1;
    const xml = part(file.bytes, `xl/worksheets/sheet${String(sheetAt)}.xml`);
    expect(xml).toContain("<f>SUM(B2:C2)</f>");
    const back = await port.readBack(
      { format: "xlsx", bytes: file.bytes },
      ctl
    );
    const rows = back.sheets?.[sheetAt - 1]?.rows ?? [];
    const totalOf = (label: string) =>
      Number(rows.find((row) => row[0] === label)?.[3]);
    expect(totalOf("Income")).toBe(2500);
    expect(totalOf("Total expenses")).toBeCloseTo(7526.15, 2);
    expect(totalOf("Net (income minus expenses)")).toBeCloseTo(-5026.15, 2);
  });

  it("makes the Total expenses row each month's SUM over the categories, and Net income less it", async () => {
    const ledger = ledgerOf(csv);
    const summary = ledger.sheets.find(
      (sheet) => sheet.name === "Monthly summary"
    );
    const labels = (summary?.rows ?? []).map((row) => row[0]);
    const expensesAt = labels.indexOf("Total expenses");
    const netAt = labels.indexOf("Net (income minus expenses)");
    expect(expensesAt).toBeGreaterThan(1);
    const file = await rendered(ledger);
    const sheetAt =
      ledger.sheets.findIndex((sheet) => sheet.name === "Monthly summary") + 1;
    const xml = part(file.bytes, `xl/worksheets/sheet${String(sheetAt)}.xml`);
    // Sheet rows: the header is 1, Income 2, the categories 3 to the row before Total expenses.
    const last = String(expensesAt + 1);
    const expensesRow = String(expensesAt + 2);
    for (const column of ["B", "C"]) {
      expect(xml).toContain(`<f>SUM(${column}3:${column}${last})</f>`);
      expect(xml).toContain(`<f>${column}2-${column}${expensesRow}</f>`);
    }
    // Each with the value code worked out, to the cent.
    const back = await port.readBack(
      { format: "xlsx", bytes: file.bytes },
      ctl
    );
    const rows = back.sheets?.[sheetAt - 1]?.rows ?? [];
    for (const at of [expensesAt, netAt]) {
      for (const column of [1, 2, 3]) {
        expect(Number(rows[at + 1]?.[column])).toBeCloseTo(
          Number(summary?.rows[at]?.[column]),
          2
        );
      }
    }
  });

  it("makes the Subscriptions totals SUMs over their services, with their values", async () => {
    const withUsage = [
      csv,
      "2026-05-04,Cloud hosting,-40.10,8000",
      "2026-06-05,Cloud hosting,-55.20,8000",
      "2026-07-06,Cloud hosting,-61.30,8000",
      "2026-07-01,Canva,-12.99,8000",
    ].join("\n");
    const ledger = ledgerOf(withUsage);
    const subscriptions = ledger.sheets.find(
      (sheet) => sheet.name === "Subscriptions"
    );
    const labels = (subscriptions?.rows ?? []).map((row) => row[0]);
    const usageAt = labels.indexOf("Usage-based total");
    const allAt = labels.indexOf("Subscriptions and usage");
    const fixedAt = labels.indexOf("Fixed subscriptions total");
    expect(usageAt).toBeGreaterThan(0);
    expect(allAt).toBeGreaterThan(0);
    expect(fixedAt).toBeGreaterThan(0);
    const services = fixedAt;
    const file = await rendered(ledger);
    const sheetAt =
      ledger.sheets.findIndex((sheet) => sheet.name === "Subscriptions") + 1;
    const xml = part(file.bytes, `xl/worksheets/sheet${String(sheetAt)}.xml`);
    // The three months are C to E; every service is a row from 2.
    expect(xml).toContain(`<f>SUM(C2:C${String(services + 1)})</f>`);
    expect(xml).toContain(`<f>SUM(E2:E${String(services + 1)})</f>`);
    const back = await port.readBack(
      { format: "xlsx", bytes: file.bytes },
      ctl
    );
    const rows = back.sheets?.[sheetAt - 1]?.rows ?? [];
    for (const at of [fixedAt, usageAt, allAt]) {
      for (const column of [2, 3, 4, 5]) {
        const typed = subscriptions?.rows[at]?.[column];
        if (typed === null || typed === undefined) continue;
        expect(Number(rows[at + 1]?.[column])).toBeCloseTo(Number(typed), 2);
      }
    }
  });

  it("writes no formula where office extras are off, each total keeping its value (MOF6)", async () => {
    const ledger = ledgerOf(csv);
    const plain = ledgerWithoutFormulas(ledger.sheets);
    expect(
      plain.every(
        (sheet) =>
          sheet.cellFormulas === undefined &&
          sheet.columns.every((column) => column.formula === undefined)
      )
    ).toBe(true);
    expect(plain.map((sheet) => sheet.rows)).toEqual(
      ledger.sheets.map((sheet) => sheet.rows)
    );
    const file = await port.render(
      {
        spec: documentSpecSchema.parse({
          format: "xlsx",
          title: "Statement",
          sheets: plain,
        }),
        author: "Test",
        createdAt: Date.parse("2026-11-20T00:00:00Z"),
      },
      ctl
    );
    const names = Object.keys(unzipSync(file.bytes)).filter((name) =>
      name.startsWith("xl/worksheets/sheet")
    );
    for (const name of names)
      expect(part(file.bytes, name)).not.toContain("<f>");
  });

  it("gives a long summary's Net as income less expenses", () => {
    const rowsOver = Array.from({ length: 14 }, (_, at) => {
      const month = String((at % 12) + 1).padStart(2, "0");
      const year = 2025 + Math.floor(at / 12);
      return `${String(year)}-${month}-05,Office rent,-1500.00,1000`;
    });
    const ledger = ledgerOf(
      ["Date,Description,Amount,Balance", ...rowsOver].join("\n")
    );
    const summary = ledger.sheets.find(
      (sheet) => sheet.name === "Monthly summary"
    );
    expect(summary?.columns.at(-1)?.formula).toBe("=B{r}-C{r}");
  });
});
