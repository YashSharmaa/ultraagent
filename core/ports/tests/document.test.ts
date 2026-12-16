/**
 * A made sheet's formulas are right by construction (OM-2). A column's formula is each row's own,
 * so one that reads a fixed data-row cell where it means its own row is refused back with the
 * reason, before any file is drawn; a formula column that comes out the same on every row while the
 * cells it reads differ is caught on the read-back; and one wide row is noticed. Made-up sheets,
 * in other orders, names and scripts than the replay that found it.
 */
import { describe, expect, it } from "vitest";
import {
  flatFormulaColumns,
  oneWideRow,
  sheetColumnFormulaProblem,
  sheetFormulaProblem,
  sheetSchema,
} from "../document";

describe("a column's formula reads its own row (OM-2)", () => {
  it.each([
    // A tiered rate that reads the first row's figure on every row.
    "=MIN(B2,400000)*4%+MAX(B2-400000,0)*9%",
    // Grades, with the score in the third column and the first data row named.
    '=IF(C2>=90,"A",IF(C2>=75,"B","C"))',
    // An invoice's amount, quantity and price in another order, from a later row.
    "=D3*E3",
    // A row reference mixed with a fixed one: still every row reads row 2's rate.
    "=B{r}*C2",
  ])("refuses %s, saying to use {r}", (formula) => {
    const problem = sheetColumnFormulaProblem(formula);
    expect(problem).toBeDefined();
    expect(problem).toContain("{r}");
    const parsed = sheetSchema.safeParse({
      name: "S",
      columns: [{ header: "Out", formula }],
      rows: [],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toContain("{r}");
  });

  it.each([
    "=MIN(B{r},400000)*4%+MAX(B{r}-400000,0)*9%",
    '=IF(C{r}>=90,"क",IF(C{r}>=75,"ख","ग"))',
    "=ROUND(D{r}*E{r},2)",
    // One cell meant for every row, said so with its row anchored.
    "=D{r}*$F$2",
    "=E{r}/F$2",
    // A running total: a range from the first row to this one.
    "=SUM(B$2:B{r})",
    // Text that only looks like a cell.
    '=IF(B{r}>0,"B2 paid","due")',
    // No cell at all.
    "=1+1",
  ])("takes %s", (formula) => {
    expect(sheetColumnFormulaProblem(formula)).toBeUndefined();
  });

  it.each(["=B{r}*Rates!B2", "=C{r}*'दरें 2026'!$C$3"])(
    "never reads %s's cell on another sheet as a fixed row of this one (OX8)",
    (formula) => {
      // Whatever the workbook's own check says of the other sheet, the hint is never this sheet's.
      expect(sheetColumnFormulaProblem(formula) ?? "").not.toContain("{r}");
    }
  );

  it("refuses a column formula with no {r} that reads the sheet, which every row would show alike", () => {
    expect(sheetColumnFormulaProblem("=SUM(B2:B7)")).toContain("{r}");
    expect(sheetColumnFormulaProblem("=$B$2*0.05")).toContain("{r}");
    // One anchored cell alone is one figure on every row: said as a value, not refused as a slip.
    expect(sheetColumnFormulaProblem("=$F$2")).toContain("as a value");
  });

  it("leaves a single cell's own formula as it was: a total row's SUM is code's (W25)", () => {
    expect(sheetFormulaProblem("=SUM(B2:B9)")).toBeUndefined();
    expect(sheetFormulaProblem("=B2-C9")).toBeUndefined();
    const parsed = sheetSchema.safeParse({
      name: "S",
      columns: [{ header: "A" }, { header: "B" }],
      rows: [[1, 2]],
      cellFormulas: [{ row: 0, column: 1, formula: "=SUM(A2:A2)" }],
    });
    expect(parsed.success).toBe(true);
  });
});

/** A sheet as the read-back gives it: the header, then the data rows, then any total. */
const readOf = (rows: readonly (readonly string[])[]) => ({ rows });

/** Payroll, in Hindi, its total column made by the formula given. */
const payroll = (formula: string) =>
  sheetSchema.parse({
    name: "वेतन",
    columns: [
      { header: "नाम" },
      { header: "घंटे", kind: "number" },
      { header: "दर", kind: "money" },
      { header: "कुल", kind: "money", formula },
    ],
    rows: [
      ["सीमा", 40, 300, null],
      ["अर्जुन", 35, 300, null],
      ["फ़रहाना", 20, 300, null],
    ],
  });

/** Columns named one item each. */
const itemColumns = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    header: `Item ${String(at + 1)}`,
  }));

