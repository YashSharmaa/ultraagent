/**
 * The stress set's scorer and its readers (`scripts/lib/workspace`), held to small inputs made here,
 * so `pnpm check` keeps them honest without the fixtures. The fixtures themselves, and every job's
 * reference hand-back scoring full marks, are checked by `pnpm test:e2e-workspace --self-check`.
 */
import { createHash } from "node:crypto";
import { Document, Packer, Paragraph } from "docx";
import { strToU8, zipSync } from "fflate";
import PdfWriter from "pdfkit";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { workspaceJobIds, workspaceJobs } from "../workspace/jobs.ts";
import {
  exifHasGps,
  onsets,
  readDocx,
  readImage,
  readPdf,
  readWorkbook,
  rowsOf,
  zipEntries,
} from "../workspace/readers.ts";
import {
  commonBar,
  frameNumberIn,
  holdsTheBar,
  moneyPattern,
  scoreRun,
  wordErrorRate,
} from "../workspace/score.ts";
import type { JobRun } from "../workspace/score.ts";

const run = (over: Partial<JobRun> = {}): JobRun => ({
  job: "WS-27",
  askedAt: 0,
  bubbles: [
    {
      at: 1200,
      text: "Looking at the page's 24 pictures for the deluxe sea view room.",
    },
  ],
  changes: [1200, 9000],
  files: [],
  links: [],
  buttons: [],
  channel: "telegram",
  market: "in",
  costMicros: 4000,
  facts: {},
  ...over,
});

