/**
 * The files-and-media round's office work (B4; decisions MOF1 to MOF4): a sheet's formula column
 * and total row, worked out to the cent and written with their values, from the short list only;
 * conditional formatting; a deck's text runs changed on one slide and nothing else; and contact
 * cards read back field for field. IronCalc recomputes the same workbook in the machine (the runner
 * lane, `scripts/lib/scenarios/b4`); here the values are held against sums done in the test.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  contactsFromTable,
  documentEditSchema,
  documentSpecSchema,
  sheetFormulaProblem,
  sheetSchema,
} from "@core/ports/document";
import type { DocumentSpecInput } from "@core/ports/document";
import { evaluateFormula, formulaNumber, formulaText } from "../formula";
import type { FormulaValue } from "../formula";
import { createLocalDocumentsPort } from "../port";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };

async function made(spec: DocumentSpecInput) {
  return port.render(
    {
      spec: documentSpecSchema.parse(spec),
      author: "Test",
      createdAt: Date.parse("2026-11-16T00:00:00Z"),
    },
    ctl
  );
}

const part = (bytes: Uint8Array, name: string) =>
  strFromU8(unzipSync(bytes)[name] ?? new Uint8Array());

/** Prices and quantities with awkward cents, drawn in code, so the totals are not round. */
const lines = Array.from({ length: 40 }, (_, index) => {
  const price =
    Math.round((3.17 + index * 1.29 + (index % 7) * 0.33) * 100) / 100;
  const quantity = (index % 5) + 1;
  return [`Item ${String(index + 1)}`, price, quantity, null] as const;
});

const cents = (value: number) => Math.round(value * 100);

