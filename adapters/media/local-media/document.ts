/**
 * The text inside a document, read in place. Nothing is rendered and nothing runs, so a
 * macro, a formula or a script in a file is only ever more text, or not even that.
 */
import { promisify } from "node:util";
import { inflate } from "node:zlib";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { entryHeadBytes, mediaFailureCodes } from "@core/ports/media";
import { activeContentCodes } from "@core/ports/media";
import type {
  ActiveContentCode,
  CheckedPdf,
  CheckPdfRequest,
  ExtractedText,
  ExtractTextRequest,
  FileInspection,
  InspectedFormula,
  InspectFileRequest,
} from "@core/ports/media";
import {
  createWorkerGate,
  mediaWorkersAtOnce,
  resolvePackage,
  runInWorker,
} from "./worker";
import type { WorkerGate } from "./worker";
import { attributeOf, decodeEntities, ReadBudget, walkMarkup } from "./xml";
import {
  InflationBudget,
  iworkPackage,
  readZipDirectory,
  readZipEntry,
} from "./zip";
import type { ZipEntry } from "./zip";

/** Collects text up to a limit, and remembers that it had to stop. */
class TextSink {
  readonly #limit: number;
  readonly #parts: string[] = [];
  #length = 0;
  truncated = false;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** How much more it will take, for whoever is building something big to give it. */
  get room() {
    return this.truncated ? 0 : this.#limit - this.#length;
  }

  /** Says it had to stop, for text that was cut short before it got here. */
  markTruncated() {
    this.truncated = true;
  }

  /** False once there is no room left, which is the signal to stop reading. */
  add(text: string) {
    if (this.truncated) return false;
    const room = this.#limit - this.#length;
    if (text.length > room) {
      this.#parts.push(text.slice(0, room));
      this.#length = this.#limit;
      this.truncated = true;
      return false;
    }
    this.#parts.push(text);
    this.#length += text.length;
    return true;
  }

  result() {
    return this.#parts.join("");
  }
}

function unsupported(detail: string) {
  return new PortError(mediaFailureCodes.unsupported, detail);
}

// Plain text -----------------------------------------------------------------

function decodeText(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes);
  }
  const unicode = new TextDecoder("utf-8", { fatal: true });
  try {
    // A byte order mark is dropped by default, and a wrong byte is a real error.
    return unicode.decode(bytes);
  } catch {
    // Not Unicode throughout. Nearly everything old that is still around is Windows-1252, and an
    // export stitched from two systems is both: each line is read in the one it is written in, so
    // the Unicode lines keep their accents rather than turning to "Ã©" (decision FIO2).
    const old = new TextDecoder("windows-1252");
    const lines: string[] = [];
    let start =
      bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (start <= bytes.length) {
      const found = bytes.indexOf(0x0a, start);
      const end = found === -1 ? bytes.length : found;
      const line = bytes.subarray(start, end);
      try {
        lines.push(unicode.decode(line));
      } catch {
        lines.push(old.decode(line));
      }
      start = end + 1;
    }
    return lines.join("\n");
  }
}

// HTML -----------------------------------------------------------------------

const htmlSkipped: ReadonlySet<string> = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "object",
]);
const htmlBlocks: ReadonlySet<string> = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "title",
  "tr",
  "ul",
]);

async function htmlText(markup: string, sink: TextSink, budget: ReadBudget) {
  await walkMarkup(
    markup,
    {
      text: (raw) => {
        const text = decodeEntities(raw).replaceAll(/[ \t\r\n]+/gu, " ");
        return text === " " ? true : sink.add(text);
      },
      open: (name) => {
        if (name === "td" || name === "th") return sink.add("\t");
        return htmlBlocks.has(name) ? sink.add("\n") : true;
      },
      close: (name) => (htmlBlocks.has(name) ? sink.add("\n") : true),
    },
    budget,
    { lowerCaseNames: true, skipContents: htmlSkipped }
  );
}

// Word -----------------------------------------------------------------------

async function wordText(markup: string, sink: TextSink, budget: ReadBudget) {
  let inText = false;
  let cellDepth = 0;
  await walkMarkup(
    markup,
    {
      open: (name, _attributes, selfClosing) => {
        if (name === "t" && !selfClosing) inText = true;
        else if (name === "tc" && !selfClosing) cellDepth += 1;
        else if (name === "tab") return sink.add("\t");
        else if (name === "br" || name === "cr") return sink.add("\n");
        return true;
      },
      close: (name) => {
        if (name === "t") inText = false;
        else if (name === "tr") return sink.add("\n");
        // A paragraph inside a table cell should not break the row it sits in.
        else if (name === "p") return sink.add(cellDepth > 0 ? " " : "\n");
        else if (name === "tc") {
          cellDepth -= 1;
          return sink.add("\t");
        }
        return true;
      },
      text: (raw) => (inText ? sink.add(decodeEntities(raw)) : true),
    },
    budget
  );
}

// Excel ----------------------------------------------------------------------

/** The number formats that mean a date, among Excel's built-in ids. */
function isBuiltInDateFormat(id: number) {
  return (id >= 14 && id <= 22) || (id >= 45 && id <= 47);
}

/** A format string means a date when it has date letters outside its quoted parts. */
function isDateFormatCode(code: string) {
  const bare = code
    .replaceAll(/"[^"]*"/gu, "")
    .replaceAll(/\\./gu, "")
    .replaceAll(/\[[^\]]*\]/gu, "");
  return /[ymdhs]/iu.test(bare);
}

async function sharedStringsOf(markup: string, budget: ReadBudget) {
  const strings: string[] = [];
  let current = "";
  let inText = false;
  let inPhonetic = false;
  await walkMarkup(
    markup,
    {
      open: (name, _attributes, selfClosing) => {
        if (name === "si") current = "";
        else if (name === "rPh") inPhonetic = true;
        else if (name === "t" && !selfClosing && !inPhonetic) inText = true;
      },
      close: (name) => {
        if (name === "si") strings.push(current);
        else if (name === "rPh") inPhonetic = false;
        else if (name === "t") inText = false;
      },
      text: (raw) => {
        if (inText) current += decodeEntities(raw);
      },
    },
    budget
  );
  return strings;
}

