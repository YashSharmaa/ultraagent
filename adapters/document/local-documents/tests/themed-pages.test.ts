/**
 * Field round 1, B2: Word and PDF files on a vetted theme (decisions THM5 and THM10). Word's
 * tables are in DXA, never PERCENTAGE, and every heading level keeps with what follows it.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { documentSpecSchema, theme } from "@core/ports/document";
import type { documentBlockSchema } from "@core/ports/document";
import type { DocumentSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "../port";
import { contentWidthDxa } from "../docx";
import { facesOf } from "../faces";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };

const blocks: z.input<typeof documentBlockSchema>[] = [
  { type: "heading", text: "Call with the buyer", level: 1 },
  { type: "paragraph", text: "They want the pilot in March." },
  { type: "heading", text: "Numbers", level: 2 },
  {
    type: "table",
    columns: ["Item", "Price", "A much longer column heading"],
    rows: [
      ["Seats", 40, "Per month, billed yearly"],
      ["Support", "Included", "Business hours"],
    ],
  },
  { type: "heading", text: "Next steps", level: 3 },
  { type: "bullets", items: ["Send the order form", "Book the kick-off"] },
  { type: "note", text: "Prices from their email of 12 November." },
];

async function made(input: DocumentSpecInput) {
  const spec = documentSpecSchema.parse(input);
  const file = await port.render(
    { spec, author: "Zephyr", createdAt: Date.parse("2026-11-15T10:00:00Z") },
    ctl
  );
  const back = await port.readBack(
    { format: file.format, bytes: file.bytes },
    ctl
  );
  return { file, back };
}

describe("a themed Word file", () => {
  it("has 0 PERCENTAGE widths, tables summing to the page in DXA, and keepNext on every heading level", async () => {
    const { file, back } = await made({
      format: "docx",
      title: "Buyer call notes",
      theme: "ocean-depths",
      blocks: [...blocks, ...blocks],
    });
    const parts = unzipSync(file.bytes);
    const document = strFromU8(parts["word/document.xml"] ?? new Uint8Array());
    const styles = strFromU8(parts["word/styles.xml"] ?? new Uint8Array());
    expect([...document.matchAll(/w:type="pct"/gu)]).toHaveLength(0);
    const tables = [
      ...document.matchAll(/<w:tblW w:type="dxa" w:w="(\d+)"\/>/gu),
    ];
    expect(tables).toHaveLength(2);
    for (const match of tables) expect(Number(match[1])).toBe(contentWidthDxa);
    const grid = [...document.matchAll(/<w:gridCol w:w="(\d+)"\/>/gu)]
      .slice(0, 3)
      .reduce((sum, match) => sum + Number(match[1]), 0);
    expect(grid).toBe(contentWidthDxa);
    for (const id of ["Title", "Heading1", "Heading2", "Heading3"]) {
      const style = new RegExp(
        `<w:style [^>]*w:styleId="${id}"[^>]*>([\\s\\S]*?)</w:style>`,
        "u"
      ).exec(styles)?.[1];
      expect(style ?? `no ${id} style`).toContain("<w:keepNext/>");
    }
    const colors = theme("ocean-depths").colors;
    expect(styles).toContain(`w:color w:val="${colors.accent1}"`);
    expect(document).toContain(`w:fill="${colors.lt2}"`);
    expect(back.text).toContain("Book the kick-off");
  });
});

describe("a themed PDF", () => {
  it("embeds the bundled OFL faces and reads back every word", async () => {
    expect(facesOf("sans")).toBeDefined();
    expect(facesOf("serif")).toBeDefined();
    const files = await Promise.all(
      (["ink-and-paper", "tech-innovation"] as const).map(async (id) => ({
        id,
        made: await made({
          format: "pdf",
          title: "Buyer call notes",
          theme: id,
          blocks,
        }),
      }))
    );
    for (const {
      id,
      made: { file, back },
    } of files) {
      const raw = new TextDecoder("latin1").decode(file.bytes);
      expect(raw).toMatch(id === "ink-and-paper" ? /PTSerif/u : /Lato/u);
      expect(raw).not.toContain("/BaseFont /Helvetica");
      expect(back.text).toContain("Send the order form");
      expect(back.text).toContain("Seats");
      expect(file.lostCharacters).toBe(0);
    }
  });
});