describe("a sheet's formula column and total row (MOF1)", () => {
  it("writes each row's formula with its value, and totals that match the sums done here to the cent", async () => {
    const file = await made({
      format: "xlsx",
      title: "Order lines",
      sheets: [
        {
          name: "Lines",
          columns: [
            { header: "Item" },
            { header: "Price", kind: "money" },
            { header: "Qty", kind: "number" },
            { header: "Amount", kind: "money", formula: "=ROUND(B{r}*C{r},2)" },
          ],
          rows: lines.map((line) => [...line]),
          totals: [3, 2],
        },
      ],
    });
    const sheet = part(file.bytes, "xl/worksheets/sheet1.xml");
    // Each row's own formula, by its row number, with its value beside it.
    expect(sheet).toContain('<c r="D2" s=');
    expect(sheet).toContain("<f>ROUND(B2*C2,2)</f>");
    expect(sheet).toContain("<f>ROUND(B41*C41,2)</f>");
    expect(sheet).toContain("<f>SUM(D2:D41)</f>");
    expect(part(file.bytes, "xl/workbook.xml")).toContain('fullCalcOnLoad="1"');

    const back = await port.readBack(
      { format: "xlsx", bytes: file.bytes },
      ctl
    );
    const rows = back.sheets?.[0]?.rows ?? [];
    expect(rows).toHaveLength(42);
    const amounts = lines.map(([, price, quantity]) => cents(price * quantity));
    rows.slice(1, 41).forEach((row, index) => {
      expect(cents(Number(row[3]))).toBe(amounts[index]);
    });
    const total = rows[41] ?? [];
    expect(total[0]).toBe("Total");
    expect(cents(Number(total[3]))).toBe(amounts.reduce((a, b) => a + b, 0));
    expect(Number(total[2])).toBe(
      lines.reduce((sum, [, , quantity]) => sum + quantity, 0)
    );
  });

  it("computes the short list as a spreadsheet does: SUMIF, COUNTIF, AVERAGEIF, IF, COUNTA and ROUND half away from zero", () => {
    const grid = new Map<string, string | number>(
      Object.entries({
        A1: "Kind",
        B1: "Amount",
        A2: "rent",
        B2: 1200,
        A3: "Food",
        B3: 45.5,
        A4: "food",
        B4: 30.25,
        A5: "fuel",
        B5: -12.5,
        B6: "n/a",
      })
    );
    const read = (column: number, row: number): FormulaValue => {
      const held = grid.get(
        `${String.fromCharCode(65 + column)}${String(row)}`
      );
      if (held === undefined) return { kind: "empty" };
      return Number.isFinite(Number(held)) && held !== ""
        ? formulaNumber(Number(held))
        : formulaText(String(held));
    };
    const value = (formula: string) => {
      const found = evaluateFormula(formula, read, 6);
      if (found === undefined) return undefined;
      if (found.kind === "number") return found.number;
      if (found.kind === "text") return found.text;
      return found;
    };
    expect(value('=SUMIF(A2:A6,"food",B2:B6)')).toBe(75.75);
    expect(value('=SUMIF(B:B,">100")')).toBe(1200);
    expect(value('=COUNTIF(A2:A6,"f*")')).toBe(3);
    expect(value('=AVERAGEIF(B2:B6,"<0")')).toBe(-12.5);
    expect(value("=COUNTA(A2:A6)")).toBe(4);
    expect(value("=COUNT(B2:B6)")).toBe(4);
    expect(value('=IF(B5<0,"refund","charge")')).toBe("refund");
    expect(value("=ROUND(2.675,2)")).toBe(2.68);
    expect(value("=ROUND(-2.5,0)")).toBe(-3);
    expect(value("=MAX(B2:B6)-MIN(B2:B6)")).toBe(1212.5);
    expect(value("=B2/0")).toEqual({ kind: "error", error: "#DIV/0!" });
    // What it cannot compute it leaves to the spreadsheet, rather than guessing.
    expect(value("=VLOOKUP(1,A1:B2,2)")).toBeUndefined();
  });

  it.each([
    ['=INDIRECT("A"&2)', "INDIRECT"],
    ['=HYPERLINK("https://example.invalid","x")', "HYPERLINK"],
    ['=WEBSERVICE("https://example.invalid")', "WEBSERVICE"],
    ["=VLOOKUP(1,A1:B2,2)", "VLOOKUP"],
    ["=SUM([Book2.xlsx]Sheet1!A1)", "not safe"],
    ["=SUM(Other!A1:A3)", "not safe"],
    ["=cmd|' /C calc'!A0", "not safe"],
  ])("refuses %s", (formula, why) => {
    expect(sheetFormulaProblem(formula)).toContain(why);
    const parsed = sheetSchema.safeParse({
      name: "S",
      columns: [{ header: "X", formula }],
      rows: [],
    });
    expect(parsed.success).toBe(false);
  });

  it("keeps a cell's own text that starts with = as text, never a formula", async () => {
    const file = await made({
      format: "xlsx",
      title: "Plain",
      sheets: [
        {
          name: "S",
          columns: [
            { header: "Note" },
            // Each row's own (OM-2): a column formula with no {r} is refused now.
            { header: "Sum", formula: "=COUNTA(A{r})" },
          ],
          rows: [['=HYPERLINK("https://example.invalid")', null]],
        },
      ],
    });
    const sheet = part(file.bytes, "xl/worksheets/sheet1.xml");
    expect(sheet).toContain(
      't="inlineStr"><is><t xml:space="preserve">=HYPERLINK('
    );
    expect(sheet).not.toContain("<f>HYPERLINK");
  });

  it("shades a column by rule with conditional formatting over its data rows, never the total", async () => {
    const file = await made({
      format: "xlsx",
      title: "Shaded",
      sheets: [
        {
          name: "S",
          columns: [{ header: "Who" }, { header: "Change", kind: "money" }],
          rows: [
            ["a", 12],
            ["b", -4],
            ["c", 30],
          ],
          totals: [1],
          highlight: [
            { column: 1, rule: "neg" },
            { column: 1, rule: "above", value: 20 },
            { column: 1, rule: "top", value: 2 },
          ],
        },
      ],
    });
    const sheet = part(file.bytes, "xl/worksheets/sheet1.xml");
    expect(sheet).toContain(
      '<conditionalFormatting sqref="B2:B4"><cfRule type="cellIs" dxfId="0" priority="1" operator="lessThan"><formula>0</formula></cfRule></conditionalFormatting>'
    );
    expect(sheet).toContain('operator="greaterThan"><formula>20</formula>');
    expect(sheet).toContain(
      '<cfRule type="top10" dxfId="1" priority="3" rank="2"/>'
    );
    // Conditional formatting sits after the data and before the page margins, as Excel requires.
    expect(sheet.indexOf("<conditionalFormatting")).toBeGreaterThan(
      sheet.indexOf("</sheetData>")
    );
    expect(sheet.indexOf("<conditionalFormatting")).toBeLessThan(
      sheet.indexOf("<pageMargins")
    );
    expect(part(file.bytes, "xl/styles.xml")).toContain('<dxfs count="2">');
    // Every part still reads back as a spreadsheet does.
    const back = await port.readBack(
      { format: "xlsx", bytes: file.bytes },
      ctl
    );
    expect(back.sheets?.[0]?.rows.at(-1)?.[1]).toBe("38");
  });
});