async function dateStylesOf(markup: string, budget: ReadBudget) {
  const customDates = new Set<number>();
  const styles: boolean[] = [];
  let inCellFormats = false;
  await walkMarkup(
    markup,
    {
      open: (name, attributes) => {
        if (name === "numFmt") {
          const id = Number(attributeOf(attributes, "numFmtId"));
          if (isDateFormatCode(attributeOf(attributes, "formatCode") ?? "")) {
            customDates.add(id);
          }
        } else if (name === "cellXfs") {
          inCellFormats = true;
        } else if (name === "xf" && inCellFormats) {
          const id = Number(attributeOf(attributes, "numFmtId") ?? "0");
          styles.push(isBuiltInDateFormat(id) || customDates.has(id));
        }
      },
      close: (name) => {
        if (name === "cellXfs") inCellFormats = false;
      },
    },
    budget
  );
  return styles;
}

/** Days since Excel's epoch as a date, which is what a person typed. */
function excelDate(serial: number, from1904: boolean) {
  const days = serial - (from1904 ? 24_107 : 25_569);
  const milliseconds = Math.round(days * 86_400_000);
  if (!Number.isFinite(milliseconds)) return undefined;
  const moment = new Date(milliseconds);
  if (Number.isNaN(moment.getTime())) return undefined;
  const iso = moment.toISOString();
  return iso.endsWith("T00:00:00.000Z")
    ? iso.slice(0, 10)
    : iso.slice(0, 19).replace("T", " ");
}

function columnOf(reference: string | undefined) {
  const letters = /^[A-Z]+/u.exec(reference ?? "")?.[0] ?? "";
  let column = 0;
  for (const letter of letters) {
    column = column * 26 + (letter.charCodeAt(0) - 64);
  }
  return column - 1;
}

/** The furthest a row's cells are spread out by their addresses. Beyond it, a tab each is noise. */
const maxColumnGap = 32;
/** Excel's own limit. A row claiming more was not made by anyone's spreadsheet. */
const maxCellsInRow = 16_384;

async function sheetText(
  markup: string,
  shared: readonly string[],
  dateStyles: readonly boolean[],
  from1904: boolean,
  sink: TextSink,
  budget: ReadBudget
) {
  let row: string[] = [];
  /** A shared string is one reference however many cells use it, until the row is joined. */
  let rowChars = 0;
  let column = 0;
  let cellType = "";
  let cellIsDate = false;
  let reading: "value" | "inline" | undefined;
  let value = "";
  const cellText = () => {
    if (cellType === "s") return shared[Number(value)] ?? "";
    if (cellType === "b") return value === "1" ? "TRUE" : "FALSE";
    if (
      cellType === "inlineStr" ||
      cellType === "str" ||
      cellType === "e" ||
      cellType === "d"
    ) {
      return decodeEntities(value);
    }
    if (cellIsDate && value !== "") {
      return excelDate(Number(value), from1904) ?? value;
    }
    return value;
  };
  /** Past what could ever be kept, a row is what was kept of it, and reading stops. */
  const keep = (cell: string) => {
    rowChars += cell.length + 1;
    const full = row.length >= maxCellsInRow;
    if (!full) row.push(cell);
    if (!full && rowChars <= sink.room) return true;
    sink.add(row.join("\t").slice(0, sink.room));
    sink.markTruncated();
    return false;
  };
  await walkMarkup(
    markup,
    {
      open: (name, attributes, selfClosing) => {
        if (name === "row") {
          row = [];
          rowChars = 0;
          column = 0;
        } else if (name === "c") {
          const at = columnOf(attributeOf(attributes, "r"));
          if (
            at > column &&
            at - column <= maxColumnGap &&
            row.length + (at - column) <= maxCellsInRow
          ) {
            rowChars += at - column;
            row.push(...Array.from({ length: at - column }, () => ""));
          }
          column = Math.max(column, at);
          cellType = attributeOf(attributes, "t") ?? "n";
          cellIsDate =
            dateStyles[Number(attributeOf(attributes, "s") ?? "0")] === true;
          value = "";
          reading = undefined;
          if (selfClosing) {
            column += 1;
            return keep("");
          }
        } else if (name === "v") {
          reading = "value";
        } else if (name === "t" && cellType === "inlineStr") {
          reading = "inline";
        }
        return true;
      },
      close: (name) => {
        if (name === "v" || name === "t") reading = undefined;
        else if (name === "c") {
          column += 1;
          return keep(cellText());
        } else if (name === "row" && row.some((cell) => cell !== "")) {
          return sink.add(`${row.join("\t").trimEnd()}\n`);
        }
        return true;
      },
      text: (raw) => {
        if (reading !== undefined) value += raw;
      },
    },
    budget
  );
}

interface SheetFile {
  readonly name: string;
  readonly target: string;
}

async function sheetsOf(
  workbookXml: string,
  relationshipsXml: string,
  budget: ReadBudget
) {
  const targets = new Map<string, string>();
  await walkMarkup(
    relationshipsXml,
    {
      open: (name, attributes) => {
        if (name !== "Relationship") return;
        const id = attributeOf(attributes, "Id");
        const target = attributeOf(attributes, "Target");
        if (id && target) targets.set(id, target);
      },
    },
    budget
  );
  const sheets: SheetFile[] = [];
  let from1904 = false;
  await walkMarkup(
    workbookXml,
    {
      open: (name, attributes) => {
        if (name === "workbookPr") {
          const flag = attributeOf(attributes, "date1904");
          from1904 = flag === "1" || flag === "true";
        } else if (name === "sheet") {
          const target = targets.get(attributeOf(attributes, "id") ?? "");
          if (target) {
            sheets.push({
              name: attributeOf(attributes, "name") ?? "Sheet",
              // Relative to the workbook, unless it starts from the top of the package.
              target: target.startsWith("/") ? target.slice(1) : `xl/${target}`,
            });
          }
        }
      },
    },
    budget
  );
  return { sheets, from1904 };
}

// PowerPoint ------------------------------------------------------------------

