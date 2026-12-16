/**
 * Reading a file back with parsers that had no part in writing it: unpdf for a PDF, fast-xml-parser
 * over the unzipped parts for Office files, and a plain reader for calendar and CSV text. Every XML
 * part is checked by a validator first, because a file that does not parse does not open. What
 * this returns is what a claim about the file is checked against.
 */
import { unzipSync, strFromU8 } from "fflate";
import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import { extractText, getDocumentProxy } from "unpdf";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { DocumentFormat, DocumentReadBack } from "@core/ports/document";
import { chartOfPart } from "./charts";
import { docxLayout, pptxLayout, xlsxLayout } from "./layout";

function broken(why: string): never {
  throw new PortError(
    "document.unreadable",
    `The file did not read back: ${why}.`
  );
}

function parts(bytes: Uint8Array) {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    broken("not a zip");
  }
  const xml = new Map<string, string>();
  for (const [name, data] of Object.entries(entries)) {
    if (!/\.(?:xml|rels)$/u.test(name)) continue;
    const text = strFromU8(data);
    try {
      SyntaxValidator.validate(text);
    } catch {
      broken(`${name} is not well-formed XML`);
    }
    xml.set(name, text);
  }
  if (!xml.has("[Content_Types].xml")) broken("no content types");
  return xml;
}

const listed: ReadonlySet<string> = new Set([
  "row",
  "c",
  "sheet",
  "Relationship",
  "si",
]);

/** Parsed fresh each time: a parser holds options and nothing worth sharing between callers. */
function parsed<T extends z.ZodType>(
  schema: T,
  xml: string | undefined,
  what: string
): z.infer<T> {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    textNodeName: "#text",
    isArray: (name: string) => listed.has(name),
    parseTagValue: false,
    trimValues: false,
  });
  const result = schema.safeParse(parser.parse(xml ?? ""));
  if (!result.success) broken(`${what} is not as a spreadsheet has it`);
  return result.data;
}

/** A text node, however the parser handed it over. */
const text = z
  .union([
    z.string(),
    z.number().transform(String),
    z
      .object({
        "#text": z.union([z.string(), z.number().transform(String)]).optional(),
      })
      .transform((node) => node["#text"] ?? ""),
  ])
  .catch("");

const relationships = z.object({
  Relationships: z
    .object({
      Relationship: z
        .array(
          z.object({
            "@Id": z.string(),
            "@Type": z.string(),
            "@Target": z.string(),
          })
        )
        .default([]),
    })
    .catch({ Relationship: [] }),
});

const workbookSchema = z.object({
  workbook: z.object({
    sheets: z.object({
      sheet: z.array(z.object({ "@name": z.string(), "@r:id": z.string() })),
    }),
  }),
});

const sharedSchema = z.object({
  sst: z
    .object({ si: z.array(z.object({ t: text.optional() })).default([]) })
    .catch({ si: [] }),
});

const cellSchema = z.object({
  "@r": z.string(),
  "@t": z.string().optional(),
  v: text.optional(),
  is: z.object({ t: text.optional() }).optional(),
});

const worksheetSchema = z.object({
  worksheet: z.object({
    sheetData: z
      .object({
        row: z
          .array(z.object({ c: z.array(cellSchema).default([]) }))
          .default([]),
      })
      .catch({ row: [] }),
  }),
});

function decodeEntities(value: string) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** Words inside `<w:t>` or `<a:t>`, a paragraph to a line, in the order they are written. */
function runsOf(xml: string, tag: "w" | "a") {
  return xml
    .split(new RegExp(`</${tag}:p>`, "u"))
    .map((paragraph) =>
      [
        ...paragraph.matchAll(
          new RegExp(`<${tag}:t(?:\\s[^>]*)?>([^<]*)</${tag}:t>`, "gu")
        ),
      ]
        .map((match) => decodeEntities(match[1] ?? ""))
        .join("")
    )
    .filter((line) => line.trim() !== "")
    .join("\n");
}

