/**
 * Intake keeps each file as it came, for code, where the market has code on (decision HX14): the
 * whole CSV, the locked PDF, the old Office file and the photo before it was shrunk, byte for byte,
 * never one that held a card, and never as part of what a model is sent.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PortError } from "../../ports/common";
import type { Ctl } from "../../ports/common";
import { mediaFailureCodes } from "../../ports/media";
import type { MediaPort } from "../../ports/media";
import { prepareInboundMedia } from "../inbound";
import type { InboundFile, MediaPorts } from "../inbound";
import {
  keptAnywaySentence,
  keptForCodeNote,
  originalName,
  originalFormatOf,
  parseOriginalName,
  sizeWords,
  tooLargeForChatSentence,
} from "../originals";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));
const text = (value: string) => new TextEncoder().encode(value);

function ports(media: Partial<MediaPort> = {}): MediaPorts {
  return {
    media: {
      normalizeImage: () =>
        Promise.resolve({
          bytes: new Uint8Array([0xff, 0xd8, 0xff]),
          mediaType: "image/jpeg",
          width: 10,
          height: 10,
          droppedFrames: 0,
        }),
      transcodeAudio: () =>
        Promise.resolve({
          bytes: new Uint8Array([1]),
          mediaType: "audio/mp4",
          truncated: false,
        }),
      extractText: () =>
        Promise.resolve({
          kind: "text",
          text: "plain words",
          truncated: false,
        }),
      checkPdf: () =>
        Promise.resolve({ pages: 1, text: "plain words", truncated: false }),
      rasterizeSvg: () => Promise.reject(new Error("not in this test")),
      ...media,
    },
    voice: { transcribe: () => Promise.resolve({ text: "book a table" }) },
  };
}

const keep = (files: readonly InboundFile[], withPorts = ports()) =>
  prepareInboundMedia(files, withPorts, ctl, { keepOriginals: true });

describe("what a kept file is", () => {
  it.each([
    [fixture("photo.heic"), {}, { kind: "image", extension: "heic" }],
    [
      fixture("budget.xlsx"),
      { name: "Q3.XLSX" },
      { kind: "sheet", extension: "xlsx" },
    ],
    [
      fixture("lease.docx"),
      { name: "lease.docx" },
      { kind: "document", extension: "docx" },
    ],
    [fixture("locked.pdf"), {}, { kind: "pdf", extension: "pdf" }],
    [
      text("date,amount\n2026-01-01,4\n"),
      { name: "export.csv" },
      { kind: "sheet", extension: "csv" },
    ],
    [text('{"a":1}'), { name: "a.json" }, { kind: "text", extension: "json" }],
    [
      fixture("voice.m4a"),
      { kind: "voice" as const },
      { kind: "audio", extension: "m4a" },
    ],
    [
      fixture("video-note.mp4"),
      { kind: "video" as const },
      { kind: "video", extension: "mp4" },
    ],
    [
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]),
      { name: "photos.zip" },
      { kind: "archive", extension: "zip" },
    ],
    [
      new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      { name: "old.xls" },
      { kind: "sheet", extension: "xls" },
    ],
    [
      new Uint8Array([7, 7, 7, 0, 1]),
      { name: "evil.exe" },
      { kind: "other", extension: "bin" },
    ],
  ])("reads %#", (bytes, declared, expected) => {
    expect(originalFormatOf(bytes, declared)).toMatchObject(expected);
  });

  it("keeps a bank's Windows-1252 export as the sheet it is, and a binary as nothing more", () => {
    // "Café, £12.50" in Windows-1252: 0xE9 and 0xA3 are not Unicode text, and no control byte.
    const cp1252 = new Uint8Array([
      ...new TextEncoder().encode("date,payee,amount\n2026-01-02,Caf"),
      0xe9,
      ...new TextEncoder().encode(","),
      0xa3,
      ...new TextEncoder().encode("12.50\n"),
    ]);
    expect(originalFormatOf(cp1252, { name: "export.CSV" })).toMatchObject({
      kind: "sheet",
      extension: "csv",
    });
    expect(originalFormatOf(cp1252, { name: "export.bin" })).toMatchObject({
      kind: "other",
      extension: "bin",
    });
    expect(
      originalFormatOf(new Uint8Array([0xe9, 0, 1, 2]), { name: "a.csv" })
    ).toMatchObject({ kind: "other", extension: "bin" });
  });

  it("names it by its kind and hash, never the sender's name, and reads that name back", () => {
    const name = originalName(
      { kind: "sheet", extension: "xlsx" },
      "3f2a9c81d0e1".padEnd(64, "0")
    );
    expect(name).toBe("sheet-3f2a9c81d0.xlsx");
    expect(parseOriginalName(name)).toEqual({
      kind: "sheet",
      hashStart: "3f2a9c81d0",
      extension: "xlsx",
    });
    expect(parseOriginalName("../etc/passwd")).toBeUndefined();
    expect(parseOriginalName("Q3 sales.xlsx")).toBeUndefined();
  });

  it("says what was kept in one line, with sizes and no file's words", () => {
    const note = keptForCodeNote([
      { name: "sheet-3f2a9c81d0.csv", kind: "sheet", bytes: 2_200_000 },
      { name: "pdf-91b2e0c4a1.pdf", kind: "pdf", bytes: 400_000 },
    ]);
    expect(note).toContain(
      "sheet-3f2a9c81d0.csv (a spreadsheet or table, 2.1 MB)"
    );
    expect(note).toContain("pdf-91b2e0c4a1.pdf (a PDF, 391 KB)");
    expect(keptForCodeNote([])).toBeUndefined();
    expect(sizeWords(10)).toBe("1 KB");
  });
});

describe("intake with code on", () => {
  it("keeps the photo as it came, beside the small copy the model sees", async () => {
    const photo = fixture("photo-tagged.jpg");
    const prepared = await keep([
      { kind: "image", name: "IMG_0001.JPG", bytes: photo },
    ]);
    expect(prepared.files).toHaveLength(1);
    expect(prepared.files[0]?.bytes).not.toEqual(photo);
    expect(prepared.originals).toHaveLength(1);
    expect(prepared.originals[0]?.bytes).toBe(photo);
    expect(prepared.originals[0]?.format).toMatchObject({
      kind: "image",
      extension: "jpg",
    });
  });

  it("keeps a locked PDF and says a code job can still open it, instead of asking for it again", async () => {
    const prepared = await keep(
      [{ kind: "document", bytes: fixture("locked.pdf") }],
      ports({
        checkPdf: () =>
          Promise.reject(new PortError(mediaFailureCodes.encrypted, "locked")),
      })
    );
    expect(prepared.originals).toHaveLength(1);
    expect(prepared.context[0]).toContain("protected by a password");
    expect(prepared.context[0]).toContain(keptAnywaySentence);
  });

  it("keeps an old Office file and a plain zip that no model could read", async () => {
    const prepared = await keep(
      [
        {
          kind: "document",
          name: "old.xls",
          bytes: new Uint8Array([
            0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0,
          ]),
        },
        {
          kind: "document",
          name: "photos.zip",
          bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]),
        },
      ],
      ports({
        extractText: () =>
          Promise.reject(new PortError(mediaFailureCodes.unsupported, "zip")),
      })
    );
    expect(prepared.originals.map((kept) => kept.format.kind)).toEqual([
      "sheet",
      "archive",
    ]);
    expect(
      prepared.context.every((note) => note.includes(keptAnywaySentence))
    ).toBe(true);
  });

  it("keeps a whole CSV whose words the model only saw the start of, with no extra note", async () => {
    const csv = text(`date,amount\n${"2026-01-01,4\n".repeat(5000)}`);
    const prepared = await keep([
      { kind: "document", name: "export.csv", bytes: csv },
    ]);
    expect(prepared.originals[0]?.bytes.byteLength).toBe(csv.byteLength);
    expect(prepared.context.join(" ")).not.toContain(keptAnywaySentence);
  });

  it("never keeps a file whose words held a card, nor one that never arrived", async () => {
    const prepared = await keep(
      [
        {
          kind: "document",
          name: "card.txt",
          bytes: text("card 4242 4242 4242 4242 exp 12/30"),
        },
        { kind: "document", name: "missing.pdf" },
      ],
      ports({
        extractText: () =>
          Promise.resolve({
            kind: "text",
            text: "card 4242 4242 4242 4242 exp 12/30",
            truncated: false,
          }),
      })
    );
    expect(prepared.cardDataRemoved).toBe(true);
    expect(prepared.originals).toEqual([]);
  });

  it("never keeps or hands on a file whose words were read only in part, where a card past that point was never looked for (F3Y4)", async () => {
    // Built at run time from a network's published test number: past the part that was read.
    const card = ["4242", "4242", "4242", "4242"].join(" ");
    const sheet = fixture("budget.xlsx");
    const prepared = await keep(
      [
        {
          kind: "document",
          name: "export.csv",
          bytes: text(`date,amount\n2026-01-01,4\nnote,card ${card}\n`),
        },
        { kind: "document", name: "Q3.xlsx", bytes: sheet },
        { kind: "document", name: "long.pdf", bytes: text("%PDF-1.7\n") },
      ],
      ports({
        extractText: () =>
          Promise.resolve({
            kind: "xlsx",
            text: "date,amount\n2026-01-01,4\n",
            truncated: true,
          }),
        checkPdf: () =>
          Promise.resolve({ pages: 900, text: "words", truncated: true }),
      })
    );
    expect(prepared.originals).toEqual([]);
    expect(prepared.files).toEqual([]);
  });

  it("offers the upload link for a file the chat never handed over", async () => {
    const prepared = await keep([{ kind: "video", name: "call.mp4" }]);
    expect(prepared.originals).toEqual([]);
    expect(prepared.context[0]).toContain(tooLargeForChatSentence);
  });

  it("keeps nothing with code off, which is every market at launch", async () => {
    const prepared = await prepareInboundMedia(
      [{ kind: "document", name: "export.csv", bytes: text("a,b\n1,2\n") }],
      ports(),
      ctl
    );
    expect(prepared.originals).toEqual([]);
  });
});