/** Where each slide is, in the order the deck shows them, from its list and its relationships. */
async function slideTargets(
  presentationXml: string,
  relationshipsXml: string,
  budget: ReadBudget
) {
  const targets = new Map<string, string>();
  await walkMarkup(
    relationshipsXml,
    {
      open: (name, attributes) => {
        if (name !== "Relationship") return;
        const id = attributeOf(attributes, "Id");
        const target = attributeOf(attributes, "Target");
        if (id && target) targets.set(id, target);
      },
    },
    budget
  );
  const order: string[] = [];
  await walkMarkup(
    presentationXml,
    {
      open: (name, attributes) => {
        if (name !== "sldId") return;
        // `r:id` names the relationship; a bare `id` beside it is the slide's own number.
        const target = targets.get(attributeOf(attributes, "r:id") ?? "");
        if (target) {
          order.push(
            target.startsWith("/") ? target.slice(1) : `ppt/${target}`
          );
        }
      },
    },
    budget
  );
  return order;
}

/** A slide's notes, from the slide's own relationships, if it has any. */
async function notesTargetOf(
  slidePath: string,
  entries: readonly ZipEntry[],
  read: (entry: ZipEntry) => Promise<string>,
  budget: ReadBudget
) {
  const slash = slidePath.lastIndexOf("/");
  const relsPath = `${slidePath.slice(0, slash)}/_rels/${slidePath.slice(slash + 1)}.rels`;
  const rels = entryNamed(entries, relsPath);
  if (!rels) return undefined;
  let target: string | undefined;
  await walkMarkup(
    await read(rels),
    {
      open: (name, attributes) => {
        if (name !== "Relationship") return;
        if (!(attributeOf(attributes, "Type") ?? "").endsWith("/notesSlide"))
          return;
        target = attributeOf(attributes, "Target");
      },
    },
    budget
  );
  if (!target) return undefined;
  // Relative to the slide's own folder, so "../notesSlides/notesSlide1.xml" is in ppt/.
  const parts = slidePath.slice(0, slash).split("/");
  for (const part of target.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** A slide's words: each paragraph on its line, a line break kept, nothing drawn. */
async function slideText(markup: string, sink: TextSink, budget: ReadBudget) {
  let inText = false;
  await walkMarkup(
    markup,
    {
      open: (name, _attributes, selfClosing) => {
        if (name === "t" && !selfClosing) inText = true;
        else if (name === "br") return sink.add("\n");
        return true;
      },
      close: (name) => {
        if (name === "t") inText = false;
        else if (name === "p") return sink.add("\n");
        return true;
      },
      text: (raw) => (inText ? sink.add(decodeEntities(raw)) : true),
    },
    budget
  );
}

async function deckText(
  entries: readonly ZipEntry[],
  read: (entry: ZipEntry) => Promise<string>,
  presentation: ZipEntry,
  sink: TextSink,
  budget: ReadBudget
) {
  const relationships = entryNamed(entries, "ppt/_rels/presentation.xml.rels");
  if (!relationships) {
    throw unsupported("This deck has no list of its slides.");
  }
  const slides = await slideTargets(
    await read(presentation),
    await read(relationships),
    budget
  );
  /* oxlint-disable eslint/no-await-in-loop -- One slide after another, so reading can stop at the limit. */
  for (const [index, path] of slides.entries()) {
    const slide = entryNamed(entries, path);
    if (!slide || sink.truncated) continue;
    if (!sink.add(`Slide ${String(index + 1)}\n`)) break;
    await slideText(await read(slide), sink, budget);
    const notesPath = await notesTargetOf(path, entries, read, budget);
    const notes = notesPath ? entryNamed(entries, notesPath) : undefined;
    if (notes && sink.room > 0) {
      sink.add("Notes: ");
      await slideText(await read(notes), sink, budget);
    }
    sink.add("\n");
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

// Office files ---------------------------------------------------------------

function entryNamed(entries: readonly ZipEntry[], name: string) {
  return entries.find((entry) => entry.name === name);
}

/** Reads a PDF's words, as the port's own PDF check does, inside its worker and its limits. */
export type PdfWords = (
  request: CheckPdfRequest,
  ctl: Ctl
) => Promise<CheckedPdf>;

/**
 * A Keynote, Pages or Numbers file's words, from the PDF preview inside it (MOF5), read by the
 * same worker as any PDF, inside this file's inflation budget. One with no preview is refused in
 * words that say how to send it instead.
 */
async function iworkText(
  request: ExtractTextRequest,
  preview: ZipEntry | undefined,
  inflation: InflationBudget,
  sink: TextSink,
  budget: ReadBudget,
  pdfWords: PdfWords | undefined,
  ctl: Ctl
) {
  if (preview === undefined || pdfWords === undefined) {
    throw unsupported(
      "This Keynote, Pages or Numbers file has no PDF preview inside it to read. Ask them to export it as a PDF or an Office file and send that."
    );
  }
  budget.check();
  const pdf = await readZipEntry(request.bytes, preview, inflation);
  const read = await pdfWords(
    {
      bytes: new Uint8Array(pdf),
      maxMs: request.maxMs,
      maxTextChars: Math.max(1, sink.room),
    },
    ctl
  );
  sink.add(read.text.trim());
  if (read.truncated) sink.markTruncated();
}

async function officeText(
  request: ExtractTextRequest,
  sink: TextSink,
  budget: ReadBudget,
  pdfWords: PdfWords | undefined,
  ctl: Ctl
) {
  const entries = readZipDirectory(request.bytes);
  const inflation = new InflationBudget(request.maxInflatedBytes);
  const read = async (entry: ZipEntry) => {
    budget.check();
    const inflated = await readZipEntry(request.bytes, entry, inflation);
    return inflated.toString("utf8");
  };

  const iwork = request.iwork === true ? iworkPackage(entries) : undefined;
  if (iwork) {
    await iworkText(
      request,
      iwork.preview,
      inflation,
      sink,
      budget,
      pdfWords,
      ctl
    );
    return "iwork" as const;
  }

  const wordDocument = entryNamed(entries, "word/document.xml");
  if (wordDocument) {
    await wordText(await read(wordDocument), sink, budget);
    return "docx" as const;
  }

  const presentation = entryNamed(entries, "ppt/presentation.xml");
  if (presentation) {
    await deckText(entries, read, presentation, sink, budget);
    return "pptx" as const;
  }

  const workbook = entryNamed(entries, "xl/workbook.xml");
  const relationships = entryNamed(entries, "xl/_rels/workbook.xml.rels");
  if (!workbook || !relationships) {
    throw unsupported("This ZIP file is not a document that can be read here.");
  }
  const sharedEntry = entryNamed(entries, "xl/sharedStrings.xml");
  const stylesEntry = entryNamed(entries, "xl/styles.xml");
  const shared = sharedEntry
    ? await sharedStringsOf(await read(sharedEntry), budget)
    : [];
  const dateStyles = stylesEntry
    ? await dateStylesOf(await read(stylesEntry), budget)
    : [];
  const { sheets, from1904 } = await sheetsOf(
    await read(workbook),
    await read(relationships),
    budget
  );
  /* oxlint-disable eslint/no-await-in-loop -- One after the other, so reading can stop at the limit. */
  for (const sheet of sheets) {
    const entry = entryNamed(entries, sheet.target);
    if (entry && !sink.truncated) {
      sink.add(`Sheet: ${sheet.name}\n`);
      await sheetText(
        await read(entry),
        shared,
        dateStyles,
        from1904,
        sink,
        budget
      );
      sink.add("\n");
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return "xlsx" as const;
}

export async function extractDocumentText(
  request: ExtractTextRequest,
  now: () => number,
  ctl: Ctl,
  pdfWords?: PdfWords
): Promise<ExtractedText> {
  const budget = new ReadBudget(request.maxMs, now, ctl.signal);
  const sink = new TextSink(request.maxChars);
  budget.check();
  if (request.format === "text") {
    sink.add(decodeText(request.bytes));
    return { kind: "text", text: sink.result(), truncated: sink.truncated };
  }
  if (request.format === "html") {
    await htmlText(decodeText(request.bytes), sink, budget);
    return {
      kind: "html",
      text: sink.result().replaceAll(/\n[ \t\n]*\n/gu, "\n"),
      truncated: sink.truncated,
    };
  }
  const kind = await officeText(request, sink, budget, pdfWords, ctl);
  return { kind, text: sink.result(), truncated: sink.truncated };
}

// Made files: what could run or reach out (decision HX16) --------------------

/**
 * Which reader a made file goes to, from its first bytes: a zip, a PDF, an SVG, a web page, or
 * none of these. The caller has already said what the file is; this only routes it.
 */
function familyOf(bytes: Uint8Array): "zip" | "pdf" | "svg" | "html" | "other" {
  if (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05)
  ) {
    return "zip";
  }
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, 1024))
    .replace(/^\uFEFF/u, "")
    .trimStart()
    .toLowerCase();
  if (head.startsWith("%pdf-")) return "pdf";
  if (
    /^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!doctype svg[^>]*>\s*)?<svg[\s>]/u.test(
      head
    )
  ) {
    return "svg";
  }
  if (
    /^(?:<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]|<script[\s>])/u.test(
      head
    )
  ) {
    return "html";
  }
  return "other";
}

/** What one read of a made file found, gathered as it goes. */
class Findings {
  readonly active = new Set<ActiveContentCode>();
  readonly formulas: InspectedFormula[] = [];
  readonly sheets: string[] = [];
  readonly names: string[] = [];
  readonly links: string[] = [];
  readonly entries: { name: string; bytes: number; head?: Uint8Array }[] = [];

  add(code: ActiveContentCode) {
    this.active.add(code);
  }

  link(target: string) {
    if (this.links.length < 500) this.links.push(target);
  }

  merge(other: FileInspection) {
    for (const code of other.active) this.active.add(code);
    for (const target of other.links) this.link(target);
  }

  result(format: FileInspection["format"]): FileInspection {
    return {
      format,
      active: [...this.active],
      formulas: this.formulas,
      sheets: this.sheets,
      names: this.names,
      links: this.links,
      entries: this.entries,
    };
  }
}

/** The most formulas one workbook is read for. Past it, nothing can be vouched for. */
const maxFormulas = 200_000;

/**
 * Word fields that only show something about the document itself. Any other field, which includes
 * one that pulls in another file (INCLUDETEXT, INCLUDEPICTURE, LINK), runs a program (DDE) or a
 * macro (MACROBUTTON), is refused.
 */
const quietFields: ReadonlySet<string> = new Set([
  "=",
  "ADVANCE",
  "AUTHOR",
  "AUTONUM",
  "AUTONUMLGL",
  "AUTONUMOUT",
  "BIBLIOGRAPHY",
  "CITATION",
  "COMMENTS",
  "CREATEDATE",
  "DATE",
  "EDITTIME",
  "EQ",
  "FILENAME",
  "FORMCHECKBOX",
  "FORMDROPDOWN",
  "FORMTEXT",
  "HYPERLINK",
  "INDEX",
  "KEYWORDS",
  "LASTSAVEDBY",
  "LISTNUM",
  "NOTEREF",
  "NUMCHARS",
  "NUMPAGES",
  "NUMWORDS",
  "PAGE",
  "PAGEREF",
  "PRINTDATE",
  "QUOTE",
  "REF",
  "SAVEDATE",
  "SECTION",
  "SECTIONPAGES",
  "SEQ",
  "STYLEREF",
  "SUBJECT",
  "SYMBOL",
  "TA",
  "TC",
  "TITLE",
  "TOA",
  "TOC",
  "XE",
]);
const reachingFields: ReadonlySet<string> = new Set([
  "INCLUDETEXT",
  "INCLUDEPICTURE",
  "IMPORT",
  "LINK",
  "DATABASE",
  "RD",
]);

/** A field's code, as Word stores it, against the lists above. */
function judgeField(code: string, found: Findings) {
  const words = code.trim();
  if (words === "") return;
  const head = (/^=|^[A-Za-z]+/u.exec(words)?.[0] ?? "").toUpperCase();
  if (head === "HYPERLINK") {
    const target = /HYPERLINK\s+"([^"]*)"/iu.exec(words)?.[1];
    if (target !== undefined) found.link(target);
    return;
  }
  if (quietFields.has(head)) return;
  if (head === "DDE" || head === "DDEAUTO") found.add("launch_action");
  else if (head === "MACROBUTTON") found.add("macro");
  else if (reachingFields.has(head)) found.add("remote_reference");
  else found.add("field_code");
}