describe("a formula column the same on every row while its inputs differ (OM-2)", () => {
  it("names the column and its one value where it reads a fixed row and the rows differ", () => {
    // It passes the column check: its row is anchored, so the backstop is what catches it.
    expect(sheetColumnFormulaProblem("=$B$2*C{r}")).toBeUndefined();
    const flat = flatFormulaColumns(
      payroll("=$B$2*C{r}"),
      readOf([
        ["नाम", "घंटे", "दर", "कुल"],
        ["सीमा", "40", "300", "12000"],
        ["अर्जुन", "35", "300", "12000"],
        ["फ़रहाना", "20", "300", "12000"],
      ])
    );
    expect(flat).toEqual([{ column: 3, header: "कुल", value: "12000" }]);
  });

  it("passes the same column where every row's own figures make it", () => {
    expect(
      flatFormulaColumns(
        payroll("=B{r}*C{r}"),
        readOf([
          ["नाम", "घंटे", "दर", "कुल"],
          ["सीमा", "40", "300", "12000"],
          ["अर्जुन", "35", "300", "10500"],
          ["फ़रहाना", "20", "300", "6000"],
        ])
      )
    ).toEqual([]);
  });

  it("passes a cap that every row reaches, where the fixed cell is a setting and not a row's figure (OX8)", () => {
    const spec = sheetSchema.parse({
      name: "Provision",
      columns: [
        { header: "Verkäufer" },
        { header: "Umsatz", kind: "money" },
        { header: "Provision", kind: "money", formula: "=MIN(B{r}*0.1,$D$2)" },
        { header: "Obergrenze", kind: "money" },
      ],
      rows: [
        ["Jana", 90000, null, 5000],
        ["Lukas", 70000, null, null],
        ["Mirela", 120000, null, null],
      ],
    });
    expect(
      flatFormulaColumns(
        spec,
        readOf([
          ["Verkäufer", "Umsatz", "Provision", "Obergrenze"],
          ["Jana", "90000", "5000", "5000"],
          ["Lukas", "70000", "5000", ""],
          ["Mirela", "120000", "5000", ""],
        ])
      )
    ).toEqual([]);
  });

  it("passes a column that is the same because its inputs are, or that reads no fixed cell", () => {
    const spec = sheetSchema.parse({
      name: "Fees",
      columns: [
        { header: "Student" },
        { header: "Fee", kind: "money" },
        { header: "With late fee", kind: "money", formula: "=B{r}+$D$2" },
        { header: "Late fee", kind: "money" },
        { header: "Capped", kind: "money", formula: "=MIN(B{r},500)" },
      ],
      rows: [
        ["Ines", 800, null, 50, null],
        ["Tomasz", 800, null, null, null],
        ["Wanjiru", 800, null, null, null],
      ],
    });
    expect(
      flatFormulaColumns(
        spec,
        readOf([
          ["Student", "Fee", "With late fee", "Late fee", "Capped"],
          ["Ines", "800", "850", "50", "500"],
          ["Tomasz", "800", "850", "", "500"],
          ["Wanjiru", "800", "850", "", "500"],
        ])
      )
    ).toEqual([]);
  });
});

describe("one wide row (OM-2)", () => {
  it("notices a sheet of one data row across many columns", () => {
    expect(
      oneWideRow(
        sheetSchema.parse({
          name: "S",
          columns: itemColumns(8),
          rows: [Array.from({ length: 8 }, (_, at) => at)],
        })
      )
    ).toBe(true);
  });

  it("leaves a sheet of rows, or one short row, alone", () => {
    expect(
      oneWideRow(
        sheetSchema.parse({
          name: "S",
          columns: itemColumns(8),
          rows: [
            Array.from({ length: 8 }, (_, at) => at),
            Array.from({ length: 8 }, (_, at) => at + 1),
          ],
        })
      )
    ).toBe(false);
    expect(
      oneWideRow(
        sheetSchema.parse({
          name: "S",
          columns: itemColumns(3),
          rows: [[1, 2, 3]],
        })
      )
    ).toBe(false);
  });
});
