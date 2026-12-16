/**
 * A phone photo of a bill read on this machine (F35, decision CBN4): when its words read as a bill
 * whose sums code redid, the prepared media says so, and the turn asks no model to read the lines
 * into `check_bill` again, which was a second model call before I-13's first bubble. The page
 * reader is a stand-in; the bill and the menu are made up.
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createLocalMediaPort } from "@adapters/media/local-media/port";
import { prepareInboundMedia } from "@core/media/inbound";
import type { MediaPorts } from "@core/media/inbound";
import type { Ctl } from "@core/ports/common";
import type { OcrPort } from "@core/ports/ocr";
import { billLinesSchema, billText } from "@core/turn/bills";
import {
  billCheckedNote,
  billNote,
  billNotesFor,
} from "@tests/helpers/turn-notes";

const ctl: Ctl = { market: "au", signal: new AbortController().signal };
const media = createLocalMediaPort({
  env: {},
  fetch: () => Promise.reject(new Error("No network here.")),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

/** A phone's photo of a printout: one light JPEG. */
const photo = () =>
  sharp({
    create: {
      width: 1200,
      height: 1600,
      channels: 3,
      background: { r: 240, g: 240, b: 236 },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer()
    .then((buffer) => new Uint8Array(buffer));

const bill = billText(
  billLinesSchema.parse({
    lines: [
      { description: "Shop sign", quantity: 1, rate: 900, amount: 900 },
      { description: "Window decals", quantity: 4, rate: 37.5, amount: 140 },
      { description: "Fitting", quantity: 1, rate: 260, amount: 260 },
      { description: "Shop sign", quantity: 1, rate: 900, amount: 900 },
    ],
    subtotal: 2300,
    tax: { label: "VAT", percent: 20, amount: 440 },
    total: 2740,
    invoice_date: "5 March 2026",
    terms: "Net 14",
    due_date: "12 March 2026",
  })
);

const menu = [
  "Harbour Cafe, lunch menu, served 12 to 3, every day of the week",
  "Soup of the day with bread 9.50",
  "Grilled fish, salad and lemon 24.00",
  "Lemon tart 8.00, coffee 4.50, pot of tea 5.00",
].join("\n");

const readerOf = (text: string): OcrPort => ({
  model: "stand-in",
  read: () => Promise.resolve({ text, ms: 5, model: "stand-in" }),
});

const ports = (pageReader?: OcrPort): MediaPorts => ({
  media,
  voice: { transcribe: () => Promise.reject(new Error("not in this test")) },
  pageReader,
});

const hints = {
  pictureReading: { minChars: 80, minFigures: 3, scannedPdfPages: 6 },
  dayFirst: true,
};

const prepare = async (pageReader?: OcrPort) =>
  prepareInboundMedia(
    [{ kind: "image", name: "photo.jpg", bytes: await photo() }],
    ports(pageReader),
    ctl,
    hints
  );

describe("a photo of a bill whose words were read here (F35, CBN4)", () => {
  it("says its sums were redone in code, and the turn is told to answer from them", async () => {
    const prepared = await prepare(readerOf(bill));
    expect(prepared.files).toHaveLength(1);
    expect(prepared.context.join("\n")).toContain(
      "total 1,572.00, which is 1,168.00 less than the 2,740.00"
    );
    expect(prepared.billChecked).toBe(true);
    expect(
      billNotesFor({ asked: true, checkedInCode: prepared.billChecked })
    ).toEqual([billCheckedNote]);
    expect(billCheckedNote).toContain("Do not call check_bill");
  });

  it("keeps the note for a photo read as no bill, or not read at all", async () => {
    const notABill = await prepare(readerOf(menu));
    expect(notABill.billChecked).toBe(false);
    expect(
      billNotesFor({ asked: true, checkedInCode: notABill.billChecked })
    ).toEqual([billNote]);
    const unread = await prepare();
    expect(unread.billChecked).toBe(false);
    expect(
      billNotesFor({ asked: true, checkedInCode: unread.billChecked })
    ).toEqual([billNote]);
    // No bill question, no note, whatever was read.
    expect(billNotesFor({ asked: false, checkedInCode: true })).toEqual([]);
  });
});