/** Stands in for a field already judged, whose result text follows. */
const judged = "\u0000";

/** Every field in a Word part: the simple ones, and the ones spread over runs between markers. */
async function wordFields(markup: string, found: Findings, budget: ReadBudget) {
  const open: string[] = [];
  let inInstruction = false;
  await walkMarkup(
    markup,
    {
      open: (name, attributes, selfClosing) => {
        if (name === "fldSimple") {
          judgeField(attributeOf(attributes, "instr") ?? "", found);
        } else if (name === "fldChar") {
          // A field is judged once: at its separator, or at its end when it has none.
          const type = attributeOf(attributes, "fldCharType");
          if (type === "begin") {
            open.push("");
          } else if (type === "separate" || type === "end") {
            const code = open.pop();
            if (code !== undefined && code !== judged) judgeField(code, found);
            if (type === "separate") open.push(judged);
          }
        } else if (name === "instrText" && !selfClosing) {
          inInstruction = true;
        }
      },
      close: (name) => {
        if (name === "instrText") inInstruction = false;
      },
      text: (raw) => {
        const last = open.length - 1;
        const current = open[last];
        if (inInstruction && current !== undefined && current !== judged) {
          open[last] = current + decodeEntities(raw);
        }
      },
    },
    budget
  );
}

/** A slide's click actions: only a jump within the deck, or a link to a page, passes. */
function judgeSlideAction(action: string | undefined, found: Findings) {
  if (action === undefined || action === "") return;
  const lower = action.toLowerCase();
  if (
    lower.startsWith("ppaction://hlinksldjump") ||
    lower.startsWith("ppaction://hlinkshowjump") ||
    lower.startsWith("ppaction://noaction") ||
    lower.startsWith("ppaction://customshow")
  ) {
    return;
  }
  if (lower.startsWith("ppaction://macro")) found.add("macro");
  else if (lower.startsWith("ppaction://ole")) found.add("ole_object");
  else found.add("launch_action");
}

