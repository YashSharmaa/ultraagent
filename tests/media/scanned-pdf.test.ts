/**
 * A scanned statement as a PDF (F98): its pages are pictures, so the real media adapter takes each
 * page's own scanned picture out of the file (PDF.js through unpdf, then sharp; nothing drawn,
 * nothing run), and on the way in each page is read as a photographed page is, in page order, so
 * the statement goes with every row of both pages for code to read, beside the file itself. A
 * page of text has no picture; with no reader the scan goes exactly as before. The page reader is
 * a stand-in that answers page by page; the statement is made up.
 */
import PdfWriter from "pdfkit";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createLocalMediaPort } from "@adapters/media/local-media/port";
import { prepareInboundMedia } from "@core/media/inbound";
import type { MediaPorts } from "@core/media/inbound";
import { scannedPdfNote } from "@core/media/notes";
import type { Ctl } from "@core/ports/common";
import type { OcrMode, OcrPort } from "@core/ports/ocr";

const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const media = createLocalMediaPort({
  env: {},
  fetch: () => Promise.reject(new Error("No network here.")),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

/** A page as a scanner saves it: one grey JPEG the size of the page. */
function scanOf(shade: number) {
  return sharp({
    create: {
      width: 1240,
      height: 1754,
      channels: 3,
      background: { r: shade, g: shade, b: shade },
    },
  })
    .jpeg({ quality: 70 })
    .toBuffer();
}

/** Two scanned pages and, between them, a page of typed text with no picture. */
async function scannedStatement() {
  const [first, second] = await Promise.all([scanOf(235), scanOf(225)]);
  const document = new PdfWriter({
    size: "A4",
    margin: 0,
    autoFirstPage: false,
  });
  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  const ended = new Promise((resolve) => document.on("end", resolve));
  document.addPage();
  document.image(first, 0, 0, { width: 595 });
  document.addPage();
  document.text("Notes page", 72, 72);
  document.addPage();
  document.image(second, 0, 0, { width: 595 });
  document.end();
  await ended;
  return new Uint8Array(Buffer.concat(chunks));
}

/** Each page read as a page, then as a table, as the page reader answers a statement. */
const rows = [
  ["01/10/2026", "UPI/Ravi", "500.00", "", "9,500.00"],
  ["03/10/2026", "Salary", "", "40,000.00", "49,500.00"],
  ["05/10/2026", "Grocer", "1,250.00", "", "48,250.00"],
  ["06/10/2026", "Pharmacy", "750.00", "", "47,500.00"],
  ["07/10/2026", "ATM", "2,000.00", "", "45,500.00"],
  ["09/10/2026", "Electricity", "1,800.00", "", "43,700.00"],
  ["11/10/2026", "Refund", "", "300.00", "44,000.00"],
  ["12/10/2026", "Rent", "15,000.00", "", "29,000.00"],
];
const asText = (part: readonly (readonly string[])[], page: number) =>
  [
    `State Bank of Bharat, Account statement, Savings 00012345, page ${String(page)} of 2`,
    ...part.map(
      (row) =>
        `${row[0] ?? ""} ${row[1] ?? ""} ${[row[2], row[3]].find((cell) => cell !== undefined && cell !== "") ?? ""} ${row[4] ?? ""}`
    ),
  ].join("\n");
const asTable = (part: readonly (readonly string[])[]) =>
  [
    "| Date | Narration | Debit | Credit | Balance |",
    "| --- | --- | --- | --- | --- |",
    ...part.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
const pages = [rows.slice(0, 4), rows.slice(4)];

/** Reads the pages in the order it is given them, each as a page and then as a table. */
function reader(): OcrPort & { readonly asked: OcrMode[] } {
  const asked: OcrMode[] = [];
  const next = { text: 0, table: 0 };
  return {
    model: "stand-in",
    asked,
    read(_image, mode) {
      asked.push(mode);
      const at = next[mode];
      next[mode] += 1;
      const part = pages[at] ?? [];
      const text = mode === "text" ? asText(part, at + 1) : asTable(part);
      return Promise.resolve({ text, ms: 5, model: "stand-in" });
    },
  };
}

function ports(pageReader?: OcrPort): MediaPorts {
  return {
    media,
    voice: { transcribe: () => Promise.reject(new Error("not in this test")) },
    pageReader,
  };
}

const reading = { minChars: 80, minFigures: 3, scannedPdfPages: 6 };

describe("a scanned PDF's pages (F98)", () => {
  it("come out of the file as each page's own scanned picture, and a text page has none", async () => {
    const drawn = await media.pdfPages?.(
      {
        bytes: await scannedStatement(),
        maxPages: 6,
        maxPixels: 36_000_000,
        maxSide: 2560,
        maxMs: 30_000,
      },
      ctl
    );
    expect(drawn?.pages).toBe(3);
    expect(drawn?.pictures.map(({ page }) => page)).toEqual([1, 3]);
    for (const picture of drawn?.pictures ?? []) {
      expect(picture.mediaType).toBe("image/jpeg");
      expect([picture.width, picture.height]).toEqual([1240, 1754]);
      expect(Array.from(picture.bytes.subarray(0, 3))).toEqual([
        0xff, 0xd8, 0xff,
      ]);
    }
  });

  it("goes with every row of both pages, read in page order, beside the file", async () => {
    const ocr = reader();
    const prepared = await prepareInboundMedia(
      [
        {
          kind: "document",
          name: "statement.pdf",
          bytes: await scannedStatement(),
        },
      ],
      ports(ocr),
      ctl,
      { pictureReading: reading, dayFirst: true }
    );
    expect(prepared.files).toHaveLength(1);
    expect(prepared.files[0]?.mediaType).toBe("application/pdf");
    const [context] = prepared.context;
    expect(context).toContain(
      'They attached a scanned PDF, its pages read into words called "statement.pdf".'
    );
    expect(context).toContain(
      "The file itself is with this message too, as its pages."
    );
    expect(context).toContain("Read in code over all of it, every row: 8");
    for (const row of rows.map((each) => each[1] ?? "")) {
      expect(context).toContain(row);
    }
    // Page order inside the frame: page 1's rows before page 2's.
    const frame = context?.slice(context.indexOf("<file-contents>")) ?? "";
    expect(frame.indexOf("UPI/Ravi")).toBeGreaterThan(0);
    expect(frame.indexOf("UPI/Ravi")).toBeLessThan(frame.indexOf("Rent"));
    expect(ocr.asked).toEqual(["text", "table", "text", "table"]);
    expect(prepared.untrusted).toBe(true);
  });

  // CWS6 sent the pages before a failed one beside the file itself, so the failed page went to
  // the reply model with no card check; since KG1 nothing of the scan goes.
  it("holds the whole scan back at a page the reader fails on (KG1)", async () => {
    const whole = reader();
    // The second scanned page fails, as a reader past its budget does.
    const failing: OcrPort = {
      model: "stand-in",
      read(image, mode, call) {
        return whole.asked.filter((each) => each === "text").length >= 1 &&
          mode === "text"
          ? Promise.reject(new Error("past its budget"))
          : whole.read(image, mode, call);
      },
    };
    const prepared = await prepareInboundMedia(
      [
        {
          kind: "document",
          name: "statement.pdf",
          bytes: await scannedStatement(),
        },
      ],
      ports(failing),
      ctl,
      { pictureReading: reading, dayFirst: true }
    );
    const [context] = prepared.context;
    expect(prepared.files).toEqual([]);
    expect(prepared.problems).toEqual(["pdf_unchecked"]);
    expect(context).not.toContain("UPI/Ravi");
    expect(context).toContain("nothing of it was opened or kept");
    // Every page read: the file goes, with no line saying only some pages were read.
    const all = await prepareInboundMedia(
      [
        {
          kind: "document",
          name: "statement.pdf",
          bytes: await scannedStatement(),
        },
      ],
      ports(reader()),
      ctl,
      { pictureReading: reading, dayFirst: true }
    );
    expect(all.context[0]).not.toContain("were read into the words above");
  });

  it("goes exactly as before with no reader: the file and the scan's note", async () => {
    const prepared = await prepareInboundMedia(
      [
        {
          kind: "document",
          name: "statement.pdf",
          bytes: await scannedStatement(),
        },
      ],
      ports(),
      ctl,
      { pictureReading: reading, dayFirst: true }
    );
    expect(prepared.files).toHaveLength(1);
    expect(prepared.context).toEqual([scannedPdfNote("statement.pdf")]);
  });
});
