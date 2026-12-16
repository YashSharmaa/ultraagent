/**
 * A photographed page read by the page reader on its way in (MS item 7, F98; WMS8 to WMS10): a photo
 * with few words is left as a photo, a bill goes with its words framed as a document, a statement
 * is read again as a table and goes as rows the statement reader proves, a card that is more than
 * a reference in a row means no words go, a reader that is missing leaves the picture exactly as
 * before, and a reader that fails holds it back (KG1). Made-up pages throughout; the reader is a stand-in that answers by mode.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { prepareInboundMedia } from "../../media/inbound";
import type { InboundFile, MediaPorts } from "../../media/inbound";
import type { Ctl } from "../../ports/common";
import type { OcrMode, OcrPort } from "../../ports/ocr";
import { readPicture } from "../picture";

const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const photo = new Uint8Array(readFileSync("tests/fixtures/media/photo.png"));
const thresholds = { minChars: 80, minFigures: 3 };

const bill = [
  "Sharma Electricals, 14 MG Road, Pune 411001",
  "GSTIN 27ABCDE1234F1Z5",
  "Invoice INV-20431 dated 03/11/2026",
  "LED panel 2 x 1,450.00 = 2,900.00",
  "Wiring labour 1 x 1,200.00 = 1,200.00",
  "CGST 9% 369.00 SGST 9% 369.00",
  "Total 4,838.00",
].join("\n");

const statementText = [
  "State Bank of Bharat, Account statement, Savings 00012345",
  "Opening balance 10,000.00",
  "01/10/2026 UPI/Ravi 500.00 Dr 9,500.00",
  "03/10/2026 Salary 40,000.00 Cr 49,500.00",
  "07/10/2026 ATM 2,000.00 Dr 47,500.00",
  "12/10/2026 Rent 15,000.00 Dr 32,500.00",
  "Closing balance 32,500.00",
].join("\n");

const statementTable = [
  "| Date | Narration | Debit | Credit | Balance |",
  "| --- | --- | --- | --- | --- |",
  "| 01/10/2026 | UPI/Ravi | 500.00 | | 9,500.00 |",
  "| 03/10/2026 | Salary | | 40,000.00 | 49,500.00 |",
  "| 07/10/2026 | ATM | 2,000.00 | | 47,500.00 |",
  "| 12/10/2026 | Rent | 15,000.00 | | 32,500.00 |",
].join("\n");

function reader(
  answers: Partial<Record<OcrMode, string | Error>>
): OcrPort & { readonly asked: OcrMode[] } {
  const asked: OcrMode[] = [];
  return {
    model: "stand-in",
    asked,
    read(_image, mode) {
      asked.push(mode);
      const answer = answers[mode];
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({ text: answer ?? "", ms: 5, model: "stand-in" });
    },
  };
}

function ports(ocr?: OcrPort): MediaPorts {
  return {
    media: {
      normalizeImage: () =>
        Promise.resolve({
          bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
          mediaType: "image/png",
          width: 10,
          height: 10,
          droppedFrames: 0,
        }),
      transcodeAudio: () => Promise.reject(new Error("not in this test")),
      extractText: () => Promise.reject(new Error("not in this test")),
      checkPdf: () => Promise.reject(new Error("not in this test")),
      rasterizeSvg: () => Promise.reject(new Error("not in this test")),
    },
    voice: { transcribe: () => Promise.reject(new Error("not in this test")) },
    pageReader: ocr,
  };
}

const image = (): InboundFile[] => [{ kind: "image", bytes: photo }];
const image0 = { bytes: photo, mimeType: "image/png" } as const;

describe("which pictures read as a document (WMS9)", () => {
  it("leaves a photo with a few words as a photo, after one read", async () => {
    const ocr = reader({ text: "Happy birthday Asha 2026" });
    expect(await readPicture(ocr, image0, thresholds)).toBeUndefined();
    expect(ocr.asked).toEqual(["text"]);
  });

  it("keeps a bill as its words, after one read", async () => {
    const ocr = reader({ text: bill });
    expect(await readPicture(ocr, image0, thresholds)).toMatchObject({
      kind: "bill",
      text: bill,
    });
    expect(ocr.asked).toEqual(["text"]);
  });

  it("reads a statement again as a table, and keeps the table where it gives at least as many proven rows", async () => {
    const ocr = reader({ text: statementText, table: statementTable });
    const reading = await readPicture(ocr, image0, {
      ...thresholds,
      dayFirst: true,
    });
    expect(ocr.asked).toEqual(["text", "table"]);
    expect(reading?.kind).toBe("statement");
    expect(reading?.rows).toBe(4);
    expect(reading?.text.split("\n")[0]).toBe(
      "Date\tNarration\tDebit\tCredit\tBalance"
    );
  });

  it("keeps the page's reading of a statement when the table read fails", async () => {
    const ocr = reader({ text: statementText, table: new Error("host down") });
    const reading = await readPicture(ocr, image0, thresholds);
    expect(reading).toMatchObject({ kind: "statement", text: statementText });
  });
});

describe("a picture on its way in (MS item 7)", () => {
  it("goes as today with no reader: the picture alone, no words", async () => {
    const prepared = await prepareInboundMedia(image(), ports(), ctl, {
      pictureReading: thresholds,
    });
    expect(prepared.files).toHaveLength(1);
    expect(prepared.context).toEqual([]);
  });

  // Until KG1 a failed read sent the picture on as pixels, with no card check and kept as an
  // original: a vendor's refusal, on exactly the pictures that hold a card, let one through.
  it.each([
    ["an error", new Error("connection refused")],
    [
      "a refusal",
      Object.assign(new Error("would not read"), { code: "ocr.refused" }),
    ],
  ])(
    "holds the picture back when the reader fails with %s (KG1)",
    async (_how, failure) => {
      const prepared = await prepareInboundMedia(
        image(),
        ports(reader({ text: failure })),
        ctl,
        { pictureReading: thresholds, keepOriginals: true }
      );
      expect(prepared.files).toEqual([]);
      expect(prepared.originals).toEqual([]);
      expect(prepared.problems).toEqual(["image_unchecked"]);
      expect(prepared.cardFileRefused).toBe(false);
      expect(prepared.context.join("\n")).toContain(
        "failed on it just now, so nothing of it was opened or kept"
      );
    }
  );

  it("still goes as a picture when the reader read it and found no words", async () => {
    const prepared = await prepareInboundMedia(
      image(),
      ports(reader({ text: "" })),
      ctl,
      { pictureReading: thresholds }
    );
    expect(prepared.files).toHaveLength(1);
    expect(prepared.problems).toEqual([]);
  });

  it("goes with a bill's words framed as data, and the sums left to code", async () => {
    const prepared = await prepareInboundMedia(
      image(),
      ports(reader({ text: bill })),
      ctl,
      { pictureReading: thresholds }
    );
    expect(prepared.files).toHaveLength(1);
    const [context] = prepared.context;
    expect(context).toContain("a photo of a document, read into words");
    expect(context).toContain("The photo itself is with this message too.");
    expect(context).toContain("<file-contents>");
    expect(context).toContain("Invoice INV-20431");
    expect(prepared.untrusted).toBe(true);
  });

  it("goes with a statement read in code over every row", async () => {
    const prepared = await prepareInboundMedia(
      image(),
      ports(reader({ text: statementText, table: statementTable })),
      ctl,
      { pictureReading: thresholds, dayFirst: true }
    );
    expect(prepared.context[0]).toContain(
      "Read in code over all of it, every row: 4"
    );
  });

  it("sends neither words nor the picture where the reading holds a card with its expiry (FCG3)", async () => {
    const card = `${bill}\nPaid by card 4111 1111 1111 1111 exp 09/29`;
    const prepared = await prepareInboundMedia(
      image(),
      ports(reader({ text: card })),
      ctl,
      { pictureReading: thresholds, keepOriginals: true }
    );
    // Before FCG3 the picture went on with the card in its pixels, and was kept for code.
    expect(prepared.files).toEqual([]);
    expect(prepared.originals).toEqual([]);
    expect(prepared.cardFileRefused).toBe(true);
    expect(prepared.problems).toEqual(["image_card_details"]);
    expect(prepared.context.join("\n")).not.toContain("4111");
  });

  it("reads nothing without the thresholds, even with a reader", async () => {
    const ocr = reader({ text: bill });
    const prepared = await prepareInboundMedia(image(), ports(ocr), ctl);
    expect(ocr.asked).toEqual([]);
    expect(prepared.context).toEqual([]);
  });
});