async function slideActions(
  markup: string,
  found: Findings,
  budget: ReadBudget
) {
  await walkMarkup(
    markup,
    {
      open: (name, attributes) => {
        if (name === "hlinkClick" || name === "hlinkMouseOver") {
          judgeSlideAction(attributeOf(attributes, "action"), found);
        } else if (name === "oleObj") {
          found.add("ole_object");
        } else if (name === "control") {
          found.add("activex");
        }
      },
    },
    budget
  );
}

/** Every relationship a part has to something outside the file. */
async function externalTargets(
  markup: string,
  found: Findings,
  budget: ReadBudget
) {
  await walkMarkup(
    markup,
    {
      open: (name, attributes) => {
        if (name !== "Relationship") return;
        if (attributeOf(attributes, "TargetMode")?.toLowerCase() !== "external")
          return;
        const type = attributeOf(attributes, "Type") ?? "";
        const target = attributeOf(attributes, "Target") ?? "";
        // A link the person clicks is a link. Anything else outside fetches on its own.
        if (type.endsWith("/hyperlink")) found.link(target);
        else found.add("remote_reference");
      },
    },
    budget
  );
}

/** A workbook's own sheets and names, with every name's formula. */
async function workbookNames(
  markup: string,
  found: Findings,
  budget: ReadBudget
) {
  let inName: string | undefined;
  let nameText = "";
  await walkMarkup(
    markup,
    {
      open: (name, attributes, selfClosing) => {
        if (name === "sheet") {
          found.sheets.push(attributeOf(attributes, "name") ?? "Sheet");
        } else if (name === "definedName" && !selfClosing) {
          inName = attributeOf(attributes, "name") ?? "";
          nameText = "";
        }
      },
      close: (name) => {
        if (name === "definedName" && inName !== undefined) {
          // Excel's own names (print areas, filters) hold references too, and are read the same.
          found.names.push(inName.replace(/^_xlnm\./u, ""));
          found.formulas.push({
            where: `name ${inName}`,
            text: decodeEntities(nameText),
            cached: "value",
          });
          inName = undefined;
        }
      },
      text: (raw) => {
        if (inName !== undefined) nameText += raw;
      },
    },
    budget
  );
}

/** A worksheet's formulas, each with whether its last value is held, and its rules' formulas. */
async function sheetFormulas(
  sheet: string,
  markup: string,
  found: Findings,
  budget: ReadBudget
) {
  const shared = new Map<string, string>();
  let cell = "";
  let type = "";
  let inCell = false;
  let formula: { text: string; si?: string | undefined } | undefined;
  let inFormula = false;
  let inValue = false;
  let value = "";
  let rule: string | undefined;
  const push = (text: string, cached: InspectedFormula["cached"]) => {
    if (found.formulas.length >= maxFormulas) {
      found.add("unreadable");
      return;
    }
    found.formulas.push({ where: `${sheet}!${cell}`, text, cached });
  };
  await walkMarkup(
    markup,
    {
      open: (name, attributes, selfClosing) => {
        if (name === "c") {
          cell = attributeOf(attributes, "r") ?? "";
          type = attributeOf(attributes, "t") ?? "";
          inCell = !selfClosing;
          formula = undefined;
          value = "";
        } else if (name === "f" && !inCell) {
          // A rule's formula in an extension (`xm:f`): read like any other rule's.
          rule = "";
        } else if (name === "f") {
          formula = { text: "", si: attributeOf(attributes, "si") };
          inFormula = !selfClosing;
        } else if (name === "v") {
          inValue = !selfClosing;
        } else if (
          name === "formula" ||
          name === "formula1" ||
          name === "formula2"
        ) {
          rule = "";
        }
      },
      close: (name) => {
        const ruleEnds =
          name === "formula" ||
          name === "formula1" ||
          name === "formula2" ||
          (name === "f" && !inCell);
        if (ruleEnds && rule !== undefined) {
          found.formulas.push({
            where: `${sheet} rule`,
            text: decodeEntities(rule),
            cached: "value",
          });
          rule = undefined;
        } else if (name === "f") inFormula = false;
        else if (name === "v") inValue = false;
        else if (name === "c") inCell = false;
        if (name === "c" && formula !== undefined) {
          const text = decodeEntities(formula.text);
          if (formula.si !== undefined && text !== "")
            shared.set(formula.si, text);
          const written =
            text !== "" ? text : (shared.get(formula.si ?? "") ?? "");
          const cached =
            value === "" ? "none" : type === "e" ? "error" : "value";
          push(written, cached);
          formula = undefined;
        }
      },
      text: (raw) => {
        if (inFormula && formula !== undefined) formula.text += raw;
        else if (inValue) value += raw;
        else if (rule !== undefined) rule += raw;
      },
    },
    budget
  );
}

