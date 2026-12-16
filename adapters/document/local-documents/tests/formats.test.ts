/**
 * Every format, made and read back by a parser that did not write it, on made-up content. A file
 * that does not parse does not open, and what a file holds is what the reading says.
 */
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { contrast, documentSpecSchema, lookOf } from "@core/ports/document";
import type { DocumentSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "../port";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };
const createdAt = Date.parse("2026-11-06T10:00:00Z");

async function made(input: DocumentSpecInput) {
  const spec = documentSpecSchema.parse(input);
  const file = await port.render(
    {
      spec,
      author: "Testbot",
      createdAt,
      label: "made by Testbot, an AI agent",
    },
    ctl
  );
  const back = await port.readBack(
    { format: file.format, bytes: file.bytes },
    ctl
  );
  return { file, back };
}

describe("local documents", () => {
  it("makes a PDF whose words read back, and says what its fonts could not draw", async () => {
    const { file, back } = await made({
      format: "pdf",
      title: "Invoice 4410 check",
      madeFor: "Rina",
      blocks: [
        { type: "heading", text: "What is wrong", level: 1 },
        {
          type: "bullets",
          items: ["Line two is billed twice", "Tax is 20%, not 18%"],
        },
        {
          type: "table",
          columns: ["Line", "Billed"],
          rows: [["Design", 1200]],
        },
        { type: "paragraph", text: "Total ₹9,000 नमस्ते" },
      ],
    });
    expect(file.mediaType).toBe("application/pdf");
    expect(file.name).toBe("invoice-4410-check.pdf");
    expect(back.pages).toBe(1);
    expect(back.text).toContain("Line two is billed twice");
    expect(back.text).toContain("Made for Rina");
    expect(back.text).toContain("Rs 9,000");
    expect(file.lostCharacters).toBe(6);
  });

  it("makes a Word file with its headings, bullets and table in order", async () => {
    const { back } = await made({
      format: "docx",
      title: "Lease notes",
      blocks: [
        { type: "heading", text: "Terms", level: 2 },
        { type: "bullets", items: ["Notice is 60 days"] },
        {
          type: "table",
          columns: ["Clause", "Says"],
          rows: [["4", "Rent due on the 1st"]],
        },
      ],
    });
    expect(back.text.split("\n")).toEqual(
      expect.arrayContaining([
        "Lease notes",
        "Terms",
        "Notice is 60 days",
        "Rent due on the 1st",
      ])
    );
  });

  it("puts a Word file's label in its page footer, or, for one bound for their Drive, as its last paragraph and nowhere else (SXS2-P1-8)", async () => {
    const spec = documentSpecSchema.parse({
      format: "docx",
      title: "Lease notes",
      blocks: [{ type: "paragraph", text: "Notice is 60 days." }],
    });
    const label = "made by Testbot, an AI agent";
    const partsOf = async (labelAtEnd?: true) => {
      const file = await port.render(
        { spec, author: "Testbot", createdAt, label, labelAtEnd },
        ctl
      );
      const parts = unzipSync(file.bytes);
      const named = (pattern: RegExp) =>
        Object.keys(parts)
          .filter((name) => pattern.test(name))
          .map((name) => strFromU8(parts[name] ?? new Uint8Array()));
      return {
        body: named(/^word\/document\.xml$/u).join(""),
        footers: named(/^word\/footer\d*\.xml$/u).join(""),
      };
    };
    const asBefore = await partsOf();
    expect(asBefore.footers).toContain(label);
    expect(asBefore.body).not.toContain(label);
    // A Google Doc shows no page footer, so the label is the last paragraph, once.
    const forDrive = await partsOf(true);
    expect(forDrive.footers).not.toContain(label);
    expect(forDrive.body.split(label)).toHaveLength(2);
    const paragraphs = [
      ...forDrive.body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/gu),
    ].map(([paragraph]) => paragraph);
    expect(paragraphs.length).toBeGreaterThan(1);
    expect(paragraphs.at(-1)).toContain(label);
    expect(forDrive.body.indexOf("Notice is 60 days.")).toBeLessThan(
      forDrive.body.indexOf(label)
    );
  });

  it("makes a spreadsheet with real tabs, marked rows, a chart, and no formula that runs", async () => {
    const { file, back } = await made({
      format: "xlsx",
      title: "Spend",
      sheets: [
        {
          name: "Rows",
          columns: [{ header: "Payee" }, { header: "Amount", kind: "money" }],
          rows: [
            ['=HYPERLINK("http://x.invalid")', -12.5],
            ["Cafe", -4],
          ],
          flagged: [{ row: 0, reason: "looks odd" }],
        },
        {
          name: "Summary",
          columns: [{ header: "Month" }, { header: "Out", kind: "money" }],
          rows: [["2026-08", 16.5]],
          chart: {
            kind: "bar",
            title: "Out by month",
            categoryColumn: 0,
            valueColumns: [1],
          },
        },
      ],
    });
    expect(
      back.sheets?.map((sheet) => [sheet.name, sheet.rows.length, sheet.charts])
    ).toEqual([
      ["Rows", 3, 0],
      ["Summary", 2, 1],
    ]);
    // The marked row says why, in a column of its own.
    expect(back.sheets?.[0]?.rows[0]).toEqual([
      "Payee",
      "Amount",
      "Flagged because",
    ]);
    expect(back.sheets?.[0]?.rows[1]?.[2]).toBe("looks odd");
    const parts = unzipSync(file.bytes);
    const sheet = strFromU8(
      parts["xl/worksheets/sheet1.xml"] ?? new Uint8Array()
    );
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain('t="inlineStr"');
    expect(Object.keys(parts)[0]).toBe("[Content_Types].xml");
  });

  it("styles a workbook as a person would: a dark header, fitted widths, wrapped words, shaded findings, no empty column, and a chart of only the rows asked", async () => {
    const why =
      "A near-copy of a payee you really pay is the classic payment-diversion pattern, so verify it through a contact you already trust.";
    const { file, back } = await made({
      format: "xlsx",
      title: "Review",
      sheets: [
        {
          name: "Findings",
          columns: [
            { header: "Type" },
            { header: "Nothing here" },
            { header: "Why it matters" },
            { header: "At stake", kind: "money" },
          ],
          rows: [
            ["Lookalike payee", null, why, 9800],
            ["Checked OK", "", "The balance reconciles.", null],
          ],
          tones: [
            { row: 0, tone: "suspicious" },
            { row: 1, tone: "ok" },
          ],
        },
        {
          name: "Summary",
          columns: [
            { header: "In USD" },
            { header: "Aug 2026", kind: "money" },
          ],
          rows: [
            ["Income", 5000],
            ["Rent", 1800],
            ["Fuel", 210.5],
            ["Total expenses", 2010.5],
          ],
          tones: [{ row: 3, tone: "total" }],
          chart: {
            kind: "bar",
            title: "Spending",
            categoryColumn: 0,
            valueColumns: [1],
            firstRow: 1,
            lastRow: 2,
          },
        },
      ],
    });
    const parts = unzipSync(file.bytes);
    const text = (name: string) => strFromU8(parts[name] ?? new Uint8Array());
    const styles = text("xl/styles.xml");
    // The header is the theme's dark ground with its light ink, at body contrast (THM10).
    const { colors } = lookOf({ format: "xlsx", title: "Review" }).theme;
    expect(contrast(colors.dk2, colors.lt1)).toBeGreaterThanOrEqual(4.5);
    expect(styles).toContain(`rgb="FF${colors.dk2}"`);
    expect(styles).toContain(
      `<font><b/><sz val="11"/><color rgb="FF${colors.lt1}"/>`
    );
    const findings = text("xl/worksheets/sheet1.xml");
    // The empty column is gone, so the sheet reads Type, Why it matters, At stake.
    expect(back.sheets?.[0]?.rows[0]).toEqual([
      "Type",
      "Why it matters",
      "At stake",
    ]);
    expect(findings).toContain('state="frozen"');
    // Widths fit: the long reason wraps at 60 and its row is tall enough for it.
    expect(findings).toMatch(
      /<col min="2" max="2" width="62" customWidth="1"\/>/u
    );
    expect(findings).toMatch(/<row r="2" ht="\d+" customHeight="1">/u);
    // Each tone has a fill of its own: the finding red, the check green.
    const styleOf = (ref: string) =>
      Number(new RegExp(`<c r="${ref}" s="(\\d+)"`, "u").exec(findings)?.[1]);
    const xfs = [...styles.matchAll(/<xf [^>]*?fillId="(\d+)"/gu)].map(
      (match) => Number(match[1])
    );
    const fills = [...styles.matchAll(/<fill>(.*?)<\/fill>/gu)].map(
      (match) => match[1] ?? ""
    );
    // cellStyleXfs holds one xf before cellXfs begins.
    const fillOf = (ref: string) => fills[xfs[styleOf(ref) + 1] ?? 0] ?? "";
    expect(fillOf("A2")).toContain("FFF8D7DA");
    expect(fillOf("A3")).toContain("FFE2EFDA");
    // The chart draws Rent and Fuel, and leaves out income and the total.
    const chart = text("xl/charts/chart1.xml");
    expect(chart).toContain("'Summary'!$A$3:$A$4");
    expect(chart).toContain("'Summary'!$B$3:$B$4");
    expect(chart).toContain(`<a:srgbClr val="${colors.accent1}"/>`);
    expect(back.sheets?.map((sheet) => sheet.charts)).toEqual([0, 1]);
    // A sheet with totals has no filter, which would sort the totals in among the rows.
    expect(text("xl/worksheets/sheet2.xml")).not.toContain("autoFilter");
  });

  it("makes slides with a chart and notes", async () => {
    const { back } = await made({
      format: "pptx",
      title: "Bank fees",
      slides: [
        {
          title: "Monthly fee",
          bullets: ["A charges 5", "B charges none"],
          notes: "Say B first",
          chart: {
            kind: "bar",
            title: "Fee",
            categories: ["A", "B"],
            series: [{ name: "Fee", values: [5, 0] }],
          },
        },
      ],
    });
    expect(back.slides).toBe(2);
    expect(back.text).toContain("B charges none");
  });

  it("makes a calendar invite at the exact moment, in UTC, inviting nobody", async () => {
    const { file, back } = await made({
      format: "ics",
      title: "Dentist",
      events: [
        {
          title: "Dentist; check, cleaning",
          start: "2026-11-10T15:00:00+05:30",
          location: "MG Road",
        },
        { title: "Holiday", start: "2026-12-25" },
      ],
    });
    const text = new TextDecoder().decode(file.bytes);
    expect(back.events).toBe(2);
    expect(text).toContain("DTSTART:20261110T093000Z");
    expect(text).toContain("DTEND:20261110T103000Z");
    expect(text).toContain(String.raw`SUMMARY:Dentist\; check\, cleaning`);
    expect(text).toContain("DTSTART;VALUE=DATE:20261225");
    expect(text).not.toMatch(/ORGANIZER|ATTENDEE/u);
    expect(
      text
        .split("\r\n")
        .every((line) => new TextEncoder().encode(line).length <= 75)
    ).toBe(true);
  });

  it("makes a CSV a spreadsheet opens as words, never as a formula", async () => {
    const { back } = await made({
      format: "csv",
      title: "Rows",
      columns: ["payee", "note"],
      rows: [
        ["=1+1", "a, b"],
        ["@SUM(A1)", null],
      ],
    });
    expect(back.text).toBe("payee,note\r\n'=1+1,\"a, b\"\r\n'@SUM(A1),\r\n");
  });

  it("refuses a file that does not open", async () => {
    await expect(
      port.readBack(
        { format: "xlsx", bytes: new TextEncoder().encode("not a zip") },
        ctl
      )
    ).rejects.toMatchObject({ code: "document.unreadable" });
    await expect(
      port.readBack(
        { format: "pdf", bytes: new TextEncoder().encode("%PDF-nothing") },
        ctl
      )
    ).rejects.toMatchObject({ code: "document.unreadable" });
  });
});
