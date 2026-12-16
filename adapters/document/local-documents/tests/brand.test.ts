/**
 * The product's mark on every file with a place for one (decision VS3): a workbook's sheets at
 * their foot, where they print and show on the page, and a PDF's and Word's footer. A deck carries
 * it in its file's properties, and on its slides only where a market's law asks for a label of its
 * own (SXSY1-3, `deck-as-asked.test.ts`). The words come from the caller (`madeByLine`), so the
 * name is config's and never this adapter's.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { documentSpecSchema } from "@core/ports/document";
import type { DocumentSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "../port";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };
const label = "Made by Zephyr & Co, an AI agent";

async function made(input: DocumentSpecInput) {
  return port.render(
    {
      spec: documentSpecSchema.parse(input),
      author: "Zephyr",
      createdAt: Date.parse("2026-11-08T10:00:00Z"),
      label,
    },
    ctl
  );
}

describe("our mark on a file", () => {
  it("is at the foot of every sheet of a workbook, without moving a cell", async () => {
    const file = await made({
      format: "xlsx",
      title: "Spend",
      sheets: [
        {
          name: "Rows",
          columns: [{ header: "Payee" }, { header: "Amount", kind: "money" }],
          rows: [["Cafe", -4]],
        },
        {
          name: "Summary",
          columns: [{ header: "Month" }, { header: "Out", kind: "money" }],
          rows: [["2026-08", 4]],
        },
      ],
    });
    const parts = unzipSync(file.bytes);
    for (const sheet of [
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]) {
      const xml = strFromU8(parts[sheet] ?? new Uint8Array());
      // `&` starts a footer code, so the name's own is doubled, then escaped as XML.
      expect(xml).toContain(
        "<headerFooter><oddFooter>&amp;L&amp;8Made by Zephyr &amp;&amp; Co, an AI agent</oddFooter></headerFooter>"
      );
      expect(xml.indexOf("<headerFooter>")).toBeGreaterThan(
        xml.indexOf("<pageMargins")
      );
    }
    const back = await port.readBack(
      { format: "xlsx", bytes: file.bytes },
      ctl
    );
    expect(back.sheets?.[0]?.rows).toEqual([
      ["Payee", "Amount"],
      ["Cafe", "-4"],
    ]);
  });

  it("is the footer of a PDF", async () => {
    const file = await made({
      format: "pdf",
      title: "Note",
      blocks: [{ type: "paragraph", text: "Hello" }],
    });
    const back = await port.readBack({ format: "pdf", bytes: file.bytes }, ctl);
    expect(back.text).toContain("Made by Zephyr & Co, an AI agent");
  });
});