describe("a deck someone sent, changed on its text runs (MOF3)", () => {
  async function deck() {
    return made({
      format: "pptx",
      title: "Quarterly review",
      slides: [
        { title: "Quarterly review", bullets: [] },
        { title: "Revenue", bullets: ["Revenue grew 12%", "Margin held"] },
        { title: "Costs", bullets: ["Revenue grew 12%", "Hiring paused"] },
        { title: "Next", bullets: ["Plan Q1"] },
      ],
    });
  }

  it("replaces words on slide 3 alone, in that one run, keeping the slide count, and reads back", async () => {
    const file = await deck();
    const before = unzipSync(file.bytes);
    const edited = await port.edit?.(
      { format: "pptx", bytes: file.bytes },
      [
        documentEditSchema.parse({
          type: "replace",
          find: "grew 12%",
          with: "grew 15%",
          slide: 3,
        }),
      ],
      ctl
    );
    expect(edited?.results).toEqual([{ done: true, count: 1 }]);
    const after = unzipSync(edited?.bytes ?? new Uint8Array());
    // Every part but slide 3 is byte for byte as it was.
    for (const [name, bytes] of Object.entries(before)) {
      if (name === "ppt/slides/slide3.xml") continue;
      expect({ name, bytes: after[name] }).toEqual({ name, bytes });
    }
    const was = strFromU8(before["ppt/slides/slide3.xml"] ?? new Uint8Array());
    const now = strFromU8(after["ppt/slides/slide3.xml"] ?? new Uint8Array());
    expect(now).toBe(was.replace("Revenue grew 12%", "Revenue grew 15%"));
    const back = await port.readBack(
      { format: "pptx", bytes: edited?.bytes ?? new Uint8Array() },
      ctl
    );
    const original = await port.readBack(
      { format: "pptx", bytes: file.bytes },
      ctl
    );
    expect(back.slides).toBe(original.slides);
    expect(back.text).toContain("Revenue grew 15%");
    expect(back.text).toContain("Revenue grew 12%");
  });

  it("adds paragraphs to a slide's body, and says what it could not do", async () => {
    const file = await deck();
    const edited = await port.edit?.(
      { format: "pptx", bytes: file.bytes },
      [
        documentEditSchema.parse({
          type: "append",
          slide: 4,
          paragraphs: [{ text: "Owner: finance & ops <team>" }],
        }),
        documentEditSchema.parse({
          type: "replace",
          find: "x",
          with: "y",
          slide: 9,
        }),
        documentEditSchema.parse({
          type: "replace",
          find: "Nowhere",
          with: "y",
        }),
        documentEditSchema.parse({ type: "set", cell: "A1", value: 1 }),
      ],
      ctl
    );
    expect(edited?.results).toEqual([
      { done: true, count: 1 },
      { done: false, why: "no_such_slide" },
      { done: false, why: "not_found" },
      { done: false, why: "wrong_kind" },
    ]);
    const back = await port.readBack(
      { format: "pptx", bytes: edited?.bytes ?? new Uint8Array() },
      ctl
    );
    const was = await port.readBack({ format: "pptx", bytes: file.bytes }, ctl);
    expect(back.slides).toBe(was.slides);
    // The fourth slide as the deck shows it (its cover is the first): "Costs", under its bullets.
    expect(back.text).toMatch(
      /Costs\nRevenue grew 12%\nHiring paused\nOwner: finance & ops <team>\n4\n/u
    );
    expect(back.text.match(/Owner:/gu)).toHaveLength(1);
  });
});