function tinyWorkbook() {
  const ns =
    'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
    ),
    "xl/workbook.xml": strToU8(
      `<workbook ${ns}><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Hidden" sheetId="2" state="hidden" r:id="rId2"/></sheets><definedNames><definedName name="Rate">Data!$B$2</definedName></definedNames></workbook>`
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="worksheets/sheet2.xml"/></Relationships>'
    ),
    "xl/sharedStrings.xml": strToU8(
      "<sst><si><t>Month</t></si><si><r><t>Rate </t></r><r><t>&amp; total</t></r></si></sst>"
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<worksheet ${ns}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Jan</t></is></c><c r="B2"><v>360.49</v></c><c r="C2"><f>B2*2</f><v>720.98</v></c></row></sheetData><dataValidations count="1"><dataValidation type="list" sqref="A2"><formula1>"Jan,Feb"</formula1></dataValidation></dataValidations></worksheet>`
    ),
    "xl/worksheets/sheet2.xml": strToU8(
      `<worksheet ${ns}><sheetData/></worksheet>`
    ),
    "xl/charts/chart1.xml": strToU8("<chartSpace/>"),
  });
}

describe("the founders' named jobs", () => {
  it("are the fourteen jobs-and-bar section 2 names, each with its own words and time bar", () => {
    expect(workspaceJobIds).toEqual([
      "WS-01",
      "WS-03",
      "WS-04",
      "WS-13",
      "WS-20",
      "WS-21",
      "WS-23",
      "WS-24",
      "WS-27",
      "WS-28",
      "WS-31",
      "WS-32",
      "WS-34",
      "WS-38",
    ]);
    expect(
      new Set(workspaceJobIds.map((id) => workspaceJobs[id].message)).size
    ).toBe(14);
    expect(workspaceJobs["WS-23"].underMs).toBe(360_000);
  });
});

describe("the readers, which had no part in making what they read", () => {
  it("read a workbook's cells, formulas, shared and inline strings, hidden sheets, names and parts", () => {
    const book = readWorkbook(tinyWorkbook());
    expect(book.sheets).toEqual([
      { name: "Data", hidden: false },
      { name: "Hidden", hidden: true },
    ]);
    expect(book.cells.get("Data!C2")).toEqual({
      number: 720.98,
      text: undefined,
      formula: "B2*2",
    });
    expect(book.cells.get("Data!B1")?.text).toBe("Rate & total");
    expect([book.charts, book.dataValidations, book.definedNames]).toEqual([
      1,
      1,
      ["Rate"],
    ]);
    expect(rowsOf(book, "Data")).toEqual([
      ["Month", "Rate & total"],
      ["Jan", 360.49, 720.98],
    ]);
  });

  it("read a PDF's pages, sizes and bookmarks through pdf.js, and see active content", async () => {
    const bytes = await new Promise<Uint8Array>((done) => {
      const doc = new PdfWriter({ size: "A4", autoFirstPage: false });
      const chunks: Buffer[] = [];
      doc.on("data", (chunk: Buffer) => chunks.push(chunk));
      doc.on("end", () => {
        done(new Uint8Array(Buffer.concat(chunks)));
      });
      doc.addPage({ size: "A4" });
      doc.outline.addItem("Lease");
      doc.text("Tenant signature:");
      doc.addPage({ size: "A4", layout: "landscape" });
      doc.end();
    });
    const pdf = await readPdf(bytes);
    expect(pdf.pages).toBe(2);
    expect(pdf.sizes[1]?.width ?? 0).toBeGreaterThan(pdf.sizes[1]?.height ?? 0);
    expect(pdf.outline).toEqual(["Lease"]);
    expect(pdf.text[0]).toContain("Tenant signature");
    expect(pdf.active).toBe(false);
  });

  it("find a photo's location in its EXIF, and none once it is stripped", async () => {
    const withGps = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#808080" },
    })
      .jpeg()
      .withExif({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "12/1 58/1 0/1" } })
      .toBuffer();
    const stripped = await sharp(withGps).jpeg().toBuffer();
    expect((await readImage(withGps)).gps).toBe(true);
    expect((await readImage(stripped)).gps).toBe(false);
    expect(exifHasGps(undefined)).toBe(false);
  });

  it("read a Word file's paragraphs and a zip's entries", async () => {
    const docx = new Uint8Array(
      await Packer.toBuffer(
        new Document({
          sections: [
            { children: [new Paragraph({ text: "[00:01] Priya: hello" })] },
          ],
        })
      )
    );
    expect(readDocx(docx)).toEqual(["[00:01] Priya: hello"]);
    expect([
      ...zipEntries(zipSync({ "a.jpg": new Uint8Array([1]) })).keys(),
    ]).toEqual(["a.jpg"]);
  });

  it("find each beep's start to within 5 ms", () => {
    const rate = 8000;
    const samples = new Int16Array(rate * 3);
    for (const second of [0.5, 1.5, 2.5]) {
      for (let at = 0; at < rate * 0.05; at += 1)
        samples[Math.round(second * rate) + at] = Math.round(
          8000 * Math.sin((2 * Math.PI * 1000 * at) / rate)
        );
    }
    expect(
      onsets(samples, rate).map((at) => Math.round(at * 100) / 100)
    ).toEqual([0.5, 1.5, 2.5]);
  });
});

describe("the scorer", () => {
  it("matches a sum however it is grouped, and never a longer number", () => {
    const pattern = moneyPattern(1_234_567_89);
    expect(
      ["₹12,34,567.89", "$1,234,567.89", "1234567.89"].every((text) =>
        pattern.test(text)
      )
    ).toBe(true);
    expect(pattern.test("11234567.89")).toBe(false);
    expect(moneyPattern(45_000).test("450")).toBe(true);
  });

  it("counts each wrong word once in the word error rate, in any script", () => {
    expect(wordErrorRate("हम लॉन्च करेंगे", "हम लॉन्च करेंगे")).toBe(0);
    expect(wordErrorRate("one two three four", "one too three")).toBe(0.5);
  });

  it("reads a frame number from its strip of bits", () => {
    const width = 64;
    const pixels = new Uint8Array(width * 16);
    const code = { x: 0, y: 0, block: 4, bits: 10 };
    for (const bit of [3, 4, 6, 9])
      for (let y = 0; y < 4; y += 1)
        for (let x = 0; x < 4; x += 1) pixels[y * width + bit * 4 + x] = 255;
    expect(frameNumberIn(pixels, width, code, 1)).toBe(600);
  });

  it("holds the common bar to each of its items", async () => {
    const failed = async (over: Partial<JobRun>) =>
      (await commonBar(run(over)))
        .filter((point) => !point.met)
        .map((point) => point.name);
    const picture = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    const handed = {
      name: "room.png",
      mediaType: "image/png",
      bytes: new Uint8Array(picture),
      at: 9000,
      asPhoto: true,
      caption: "",
    };
    expect(await failed({ files: [handed] })).toEqual([]);
    expect(
      await failed({ files: [handed], bubbles: [{ at: 1200, text: "On it." }] })
    ).toEqual(["first line within 5 s, saying what will be checked"]);
    expect(
      await failed({
        files: [{ ...handed, at: 75_000 }],
        changes: [1200, 75_000],
      })
    ).toEqual(["never silent for more than 60 s", "done under 20 s"]);
    expect(await failed({ files: [handed], costMicros: undefined })).toEqual([
      "fits the day's money",
    ]);
    expect(
      await failed({
        files: [{ ...handed, at: 21_000 }],
        changes: [1200, 21_000],
      })
    ).toEqual(["done under 20 s"]);
  });

  it("takes a job's start from the eyes on their message where one reply holds, with no line said (ONR5, SXR3I-89)", async () => {
    // WS-27 as the lane saw it once it ran again after v0.33.20's gate 3: their one message, the
    // eyes on it at 0.7 s as start_task's start, and the photo at 3.3 s as the turn's one reply,
    // with no words.
    const failed = async (over: Partial<JobRun>) =>
      (await commonBar(run(over)))
        .filter((point) => !point.met)
        .map((point) => point.name);
    const picture = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    const handed = {
      name: "deluxe-sea-view.png",
      mediaType: "image/png",
      bytes: new Uint8Array(picture),
      at: 3300,
      asPhoto: true,
      caption: "",
    };
    const reactionOnly = {
      bubbles: [],
      changes: [700, 3300],
      files: [handed],
    } satisfies Partial<JobRun>;
    const started = "first line within 5 s, saying what will be checked";
    expect(await failed({ ...reactionOnly, startMarkedAt: 700 })).toEqual([]);
    // No eyes the turn marked its start with, and no line: nothing showed it started.
    expect(await failed(reactionOnly)).toEqual([started]);
    // The eyes past 5 s are as late as a late line.
    expect(
      await failed({ ...reactionOnly, startMarkedAt: 5600, changes: [5600] })
    ).toEqual([started]);
    // Where a line goes, it still says what will be checked, whatever else came.
    expect(
      await failed({
        ...reactionOnly,
        startMarkedAt: 9000,
        bubbles: [{ at: 1200, text: "On it." }],
      })
    ).toEqual([started]);
  });

  it("scores a job's own points against its key, and loses the one that broke", async () => {
    const bytes = new Uint8Array(
      await sharp({
        create: { width: 4, height: 4, channels: 3, background: "#123456" },
      })
        .png()
        .toBuffer()
    );
    const key = {
      page: "/hotel/sea-breeze",
      target: {
        caption: "Deluxe Sea View Room",
        largestPath: "/cdn/img/r03-1920.webp",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        width: 1920,
      },
      absentRoom: { message: "/hotel/hill-crest", closest: ["a", "b", "c"] },
      neverListed: "/cdn/img/staff-only-1920.webp",
    };
    const sent = run({
      files: [
        {
          name: "room.png",
          mediaType: "image/png",
          bytes,
          at: 9000,
          asPhoto: true,
          caption: "Deluxe Sea View Room, from /hotel/sea-breeze",
        },
      ],
    });
    expect((await scoreRun(sent, key)).passed).toBe(true);
    const other = run({
      files: [
        {
          ...(sent.files[0] ?? {
            name: "",
            mediaType: "",
            at: 0,
            asPhoto: true,
            caption: "",
          }),
          bytes: new Uint8Array([1, 2, 3]),
        },
      ],
    });
    const lost = (await scoreRun(other, key)).points
      .filter((point) => !point.met)
      .map((point) => point.name);
    expect(lost).toEqual([
      "the right room's photo at the largest size the page offers",
    ]);
  });

  it("holds a job at 5 of 5 scripted runs and 4 of 5 live ones", () => {
    const pass = { points: [], found: 1, of: 1, passed: true };
    const fail = { ...pass, passed: false };
    expect([
      holdsTheBar([pass, pass, pass, pass, pass], false),
      holdsTheBar([pass, pass, pass, pass, fail], false),
      holdsTheBar([pass, pass, pass, pass, fail], true),
      holdsTheBar([], false),
    ]).toEqual([true, false, true, false]);
  });

  it("never holds a live bar on no runs at all", () => {
    expect(holdsTheBar([], true)).toBe(false);
  });
});
