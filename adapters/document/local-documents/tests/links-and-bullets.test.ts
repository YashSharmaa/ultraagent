/**
 * A finding's link and a lead line's own bullet, as the 2026-11-26 acceptance run's research PDF
 * printed them (scenario 06): "[Granola pricing](https://www.granola.ai/pricing): Basic $0 ..."
 * typed out, and "• • Fireflies Pro · Enterprise required for auto-delete". Each file now shows the
 * label with its address behind it and one marker per item, read back by a parser that did not
 * write it. The run's own words; made-up file otherwise.
 */
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { documentSpecSchema } from "@core/ports/document";
import type { DocumentSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "../port";

const port = createLocalDocumentsPort();
const ctl = { market: "in", signal: new AbortController().signal };

const linked =
  "[Granola pricing](https://www.granola.ai/pricing): Basic $0, Business $14 per seat a month.";
const led = "• Fireflies Pro · Enterprise required for auto-delete";

async function made(format: "pdf" | "docx") {
  const input: DocumentSpecInput = {
    format,
    title: "Granola, Otter and Fireflies comparison",
    blocks: [
      { type: "bullets", items: [led] },
      { type: "heading", text: "What I found", level: 2 },
      { type: "bullets", items: [linked] },
      { type: "paragraph", text: linked },
    ],
  };
  const file = await port.render(
    {
      spec: documentSpecSchema.parse(input),
      author: "Testbot",
      createdAt: Date.parse("2026-11-26T08:00:00Z"),
    },
    ctl
  );
  const back = await port.readBack(
    { format: file.format, bytes: file.bytes },
    ctl
  );
  return { file, back };
}

describe("links and bullets in a made file (acceptance scenario 06)", () => {
  it("draws a PDF's link as its label, with the address behind it, and each bullet once", async () => {
    const { file, back } = await made("pdf");
    expect(back.text).toContain("Granola pricing: Basic $0");
    expect(back.text).not.toContain("](https://");
    expect(back.text).not.toMatch(/•\s*•/u);
    expect(back.text).toContain("Fireflies Pro");
    // The address is the label's link annotation, once for each place it is drawn.
    const raw = Buffer.from(file.bytes).toString("latin1");
    expect(
      raw.match(/\/URI \(https:\/\/www\.granola\.ai\/pricing\)/gu)
    ).toHaveLength(2);
  });

  it("writes a Word file's link as a hyperlink on its label, and each bullet once", async () => {
    const { file, back } = await made("docx");
    expect(back.text).toContain("Granola pricing: Basic $0");
    expect(back.text).not.toContain("](https://");
    expect(back.text.split("\n")).toContain(
      "Fireflies Pro · Enterprise required for auto-delete"
    );
    const parts = unzipSync(file.bytes);
    const document = strFromU8(parts["word/document.xml"] ?? new Uint8Array());
    expect(document).toContain("<w:hyperlink");
    const links = strFromU8(
      parts["word/_rels/document.xml.rels"] ?? new Uint8Array()
    );
    expect(links).toContain('Target="https://www.granola.ai/pricing"');
  });
});