/** A pivot's source that is outside the workbook is a query, and runs when it refreshes. */
async function pivotSource(
  markup: string,
  found: Findings,
  budget: ReadBudget
) {
  await walkMarkup(
    markup,
    {
      open: (name, attributes) => {
        if (name !== "cacheSource") return;
        const type = attributeOf(attributes, "type");
        if (
          (type !== undefined && type !== "worksheet") ||
          attributeOf(attributes, "connectionId") !== undefined
        ) {
          found.add("data_connection");
        }
      },
    },
    budget
  );
}

const officeEmbeddings: ReadonlySet<string> = new Set(["xlsx", "docx", "pptx"]);

/** One Office file, part by part. A chart's own workbook inside it is read the same way, once. */
async function inspectOffice(
  bytes: Uint8Array,
  entries: readonly ZipEntry[],
  reading: Reading,
  depth: number
): Promise<FileInspection> {
  const { budget, inflation } = reading;
  const found = new Findings();
  const read = async (entry: ZipEntry) => {
    budget.check();
    return (await readZipEntry(bytes, entry, inflation)).toString("utf8");
  };
  const lowerNames = new Set(entries.map((entry) => entry.name.toLowerCase()));
  const format = lowerNames.has("word/document.xml")
    ? "docx"
    : lowerNames.has("ppt/presentation.xml")
      ? "pptx"
      : lowerNames.has("xl/workbook.xml")
        ? "xlsx"
        : "other";
  /* oxlint-disable eslint/no-await-in-loop -- Part by part, inside one budget for the whole file. */
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (entry.encrypted) found.add("encrypted");
    if (
      /(?:^|\/)vbaproject(?:signature)?\.bin$|(?:^|\/)vbadata\.xml$|^customui\/|(?:^|\/)customui\d*\.xml$/u.test(
        name
      )
    ) {
      found.add("macro");
    }
    if (/(?:^|\/)activex\//u.test(name)) found.add("activex");
    if (/(?:^|\/)externallinks\//u.test(name)) found.add("external_link");
    if (name === "xl/connections.xml" || /(?:^|\/)querytables\//u.test(name)) {
      found.add("data_connection");
    }
    if (/(?:^|\/)embeddings\//u.test(name)) {
      const extension = name.split(".").at(-1) ?? "";
      if (depth > 0 || !officeEmbeddings.has(extension)) {
        found.add("ole_object");
      } else {
        const inner = await readZipEntry(bytes, entry, inflation);
        found.merge(await inspectZipBytes(inner, reading, depth + 1));
      }
      continue;
    }
    if (name === "[content_types].xml") {
      const types = (await read(entry)).toLowerCase();
      if (/macroenabled|vbaproject/u.test(types)) found.add("macro");
      if (types.includes("activex")) found.add("activex");
      if (types.includes("oleobject")) found.add("ole_object");
    } else if (name.endsWith(".rels")) {
      await externalTargets(await read(entry), found, budget);
    } else if (
      format === "docx" &&
      /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/u.test(
        name
      )
    ) {
      await wordFields(await read(entry), found, budget);
    } else if (
      format === "pptx" &&
      /^ppt\/(?:slides|slidelayouts|slidemasters)\/[^/]+\.xml$/u.test(name)
    ) {
      await slideActions(await read(entry), found, budget);
    } else if (format === "xlsx" && name === "xl/workbook.xml") {
      await workbookNames(await read(entry), found, budget);
    } else if (
      format === "xlsx" &&
      /^xl\/pivotcache\/pivotcachedefinition\d*\.xml$/u.test(name)
    ) {
      await pivotSource(await read(entry), found, budget);
    }
  }
  if (format === "xlsx") {
    const workbook = entryNamed(entries, "xl/workbook.xml");
    const relationships = entryNamed(entries, "xl/_rels/workbook.xml.rels");
    if (workbook && relationships) {
      const { sheets } = await sheetsOf(
        await read(workbook),
        await read(relationships),
        budget
      );
      for (const sheet of sheets) {
        const entry = entryNamed(entries, sheet.target);
        if (entry)
          await sheetFormulas(sheet.name, await read(entry), found, budget);
      }
    } else {
      found.add("unreadable");
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return found.result(format);
}

/** A plain zip's own files: each one's name, and each one read as it would be on its own. */
async function inspectArchive(
  bytes: Uint8Array,
  entries: readonly ZipEntry[],
  reading: Reading
): Promise<FileInspection> {
  const { budget, inflation } = reading;
  const found = new Findings();
  /* oxlint-disable eslint/no-await-in-loop -- One entry at a time, inside one budget. */
  for (const entry of entries) {
    if (entry.name.endsWith("/")) continue;
    const parts = entry.name.split(/[\\/]/u);
    if (
      entry.name.startsWith("/") ||
      entry.name.includes("\\") ||
      /^[A-Za-z]:/u.test(entry.name) ||
      parts.some((part) => part === ".." || part === "")
    ) {
      found.add("unsafe_entry");
      continue;
    }
    if (entry.encrypted) {
      found.add("encrypted");
      continue;
    }
    const inner = await readZipEntry(bytes, entry, inflation);
    // Its first bytes too, so the verdict reads its kind as it would on its own (finding 295).
    found.entries.push({
      name: entry.name,
      bytes: inner.byteLength,
      head: inner.subarray(0, entryHeadBytes),
    });
    const family = familyOf(inner);
    if (family === "zip") {
      const extension = entry.name.toLowerCase().split(".").at(-1) ?? "";
      if (officeEmbeddings.has(extension)) {
        found.merge(await inspectZipBytes(inner, reading, 1));
      } else {
        found.add("nested_archive");
      }
    } else if (family === "pdf") {
      found.merge(await inspectPdfBytes(inner, reading));
    } else if (family === "svg") {
      found.merge(await inspectSvg(inner, budget));
    } else if (family === "html") {
      found.add("script");
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return found.result("zip");
}

async function inspectZipBytes(
  bytes: Uint8Array,
  reading: Reading,
  depth: number
): Promise<FileInspection> {
  const entries = readZipDirectory(bytes);
  const office = entries.some((entry) => entry.name === "[Content_Types].xml");
  if (office) return inspectOffice(bytes, entries, reading, depth);
  // A zip inside a zip is not opened again: one level is all a hand-back needs.
  if (depth > 0) {
    const found = new Findings();
    found.add("nested_archive");
    return found.result("zip");
  }
  return inspectArchive(bytes, entries, reading);
}

// SVG ------------------------------------------------------------------------

/** A table's own entry for a name, never one from its prototype. */
function codeIn(
  table: Readonly<Record<string, ActiveContentCode>>,
  name: string
) {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

const svgRefused = {
  script: "script",
  foreignobject: "foreign_object",
  iframe: "foreign_object",
  embed: "foreign_object",
  object: "foreign_object",
  handler: "script",
  listener: "event_handler",
  set: "event_handler",
} as const satisfies Readonly<Record<string, ActiveContentCode>>;

/** A picture an SVG may hold inside itself: one of ours, drawn from its own bytes. */
const embeddedPicture = /^data:image\/(?:png|jpeg|gif|webp);base64,/iu;

function styleReaches(css: string) {
  return (
    /@import|url\(\s*["']?(?!#)/iu.test(css) || /expression\s*\(/iu.test(css)
  );
}

async function inspectSvg(
  bytes: Uint8Array,
  budget: ReadBudget
): Promise<FileInspection> {
  const found = new Findings();
  const markup = decodeText(bytes);
  // A document type of its own can define entities that reach outside: nothing here resolves one,
  // and whatever opens it next might.
  if (/<!ENTITY/iu.test(markup)) found.add("external_resource");
  let element = "";
  let inStyle = false;
  await walkMarkup(
    markup,
    {
      open: (name, attributes, selfClosing) => {
        element = name.toLowerCase();
        const refusal = codeIn(svgRefused, element);
        if (refusal !== undefined) found.add(refusal);
        if (
          element === "animate" &&
          /attributeName\s*=\s*["'](?:xlink:)?href["']/iu.test(attributes)
        ) {
          found.add("event_handler");
        }
        for (const match of attributes.matchAll(
          /(?:^|\s)([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu
        )) {
          const attribute = (match[1] ?? "").toLowerCase();
          const raw = decodeEntities(match[2] ?? match[3] ?? "").trim();
          const local = attribute.slice(attribute.lastIndexOf(":") + 1);
          if (local.startsWith("on")) found.add("event_handler");
          else if (local === "href" || local === "src") {
            if (
              !raw.startsWith("#") &&
              !(element === "image" && embeddedPicture.test(raw))
            ) {
              found.add(
                /^\s*javascript:/iu.test(raw) ? "script" : "external_resource"
              );
            }
          } else if (local === "style" && styleReaches(raw)) {
            found.add("external_resource");
          }
        }
        inStyle = element === "style" && !selfClosing;
      },
      close: (name) => {
        if (name.toLowerCase() === "style") inStyle = false;
      },
      text: (raw) => {
        if (inStyle && styleReaches(raw)) found.add("external_resource");
      },
    },
    budget,
    { lowerCaseNames: false }
  );
  return found.result("svg");
}

// PDF ------------------------------------------------------------------------

/**
 * A PDF read by the same parser that checks a PDF on its way in, for the parts that run: its
 * scripts, its attached files, its XFA form, its media, and every link its pages hold. Scripts in
 * a font program are the classic way into PDF.js, so evaluation stays off.
 */
const pdfWorkerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { pathToFileURL } = require("node:url");

const mediaTypes = new Set(["RichMedia", "Screen", "Movie", "Sound", "3D"]);

import(pathToFileURL(workerData.modulePath).href)
  .then(({ getDocumentProxy }) =>
    getDocumentProxy(workerData.bytes, {
      isEvalSupported: false,
      useSystemFonts: false,
      enableXfa: true,
      verbosity: 0,
    })
  )
  .then(async (document) => {
    const active = new Set();
    const links = [];
    const documentScripts = await document.getJSActions();
    if (documentScripts && Object.keys(documentScripts).length > 0) active.add("pdf_javascript");
    const attachments = await document.getAttachments();
    if (attachments && Object.keys(attachments).length > 0) active.add("pdf_embedded_file");
    if (document.isPureXfa || document.allXfaHtml) active.add("pdf_xfa");
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number);
      const pageScripts = await page.getJSActions();
      if (pageScripts && Object.keys(pageScripts).length > 0) active.add("pdf_javascript");
      for (const annotation of await page.getAnnotations()) {
        if (annotation.subtype === "FileAttachment" || annotation.attachment) active.add("pdf_embedded_file");
        if (mediaTypes.has(annotation.subtype)) active.add("pdf_media");
        if (annotation.actions && Object.keys(annotation.actions).length > 0) active.add("pdf_javascript");
        if (annotation.resetForm || annotation.setOCGState) active.add("pdf_unsafe_link");
        const target = annotation.unsafeUrl ?? annotation.url;
        if (typeof target === "string" && links.length < 500) links.push(target);
      }
    }
    parentPort.postMessage({ active: [...active], links, pages: document.numPages });
  })
  .catch((cause) =>
    parentPort.postMessage({
      problem: cause && cause.name === "PasswordException" ? "locked" : "damaged",
    })
  );
`;

const pdfAnswerSchema = z.object({
  active: z.array(z.string()).optional(),
  links: z.array(z.string()).optional(),
  pages: z.number().int().nonnegative().optional(),
  problem: z.enum(["locked", "damaged"]).optional(),
});

/** One file's read: its clock, what it may inflate, and the gate its parser waits at. */
interface Reading {
  readonly budget: ReadBudget;
  readonly inflation: InflationBudget;
  readonly gate: WorkerGate;
  readonly ctl: Ctl;
  readonly maxMs: number;
}

/** Names an action that runs, fetches or carries a file has, wherever an object holds one. */
const pdfActiveNames = {
  javascript: "pdf_javascript",
  js: "pdf_javascript",
  launch: "launch_action",
  gotor: "remote_reference",
  gotoe: "pdf_embedded_file",
  submitform: "remote_reference",
  importdata: "remote_reference",
  embeddedfile: "pdf_embedded_file",
  embeddedfiles: "pdf_embedded_file",
  richmedia: "pdf_media",
  movie: "pdf_media",
  sound: "pdf_media",
  rendition: "pdf_media",
  xfa: "pdf_xfa",
} as const satisfies Readonly<Record<string, ActiveContentCode>>;

/** A name as PDF writes it, `#xx` escapes and all, as the name it stands for. */
function pdfName(raw: string) {
  return raw.replaceAll(/#([0-9a-f]{2})/giu, (_whole, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
}

function scanPdfNames(text: string, found: Findings) {
  for (const match of text.matchAll(
    /\/([A-Za-z0-9#]{1,40})(?=[\s/<>[\]()%]|$)/gu
  )) {
    const code = codeIn(pdfActiveNames, pdfName(match[1] ?? "").toLowerCase());
    if (code !== undefined) found.add(code);
  }
}

/**
 * The objects of a PDF read as written, for the same names, as a second look beside the parser's:
 * the file's own text with stream contents left out, and every object stream inflated, since that
 * is where a compressed file keeps its objects. A stream that holds objects and cannot be inflated
 * is a file that cannot be vouched for.
 */
async function scanPdfObjects(
  bytes: Uint8Array,
  found: Findings,
  budget: ReadBudget
) {
  const raw = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength
  ).toString("latin1");
  if (/\/Encrypt\b/u.test(raw)) {
    found.add("encrypted");
    return;
  }
  let outside = "";
  let at = 0;
  let inflatedTotal = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One stream at a time, inside one budget. */
  for (;;) {
    budget.check();
    const start = raw.indexOf("stream", at);
    if (start === -1) {
      outside += raw.slice(at);
      break;
    }
    const isKeyword =
      raw.slice(start - 3, start) !== "end" &&
      /^stream\r?\n/u.test(raw.slice(start, start + 8));
    if (!isKeyword) {
      outside += raw.slice(at, start + 6);
      at = start + 6;
      continue;
    }
    const header = raw.lastIndexOf("obj", start);
    const dictionary = raw.slice(
      header === -1 ? Math.max(0, start - 4096) : header,
      start
    );
    outside += raw.slice(at, start);
    const dataStart = start + (raw[start + 6] === "\r" ? 8 : 7);
    const end = raw.indexOf("endstream", dataStart);
    if (end === -1) {
      found.add("unreadable");
      break;
    }
    at = end + 9;
    if (!/\/Type\s*\/ObjStm\b/u.test(dictionary)) continue;
    if (
      !/\/Filter\s*(?:\[\s*)?\/FlateDecode\s*\]?/u.test(dictionary) ||
      /\/Filter\s*\[[^\]]*\/[A-Za-z]+[^\]]*\/[A-Za-z]+/u.test(dictionary)
    ) {
      found.add("unreadable");
      continue;
    }
    try {
      const inflated = await promisify(inflate)(
        Buffer.from(raw.slice(dataStart, end), "latin1"),
        {
          maxOutputLength: 64 * 1024 * 1024,
        }
      );
      inflatedTotal += inflated.byteLength;
      if (inflatedTotal > 256 * 1024 * 1024) {
        found.add("unreadable");
        break;
      }
      scanPdfNames(inflated.toString("latin1"), found);
    } catch {
      found.add("unreadable");
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  scanPdfNames(outside, found);
}

async function inspectPdfBytes(
  bytes: Uint8Array,
  reading: Reading
): Promise<FileInspection> {
  const found = new Findings();
  await scanPdfObjects(bytes, found, reading.budget);
  if (found.active.has("encrypted")) return found.result("pdf");
  const answer = await reading
    .gate(() =>
      runInWorker({
        source: pdfWorkerSource,
        modulePath: resolvePackage("unpdf"),
        bytes,
        answer: pdfAnswerSchema,
        maxMs: Math.max(1000, reading.maxMs),
        ctl: reading.ctl,
      })
    )
    .catch((cause: unknown) => {
      if (
        cause instanceof PortError &&
        cause.code === mediaFailureCodes.timedOut
      )
        throw cause;
      return { problem: "damaged" as const };
    });
  if ("problem" in answer && answer.problem !== undefined) {
    found.add(answer.problem === "locked" ? "encrypted" : "unreadable");
    return found.result("pdf");
  }
  for (const code of answer.active ?? []) {
    const known = activeCodeOf(code);
    found.add(known ?? "unreadable");
  }
  for (const target of answer.links ?? []) found.link(target);
  return found.result("pdf");
}

/** A code the parser's worker sent, as one of ours, or undefined for anything else. */
function activeCodeOf(code: string): ActiveContentCode | undefined {
  return activeContentCodes.find((known) => known === code);
}

/**
 * What a file code made holds that could run or reach out, read in place (decision HX16). Office
 * files part by part, a PDF by its parser and by its objects as written, an SVG by its markup, a
 * zip by each file in it. A part that cannot be read is said to be unreadable, never passed over.
 * One per adapter instance, which is where its limit on parsers at once lives.
 */
export function createMadeFileInspector(
  now: () => number,
  /** The process's one count of media workers of every kind (RLY56). */
  workers: WorkerGate = createWorkerGate(mediaWorkersAtOnce)
) {
  const own = createWorkerGate(2);
  // Its own few at once, then a place in the process's count of every kind (RLY56).
  const gate: WorkerGate = (work) => own(() => workers(work));
  return async (
    request: InspectFileRequest,
    ctl: Ctl
  ): Promise<FileInspection> => {
    const budget = new ReadBudget(request.maxMs, now, ctl.signal);
    budget.check();
    const reading: Reading = {
      budget,
      inflation: new InflationBudget(request.maxInflatedBytes),
      gate,
      ctl,
      maxMs: request.maxMs,
    };
    const family = familyOf(request.bytes);
    try {
      if (family === "zip")
        return await inspectZipBytes(request.bytes, reading, 0);
      if (family === "pdf")
        return await inspectPdfBytes(request.bytes, reading);
      if (family === "svg") return await inspectSvg(request.bytes, budget);
    } catch (cause) {
      if (
        cause instanceof PortError &&
        cause.code === mediaFailureCodes.timedOut
      )
        throw cause;
      ctl.signal.throwIfAborted();
      const found = new Findings();
      found.add(
        cause instanceof PortError && cause.code === mediaFailureCodes.encrypted
          ? "encrypted"
          : "unreadable"
      );
      return found.result(
        family === "zip" ? "zip" : family === "pdf" ? "pdf" : "other"
      );
    }
    return new Findings().result("other");
  };
}
