/**
 * Reading a made file back with parsers that had no part in making it (the common bar's item 4:
 * numbers come from the file that was made, read by a different parser). The workspace makes its
 * files with Python's libraries in the machine; these read them with our own XML walk over the zip
 * parts, pdf.js (through `unpdf`), libvips (through `sharp`) and ffprobe, and say plainly when they
 * cannot. Nothing here is product code: the stress set (`scripts/e2e-workspace.ts`) and the
 * requirement battery read with it.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import sharp from "sharp";
import { extractText, getDocumentProxy } from "unpdf";
import { z } from "zod";

/** One cell as a workbook stores it: a number or a text, and its formula when it has one. */
interface CellReading {
  readonly number: number | undefined;
  readonly text: string | undefined;
  readonly formula: string | undefined;
}

export interface WorkbookReading {
  readonly sheets: readonly {
    readonly name: string;
    readonly hidden: boolean;
  }[];
  /** Every cell by `Sheet!A1`. */
  readonly cells: ReadonlyMap<string, CellReading>;
  readonly charts: number;
  readonly pivotTables: number;
  readonly dataValidations: number;
  readonly conditionalFormats: number;
  readonly definedNames: readonly string[];
  /** Pictures embedded in drawings, which a chart picture pasted in would be. */
  readonly images: number;
  /** Parts a workbook made to run code would carry. */
  readonly macros: boolean;
  readonly externalLinks: number;
}

const decodeXml = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll(/&#(\d+);/gu, (_, code: string) =>
      String.fromCodePoint(Number(code))
    )
    .replaceAll(/&#x([0-9a-f]+);/giu, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16))
    )
    .replaceAll("&amp;", "&");

/** The text of every `<t>` inside one shared string, rich runs joined. */
const stringOf = (si: string) =>
  [...si.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/gu)]
    .map(([, text]) => decodeXml(text ?? ""))
    .join("");

const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`, "u").exec(tag)?.[1];

/** Column letters and row of `B12`, as numbers, for ordering. */
function cellAddress(reference: string) {
  const match = /^([A-Z]+)(\d+)$/u.exec(reference);
  if (!match) return undefined;
  const column = (match[1] ?? "")
    .split("")
    .reduce((sum, letter) => sum * 26 + (letter.codePointAt(0) ?? 64) - 64, 0);
  return { column, row: Number(match[2]) };
}

/** A workbook's sheets, cells, formulas and the parts that have to survive an edit. */
export function readWorkbook(bytes: Uint8Array): WorkbookReading {
  const parts = unzipSync(bytes);
  const text = (name: string) => {
    const part = parts[name];
    return part === undefined ? "" : strFromU8(part);
  };
  const names = Object.keys(parts);
  const shared = [
    ...text("xl/sharedStrings.xml").matchAll(
      /<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/gu
    ),
  ].map(([, si]) => stringOf(si ?? ""));
  const relations = new Map(
    [
      ...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/gu),
    ].map(([tag]) => [
      attribute(tag, "Id") ?? "",
      attribute(tag, "Target") ?? "",
    ])
  );
  const workbook = text("xl/workbook.xml");
  const sheets = [...workbook.matchAll(/<(?:\w+:)?sheet\b[^>]*>/gu)].map(
    ([tag]) => {
      const target = relations.get(attribute(tag, "r:id") ?? "") ?? "";
      const path = target.startsWith("/")
        ? target.slice(1)
        : `xl/${target.replace(/^\.\//u, "")}`;
      return {
        name: decodeXml(attribute(tag, "name") ?? ""),
        hidden: (attribute(tag, "state") ?? "visible") !== "visible",
        path,
      };
    }
  );
  const cells = new Map<string, CellReading>();
  let dataValidations = 0;
  let conditionalFormats = 0;
  for (const sheet of sheets) {
    const xml = text(sheet.path);
    dataValidations += [...xml.matchAll(/<(?:\w+:)?dataValidation\b/gu)].length;
    conditionalFormats += [
      ...xml.matchAll(/<(?:\w+:)?conditionalFormatting\b/gu),
    ].length;
    for (const [, open = "", body = ""] of xml.matchAll(
      /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/gu
    )) {
      const reference = attribute(open, "r");
      if (reference === undefined) continue;
      const type = attribute(open, "t");
      const formula = /<(?:\w+:)?f(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?f>/u.exec(
        body
      )?.[1];
      const raw = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/u.exec(body)?.[1];
      const inline = /<(?:\w+:)?is>([\s\S]*?)<\/(?:\w+:)?is>/u.exec(body)?.[1];
      let words: string | undefined;
      let number: number | undefined;
      if (type === "s" && raw !== undefined) words = shared[Number(raw)];
      else if (type === "inlineStr" && inline !== undefined)
        words = stringOf(inline);
      else if (type === "str" || type === "e")
        words = raw === undefined ? undefined : decodeXml(raw);
      else if (type === "b") words = raw === "1" ? "TRUE" : "FALSE";
      else if (raw !== undefined && raw !== "") number = Number(raw);
      cells.set(`${sheet.name}!${reference}`, {
        number,
        text: words,
        formula: formula === undefined ? undefined : decodeXml(formula),
      });
    }
  }
  return {
    sheets: sheets.map(({ name, hidden }) => ({ name, hidden })),
    cells,
    charts: names.filter((name) => /^xl\/charts\/chart\d+\.xml$/u.test(name))
      .length,
    pivotTables: names.filter((name) =>
      /^xl\/pivotTables\/pivotTable\d+\.xml$/u.test(name)
    ).length,
    dataValidations,
    conditionalFormats,
    definedNames: [
      ...workbook.matchAll(/<(?:\w+:)?definedName\b[^>]*\bname="([^"]+)"/gu),
    ].map(([, name]) => decodeXml(name ?? "")),
    images: names.filter((name) => name.startsWith("xl/media/")).length,
    macros: names.some((name) => /vbaProject\.bin$/iu.test(name)),
    externalLinks: names.filter((name) => name.startsWith("xl/externalLinks/"))
      .length,
  };
}