function columnIndex(ref: string) {
  const letters = /^[A-Z]+/u.exec(ref)?.[0] ?? "A";
  let index = 0;
  for (let at = 0; at < letters.length; at += 1) {
    index = index * 26 + letters.charCodeAt(at) - 64;
  }
  return index - 1;
}

function fileName(path: string) {
  return path.split("/").at(-1) ?? "";
}

function readXlsx(bytes: Uint8Array): DocumentReadBack {
  const xml = parts(bytes);
  const workbook = parsed(
    workbookSchema,
    xml.get("xl/workbook.xml"),
    "the workbook"
  );
  const links = parsed(
    relationships,
    xml.get("xl/_rels/workbook.xml.rels"),
    "the workbook's links"
  );
  const shared = parsed(
    sharedSchema,
    xml.get("xl/sharedStrings.xml") ?? "<sst/>",
    "the shared strings"
  );
  const read = workbook.workbook.sheets.sheet.map((sheet) => {
    const target = links.Relationships.Relationship.find(
      (rel) => rel["@Id"] === sheet["@r:id"]
    )?.["@Target"];
    if (target === undefined) broken(`no part for sheet ${sheet["@name"]}`);
    const path = `xl/${target.replace(/^\/?xl\//u, "")}`;
    const body = parsed(
      worksheetSchema,
      xml.get(path),
      `sheet ${sheet["@name"]}`
    );
    const rows = body.worksheet.sheetData.row.map((row) => {
      const out: string[] = [];
      for (const cell of row.c) {
        out[columnIndex(cell["@r"])] =
          cell["@t"] === "inlineStr"
            ? (cell.is?.t ?? "")
            : cell["@t"] === "s"
              ? (shared.sst.si[Number(cell.v ?? "")]?.t ?? "")
              : (cell.v ?? "");
      }
      return Array.from(out, (value: string | undefined) => value ?? "");
    });
    const sheetLinks = parsed(
      relationships,
      xml.get(`xl/worksheets/_rels/${fileName(path)}.rels`) ??
        "<Relationships/>",
      "a sheet's links"
    );
    const drawing = sheetLinks.Relationships.Relationship.find((rel) =>
      rel["@Type"].endsWith("/drawing")
    );
    const drawingLinks = drawing
      ? parsed(
          relationships,
          xml.get(`xl/drawings/_rels/${fileName(drawing["@Target"])}.rels`) ??
            "<Relationships/>",
          "a drawing's links"
        )
      : undefined;
    const chartParts = (drawingLinks?.Relationships.Relationship ?? [])
      .filter((rel) => rel["@Type"].endsWith("/chart"))
      .map((rel) => xml.get(`xl/charts/${fileName(rel["@Target"])}`))
      .filter((part) => part !== undefined);
    return {
      name: sheet["@name"],
      rows,
      charts: chartParts.length,
      path,
      // What each chart draws, from its own part: a formula's value as the file shows it (SXSY1-10).
      drawn: chartParts.flatMap((part) => chartOfPart(part) ?? []),
    };
  });
  return {
    format: "xlsx",
    // The design lint reads the cell styles in use (DLT1).
    layout: xlsxLayout(xml, read),
    sheets: read.map(({ path: _path, drawn: _drawn, ...sheet }) => sheet),
    charts: read.flatMap((sheet) => sheet.drawn),
    text: read
      .map((sheet) =>
        [`# ${sheet.name}`, ...sheet.rows.map((row) => row.join("\t"))].join(
          "\n"
        )
      )
      .join("\n\n"),
  };
}

function readDocx(bytes: Uint8Array): DocumentReadBack {
  const xml = parts(bytes);
  const body = xml.get("word/document.xml");
  if (body === undefined) broken("no document part");
  return { format: "docx", text: runsOf(body, "w"), layout: docxLayout(xml) };
}

function slideNumber(name: string) {
  return Number(/(\d+)\.xml$/u.exec(name)?.[1] ?? "0");
}

