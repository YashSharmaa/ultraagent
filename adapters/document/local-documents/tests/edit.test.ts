import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { documentEditSchema, documentSpecSchema } from "@core/ports/document";
import type { DocumentSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "../port";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };
const edits = (raw: readonly unknown[]) =>
  raw.map((one) => documentEditSchema.parse(one));

async function made(spec: DocumentSpecInput) {
  return port.render(
    {
      spec: documentSpecSchema.parse(spec),
      author: "Test",
      createdAt: Date.parse("2026-11-10T00:00:00Z"),
    },
    ctl
  );
}

describe("a Word file someone sent", () => {
  it("has exact words replaced, even split across runs, and paragraphs added at its end", async () => {
    const file = await made({
      format: "docx",
      title: "Services agreement",
      blocks: [
        {
          type: "paragraph",
          text: "This agreement starts on 1 December 2026 and runs for a year.",
        },
        { type: "paragraph", text: "Fees are due within 30 days." },
      ],
    });
    // Split the date across two runs, as Word does when a word was typed twice.
    const parts = unzipSync(file.bytes);
    const document = strFromU8(parts["word/document.xml"] ?? new Uint8Array());
    parts["word/document.xml"] = strToU8(
      document.replace(
        "1 December 2026",
        '1 Dec</w:t></w:r><w:r><w:t xml:space="preserve">ember 2026'
      )
    );
    const split = zipSync(parts);
    const edited = await port.edit?.(
      { format: "docx", bytes: split },
      edits([
        { type: "replace", find: "1 December 2026", with: "15 January 2027" },
        { type: "replace", find: "60 days", with: "45 days" },
        {
          type: "append",
          paragraphs: [
            { text: "Signed for both parties.", style: "paragraph" },
          ],
        },
      ]),
      ctl
    );
    expect(edited?.results).toEqual([
      { done: true, count: 1 },
      { done: false, why: "not_found" },
      { done: true, count: 1 },
    ]);
    const back = await port.readBack(
      { format: "docx", bytes: edited?.bytes ?? new Uint8Array() },
      ctl
    );
    expect(back.text).toContain(
      "This agreement starts on 15 January 2027 and runs for a year."
    );
    expect(back.text).not.toContain("December");
    expect(back.text.trim().endsWith("Signed for both parties.")).toBe(true);
  });
});

describe("an Excel file someone sent", () => {
  it("has a cell set, a formula replaced by a value, and a row added, and reads back so", async () => {
    const file = await made({
      format: "xlsx",
      title: "Budget",
      sheets: [
        {
          name: "Q4",
          columns: [{ header: "Item" }, { header: "Cost", kind: "number" }],
          rows: [
            ["Rent", 3200],
            ["Software", 450],
          ],
        },
      ],
    });
    const edited = await port.edit?.(
      { format: "xlsx", bytes: file.bytes },
      edits([
        { type: "set", sheet: "Q4", cell: "B3", value: 500 },
        { type: "appendRow", sheet: "q4", values: ["Travel", 1200] },
        { type: "set", sheet: "Nope", cell: "A1", value: "x" },
        { type: "replace", find: "Rent", with: "Lease" },
      ]),
      ctl
    );
    expect(edited?.results).toEqual([
      { done: true, count: 1 },
      { done: true, count: 2 },
      { done: false, why: "no_such_sheet" },
      { done: false, why: "wrong_kind" },
    ]);
    const back = await port.readBack(
      { format: "xlsx", bytes: edited?.bytes ?? new Uint8Array() },
      ctl
    );
    const rows = back.sheets?.[0]?.rows ?? [];
    expect(rows.slice(1)).toEqual([
      ["Rent", "3200"],
      ["Software", "500"],
      ["Travel", "1200"],
    ]);
  });
});