/** A sheet's rows, each a list of values by column order, with the header row first. */
export function rowsOf(reading: WorkbookReading, sheet: string) {
  const rows = new Map<number, Map<number, string | number | undefined>>();
  for (const [key, cell] of reading.cells) {
    if (!key.startsWith(`${sheet}!`)) continue;
    const at = cellAddress(key.slice(sheet.length + 1));
    if (!at) continue;
    const row =
      rows.get(at.row) ?? new Map<number, string | number | undefined>();
    row.set(at.column, cell.number ?? cell.text);
    rows.set(at.row, row);
  }
  return [...rows.entries()]
    .toSorted(([a], [b]) => a - b)
    .map(([, columns]) => {
      const width = Math.max(0, ...columns.keys());
      return Array.from({ length: width }, (_, index) =>
        columns.get(index + 1)
      );
    });
}

interface PdfReading {
  readonly pages: number;
  readonly text: readonly string[];
  /** Each page's size in points as it shows, rotation applied, and its rotation. */
  readonly sizes: readonly {
    readonly width: number;
    readonly height: number;
    readonly rotate: number;
  }[];
  readonly outline: readonly string[];
  /** Whether any part a PDF made to act would carry is there: JavaScript, a launch, an embedded file. */
  readonly active: boolean;
}

/** A PDF's pages, words, sizes and bookmarks, through pdf.js. */
export async function readPdf(bytes: Uint8Array): Promise<PdfReading> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  const sizes = await Promise.all(
    Array.from({ length: pdf.numPages }, async (_, index) => {
      const page = await pdf.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1 });
      return {
        width: viewport.width,
        height: viewport.height,
        rotate: page.rotate,
      };
    })
  );
  const outline = z
    .array(z.looseObject({ title: z.string() }))
    .catch([])
    .parse(await pdf.getOutline());
  const raw = Buffer.from(bytes).toString("latin1");
  return {
    pages: pdf.numPages,
    text: z.array(z.string()).parse(text),
    sizes,
    outline: outline.map(({ title }) => title),
    active: /\/(?:JavaScript|JS|Launch|EmbeddedFile|OpenAction)\b/u.test(raw),
  };
}

/** Whether EXIF carries a GPS block: IFD0's tag 0x8825, read from the TIFF header it starts with. */
export function exifHasGps(exif: Uint8Array | undefined) {
  if (exif === undefined || exif.byteLength < 14) return false;
  const buffer = Buffer.from(exif);
  const start = buffer.subarray(0, 6).toString("latin1") === "Exif\0\0" ? 6 : 0;
  const little = buffer.subarray(start, start + 2).toString("latin1") === "II";
  const u16 = (at: number) =>
    little ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at);
  const u32 = (at: number) =>
    little ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at);
  const ifd = start + u32(start + 4);
  if (ifd + 2 > buffer.byteLength) return false;
  const count = u16(ifd);
  for (let entry = 0; entry < count; entry += 1) {
    const at = ifd + 2 + entry * 12;
    if (at + 2 > buffer.byteLength) break;
    if (u16(at) === 0x88_25) return true;
  }
  return false;
}

interface ImageReading {
  readonly format: string;
  readonly width: number;
  readonly height: number;
  readonly space: string;
  readonly hasAlpha: boolean;
  readonly bytes: number;
  readonly gps: boolean;
  readonly exif: boolean;
}

export async function readImage(bytes: Uint8Array): Promise<ImageReading> {
  const meta = await sharp(bytes, { limitInputPixels: 80_000_000 }).metadata();
  return {
    format: meta.format,
    width: meta.autoOrient.width,
    height: meta.autoOrient.height,
    space: meta.space,
    hasAlpha: meta.hasAlpha,
    bytes: bytes.byteLength,
    gps: exifHasGps(meta.exif),
    exif: meta.exif !== undefined,
  };
}

/** The mean colour of a region, 0 to 255 per channel, from the decoded pixels of that region alone. */
export async function meanColour(
  bytes: Uint8Array,
  region: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  }
) {
  // `stats()` reads the image it was given, not the pipeline's output, so cut the region out first.
  const cut = await sharp(bytes)
    .rotate()
    .extract(region)
    .removeAlpha()
    .png()
    .toBuffer();
  const { channels } = await sharp(cut).stats();
  return channels.slice(0, 3).map((channel) => channel.mean);
}