function readPptx(bytes: Uint8Array): DocumentReadBack {
  const xml = parts(bytes);
  const slides = [...xml.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
    .toSorted((a, b) => slideNumber(a) - slideNumber(b));
  if (slides.length === 0) broken("no slides");
  const layout = pptxLayout(xml, slides);
  return {
    format: "pptx",
    slides: slides.length,
    text: slides.map((name) => runsOf(xml.get(name) ?? "", "a")).join("\n\n"),
    // Every box as placed, for the design lint (DLT1).
    layout,
    // Each chart box's chart, slide by slide, as its own part draws it (SXSY1-10).
    charts:
      layout.format === "pptx"
        ? layout.slides.flatMap((slide) =>
            slide.boxes.flatMap((box) => box.chart ?? [])
          )
        : [],
  };
}

async function readPdf(bytes: Uint8Array): Promise<DocumentReadBack> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes));
  } catch {
    broken("not a PDF that opens");
  }
  const { totalPages, text: words } = await extractText(pdf, {
    mergePages: true,
  });
  return { format: "pdf", pages: totalPages, text: words };
}

function unfolded(value: string) {
  return value.replaceAll(/\r?\n[ \t]/gu, "").split(/\r?\n/u);
}

function readIcs(bytes: Uint8Array): DocumentReadBack {
  const lines = unfolded(new TextDecoder().decode(bytes));
  if (lines[0] !== "BEGIN:VCALENDAR") broken("not a calendar");
  const shown = lines
    .filter((line) =>
      /^(?:SUMMARY|DTSTART|DTEND|LOCATION|DESCRIPTION)[;:]/u.test(line)
    )
    .map((line) =>
      line
        .replaceAll(String.raw`\n`, "\n")
        .replaceAll(String.raw`\,`, ",")
        .replaceAll(String.raw`\;`, ";")
        .replaceAll(String.raw`\\`, "\\")
    );
  return {
    format: "ics",
    events: lines.filter((line) => line === "BEGIN:VEVENT").length,
    text: shown.join("\n"),
  };
}

/** A vCard value as written, its escapes undone. */
function vcardValue(raw: string) {
  return raw.replaceAll(/\\([\\;,nN])/gu, (_, char: string) =>
    char === "n" || char === "N" ? "\n" : char
  );
}

/**
 * Contact cards read line by line, with no part of the writer: each card's properties, by name,
 * their parameters dropped and escapes undone, so a reading says field for field what a phone
 * imports (decision MOF4).
 */
function readVcf(bytes: Uint8Array): DocumentReadBack {
  const lines = unfolded(new TextDecoder().decode(bytes)).filter(
    (line) => line !== ""
  );
  if (lines[0] !== "BEGIN:VCARD") broken("not a contact card");
  const shown: string[] = [];
  let cards = 0;
  let open = false;
  for (const line of lines) {
    if (line === "BEGIN:VCARD") {
      if (open) broken("a card opens inside another");
      open = true;
      cards += 1;
      continue;
    }
    if (line === "END:VCARD") {
      if (!open) broken("a card ends that never opened");
      open = false;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) broken("a line with no value");
    const name = (line.slice(0, colon).split(";")[0] ?? "").toUpperCase();
    if (name === "VERSION" || name === "PRODID") continue;
    const value = line.slice(colon + 1);
    const shownValue =
      name === "N" || name === "ADR"
        ? value
            .split(/(?<!\\);/u)
            .map(vcardValue)
            .filter((part) => part !== "")
            .join(" ")
        : vcardValue(value);
    shown.push(`${name}:${shownValue}`);
  }
  if (open) broken("a card never ends");
  return { format: "vcf", contacts: cards, text: shown.join("\n") };
}

function readCsv(bytes: Uint8Array): DocumentReadBack {
  return {
    format: "csv",
    text: new TextDecoder().decode(bytes).replace(/^﻿/u, ""),
  };
}

const readers: Readonly<
  Record<
    DocumentFormat,
    (bytes: Uint8Array) => DocumentReadBack | Promise<DocumentReadBack>
  >
> = {
  pdf: readPdf,
  docx: readDocx,
  xlsx: readXlsx,
  pptx: readPptx,
  ics: readIcs,
  csv: readCsv,
  vcf: readVcf,
};

export async function readBack(format: DocumentFormat, bytes: Uint8Array) {
  return readers[format](bytes);
}
