/**
 * The words in an Office file OneDrive keeps, read here because Graph has no export to text
 * (it converts only to PDF). A Word file's paragraphs, a workbook's first sheet as comma-separated
 * rows, and a deck's slides in the order the deck lists them. Adding words to a Word file is one
 * paragraph per line put at the end of its body, before the section settings, and nothing else in
 * the package changes.
 *
 * Only the parts named are inflated, under one budget, so a crafted file cannot unpack without
 * end. What a file says was written by whoever wrote it, and it leaves here as data.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { PortError } from "@core/ports/common";

/** The most one file may inflate to while it is read: far above any file we make. */
const inflateLimit = 64 * 1024 * 1024;

function broken(): never {
  throw new PortError(
    "connector.unreadable",
    "That file did not open as an Office file."
  );
}

/** The named parts of a package as text, and nothing else inflated. */
function partsOf(bytes: Uint8Array, wanted: (name: string) => boolean) {
  let budget = inflateLimit;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (!wanted(file.name)) return false;
        budget -= file.originalSize;
        if (budget < 0) {
          throw new PortError("connector.too_large", "That file is too large.");
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof PortError) throw error;
    broken();
  }
  return new Map(
    Object.entries(entries).map(([name, data]) => [name, strFromU8(data)])
  );
}

const entities: ReadonlyMap<string, string> = new Map([
  ["lt", "<"],
  ["gt", ">"],
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
]);

function decoded(text: string) {
  return text.replaceAll(
    /&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/giu,
    (whole, hex: string | undefined, decimal: string | undefined, named) => {
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      if (decimal !== undefined) return String.fromCodePoint(Number(decimal));
      return entities.get(String(named).toLowerCase()) ?? whole;
    }
  );
}

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function attribute(tag: string, name: string) {
  const found = new RegExp(`\\s${name}="([^"]*)"`, "u").exec(tag)?.[1];
  return found === undefined ? undefined : decoded(found);
}

/** A package's relationships part, as id to target, resolved against the part it belongs to. */
function targetsOf(rels: string | undefined, base: string) {
  const targets = new Map<string, string>();
  for (const [tag] of (rels ?? "").matchAll(/<Relationship\b[^>]*>/gu)) {
    const id = attribute(tag, "Id");
    const target = attribute(tag, "Target");
    if (id === undefined || target === undefined) continue;
    targets.set(
      id,
      target.startsWith("/") ? target.slice(1) : `${base}${target}`
    );
  }
  return targets;
}

/** The words of each paragraph in a run of XML, a tab as a tab and a break as a new line. */
function paragraphs(xml: string, prefix: "w" | "a") {
  const paragraph = new RegExp(
    `<${prefix}:p\\b[^>]*?(?:/>|>[\\s\\S]*?</${prefix}:p>)`,
    "gu"
  );
  const piece = new RegExp(
    `<${prefix}:t\\b[^>]*>([\\s\\S]*?)</${prefix}:t>|<${prefix}:tab\\b[^>]*/>|<${prefix}:br\\b[^>]*/>`,
    "gu"
  );
  return [...xml.matchAll(paragraph)].map(([whole]) =>
    [...whole.matchAll(piece)]
      .map(([tag, text]) => {
        if (text !== undefined) return decoded(text);
        return tag.startsWith(`<${prefix}:tab`) ? "\t" : "\n";
      })
      .join("")
  );
}

function wordText(bytes: Uint8Array) {
  const parts = partsOf(bytes, (name) => name === "word/document.xml");
  const document = parts.get("word/document.xml");
  if (document === undefined) broken();
  return paragraphs(document, "w").join("\n");
}

function deckText(bytes: Uint8Array) {
  const parts = partsOf(
    bytes,
    (name) =>
      name === "ppt/presentation.xml" ||
      name === "ppt/_rels/presentation.xml.rels" ||
      /^ppt\/slides\/slide\d+\.xml$/u.test(name)
  );
  const presentation = parts.get("ppt/presentation.xml");
  if (presentation === undefined) broken();
  const targets = targetsOf(
    parts.get("ppt/_rels/presentation.xml.rels"),
    "ppt/"
  );
  const order = [...presentation.matchAll(/<p:sldId\b[^>]*>/gu)]
    .map(([tag]) => targets.get(attribute(tag, "r:id") ?? ""))
    .filter((name) => name !== undefined);
  return order
    .map((name) =>
      paragraphs(parts.get(name) ?? "", "a")
        .filter((line) => line !== "")
        .join("\n")
    )
    .join("\n\n");
}