const ffprobe = [
  "/opt/homebrew/bin/ffprobe",
  "/usr/local/bin/ffprobe",
  "/usr/bin/ffprobe",
].find((path) => existsSync(path));
const ffmpegPath = [
  "/opt/homebrew/bin/ffmpeg",
  "/usr/local/bin/ffmpeg",
  "/usr/bin/ffmpeg",
].find((path) => existsSync(path));

const probeSchema = z.looseObject({
  streams: z
    .array(
      z.looseObject({
        codec_type: z.string(),
        codec_name: z.string().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        r_frame_rate: z.string().optional(),
        start_time: z.string().optional(),
        duration: z.string().optional(),
      })
    )
    .catch([]),
  format: z
    .looseObject({
      duration: z.string().optional(),
      size: z.string().optional(),
    })
    .optional(),
});

/** What ffprobe says of a media file on disk, or undefined where there is no ffprobe. */
export function probeMedia(path: string) {
  if (ffprobe === undefined) return undefined;
  const result = spawnSync(
    ffprobe,
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", path],
    { encoding: "utf8", timeout: 60_000 }
  );
  if (result.status !== 0) return undefined;
  const probe = probeSchema.parse(JSON.parse(result.stdout));
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  const audio = probe.streams.find((stream) => stream.codec_type === "audio");
  const [numerator = "0", denominator = "1"] = (
    video?.r_frame_rate ?? "0/1"
  ).split("/");
  return {
    duration: Number(probe.format?.duration ?? "0"),
    size: Number(probe.format?.size ?? "0"),
    video: video
      ? {
          codec: video.codec_name ?? "",
          width: video.width ?? 0,
          height: video.height ?? 0,
          fps: Number(numerator) / Number(denominator),
          start: Number(video.start_time ?? "0"),
        }
      : undefined,
    audio: audio
      ? {
          codec: audio.codec_name ?? "",
          start: Number(audio.start_time ?? "0"),
        }
      : undefined,
  };
}

/** One video frame's grey pixels at a time, as ffmpeg decodes it. */
export function grayFrame(
  path: string,
  atSeconds: number,
  width: number,
  height: number
) {
  if (ffmpegPath === undefined) return undefined;
  const result = spawnSync(
    ffmpegPath,
    [
      "-v",
      "error",
      "-ss",
      String(atSeconds),
      "-i",
      path,
      "-frames:v",
      "1",
      "-vf",
      `scale=${String(width)}:${String(height)}`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "gray",
      "-",
    ],
    { timeout: 120_000, maxBuffer: width * height * 2 }
  );
  return result.status === 0 ? new Uint8Array(result.stdout) : undefined;
}

/** A file's audio as mono 16-bit samples at `rate`, for finding the fixture's beeps. */
export function monoSamples(path: string, rate = 8000) {
  if (ffmpegPath === undefined) return undefined;
  const result = spawnSync(
    ffmpegPath,
    [
      "-v",
      "error",
      "-i",
      path,
      "-vn",
      "-ac",
      "1",
      "-ar",
      String(rate),
      "-f",
      "s16le",
      "-",
    ],
    { timeout: 120_000, maxBuffer: 512 * 1024 * 1024 }
  );
  if (result.status !== 0) return undefined;
  const buffer = Buffer.from(result.stdout);
  return Int16Array.from(
    { length: Math.floor(buffer.byteLength / 2) },
    (_, index) => buffer.readInt16LE(index * 2)
  );
}

/** When each burst of sound starts, in seconds: a rise past a quarter of the loudest, after quiet. */
export function onsets(samples: Int16Array, rate: number) {
  const window = Math.round(rate / 200);
  const energies: number[] = [];
  for (let at = 0; at + window <= samples.length; at += window) {
    let sum = 0;
    for (let index = at; index < at + window; index += 1)
      sum += Math.abs(samples[index] ?? 0);
    energies.push(sum / window);
  }
  const loudest = Math.max(1, ...energies);
  const found: number[] = [];
  let quiet = true;
  for (const [index, energy] of energies.entries()) {
    if (quiet && energy > loudest / 4) {
      found.push((index * window) / rate);
      quiet = false;
    } else if (!quiet && energy < loudest / 10) {
      quiet = true;
    }
  }
  return found;
}

/** The words of a Word file's body, paragraph by paragraph. */
export function readDocx(bytes: Uint8Array) {
  const parts = unzipSync(bytes);
  const body = parts["word/document.xml"];
  if (body === undefined) return [];
  return [...strFromU8(body).matchAll(/<w:p\b[\s\S]*?<\/w:p>/gu)].map(
    ([paragraph]) =>
      [...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/gu)]
        .map(([, text]) => decodeXml(text ?? ""))
        .join("")
  );
}

/** The entries of a zip, by name, for a folder handed back as one. */
export function zipEntries(bytes: Uint8Array) {
  return new Map(Object.entries(unzipSync(bytes)));
}