describe("contact cards (MOF4)", () => {
  it("reads back field for field, escapes and long lines included", async () => {
    const contacts = [
      {
        name: "Asha Rao",
        phones: ["+61 400 000 001", "+91 98000 00002"],
        emails: ["asha@example.invalid"],
        org: "Rao, Sons; and Co",
        role: "Head of ops",
        address: "12 Long Street, Suite 4\nSydney NSW 2000",
        url: "https://example.invalid/asha",
        note: `Met at the expo. ${"Prefers mail before calls. ".repeat(6)}`.trim(),
      },
      { name: "Ravi", phones: ["+61 400 000 003"] },
    ];
    const file = await made({ format: "vcf", title: "Contacts", contacts });
    expect(file.mediaType).toBe("text/vcard");
    expect(file.name).toBe("contacts.vcf");
    const raw = new TextDecoder().decode(file.bytes);
    // No line past 75 octets, as the format requires.
    for (const line of raw.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    const back = await port.readBack({ format: "vcf", bytes: file.bytes }, ctl);
    expect(back.contacts).toBe(2);
    const fields = back.text.split("\n");
    const [asha] = contacts;
    expect(fields).toEqual(
      expect.arrayContaining([
        "FN:Asha Rao",
        "N:Rao Asha",
        "TEL:+61 400 000 001",
        "TEL:+91 98000 00002",
        "EMAIL:asha@example.invalid",
        "ORG:Rao, Sons; and Co",
        "TITLE:Head of ops",
        "URL:https://example.invalid/asha",
        `NOTE:${asha?.note ?? ""}`,
        "FN:Ravi",
        "TEL:+61 400 000 003",
      ])
    );
    expect(back.text).toContain("ADR:12 Long Street, Suite 4\nSydney NSW 2000");
  });

  it("takes contacts as a table, a column a field by its header, as make_document passes them", () => {
    expect(
      contactsFromTable(
        [
          "Full name",
          "Mobile",
          "Work phone",
          "Email",
          "Company",
          "Job title",
          "Favourite colour",
        ],
        [
          [
            "Asha Rao",
            "+61 400 000 001",
            290_000_000,
            "asha@example.invalid",
            "Rao Co",
            "Ops",
            "teal",
          ],
          [null, "+61 400 000 009", null, null, null, null, null],
        ]
      )
    ).toEqual([
      {
        name: "Asha Rao",
        phones: ["+61 400 000 001", "290000000"],
        emails: ["asha@example.invalid"],
        org: "Rao Co",
        role: "Ops",
      },
    ]);
  });

  it("refuses a link that is not a web address, which a phone would open, and a card past its limits", () => {
    for (const card of [
      { name: "X", url: "javascript:alert(1)" },
      { name: "X", phones: Array.from({ length: 7 }, () => "+61 400 000 000") },
      { name: "X", note: "x".repeat(401) },
    ]) {
      const parsed = documentSpecSchema.safeParse({
        format: "vcf",
        title: "Contacts",
        contacts: [card],
      });
      expect(parsed.success).toBe(false);
    }
  });
});