function columnOf(reference: string) {
  let column = 0;
  for (const letter of /^[A-Z]+/u.exec(reference)?.[0] ?? "A") {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }
  return column - 1;
}

function csvCell(text: string) {
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function workbookText(bytes: Uint8Array) {
  const meta = partsOf(
    bytes,
    (name) =>
      name === "xl/workbook.xml" ||
      name === "xl/_rels/workbook.xml.rels" ||
      name === "xl/sharedStrings.xml"
  );
  const workbook = meta.get("xl/workbook.xml");
  if (workbook === undefined) broken();
  const first = /<sheet\b[^>]*>/u.exec(workbook)?.[0];
  const target = targetsOf(meta.get("xl/_rels/workbook.xml.rels"), "xl/").get(
    attribute(first ?? "", "r:id") ?? ""
  );
  if (target === undefined) return "";
  const sheet = partsOf(bytes, (name) => name === target).get(target) ?? "";
  const shared = [
    ...(meta.get("xl/sharedStrings.xml") ?? "").matchAll(
      /<si>([\s\S]*?)<\/si>/gu
    ),
  ].map(([, inner]) =>
    [...(inner ?? "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gu)]
      .map(([, text]) => decoded(text ?? ""))
      .join("")
  );
  return [...sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gu)]
    .map(([, inner]) => {
      const row: string[] = [];
      for (const [, attributes, body] of (inner ?? "").matchAll(
        /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gu
      )) {
        const reference = attribute(` ${attributes ?? ""}`, "r") ?? "";
        const type = attribute(` ${attributes ?? ""}`, "t");
        const value = /<v>([\s\S]*?)<\/v>/u.exec(body ?? "")?.[1] ?? "";
        const shown =
          type === "s"
            ? (shared[Number(value)] ?? "")
            : type === "inlineStr"
              ? [...(body ?? "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gu)]
                  .map(([, text]) => decoded(text ?? ""))
                  .join("")
              : type === "b"
                ? value === "1"
                  ? "TRUE"
                  : "FALSE"
                : decoded(value);
        const column = reference === "" ? row.length : columnOf(reference);
        while (row.length < column) row.push("");
        row[column] = shown;
      }
      return row.map(csvCell).join(",");
    })
    .join("\r\n");
}

/** The words of one of the three kinds, as Drive's own export of it reads. */
export function textOfOffice(
  kind: "document" | "spreadsheet" | "presentation",
  bytes: Uint8Array
) {
  if (kind === "document") return wordText(bytes);
  if (kind === "presentation") return deckText(bytes);
  return workbookText(bytes);
}

/**
 * The same Word file with these words at the end of its body, one paragraph a line. Every other
 * part goes back byte for byte.
 */
export function wordWithText(bytes: Uint8Array, text: string) {
  // Every part goes back, so every part is inflated: under the same one budget as a read.
  let budget = inflateLimit;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        budget -= file.originalSize;
        if (budget < 0) {
          throw new PortError("connector.too_large", "That file is too large.");
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof PortError) throw error;
    broken();
  }
  const document = entries["word/document.xml"];
  if (document === undefined) broken();
  const xml = strFromU8(document);
  const added = text
    .split(/\r?\n/u)
    .map(
      (line) =>
        `<w:p><w:r><w:t xml:space="preserve">${escaped(line)}</w:t></w:r></w:p>`
    )
    .join("");
  const end = xml.lastIndexOf("</w:body>");
  if (end < 0) broken();
  // The body's own section settings stay its last child, as the format asks.
  const section = xml.lastIndexOf("<w:sectPr", end);
  const lastParagraph = xml.lastIndexOf("</w:p>", end);
  const at = section > lastParagraph ? section : end;
  entries["word/document.xml"] = strToU8(
    `${xml.slice(0, at)}${added}${xml.slice(at)}`
  );
  return zipSync(entries);
}
