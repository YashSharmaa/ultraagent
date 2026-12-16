/**
 * Changing a Word, Excel or PowerPoint file someone sent (8G, from 7F; decks, MOF3): exact words
 * replaced in a Word file or a deck's text runs, paragraphs added at the end of a Word file or of
 * a slide's body, a cell set or a row added in a workbook. The file is unzipped, only
 * the parts an edit names are changed, and it is zipped again with everything else as it came. What
 * goes in is text or a number: a cell an edit sets loses any formula it had and gets a value, and
 * nothing written can run. A Word replacement finds its words across the runs a paragraph is split
 * into, as a person sees them, and keeps the first run's look. What could not be done is said.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { PortError } from "@core/ports/common";
import type {
  DocumentEdit,
  EditableFormat,
  EditedDocument,
} from "@core/ports/document";

function broken(why: string): never {
  throw new PortError(
    "document.unreadable",
    `The file could not be changed: ${why}.`
  );
}

const encode = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const decode = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

/** Characters XML 1.0 cannot hold at all, taken out of whatever goes in. */
const unwritable = String.raw`[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]`;
const clean = (text: string) =>
  text.replaceAll(new RegExp(unwritable, "gu"), "");

// Word ------------------------------------------------------------------------------------------

/** A run's words in Word (`w`) or in a deck's DrawingML (`a`). */
const textRunOf = (tag: "w" | "a") =>
  String.raw`<${tag}:t(?:\s[^>]*)?>([^<]*)<\/${tag}:t>|<${tag}:t\s*\/>`;

/** Every exact occurrence of `find` in one paragraph replaced, across its runs. */
function replaceInParagraph(
  paragraph: string,
  find: string,
  replacement: string,
  all: boolean,
  tag: "w" | "a" = "w"
) {
  const runs = [...paragraph.matchAll(new RegExp(textRunOf(tag), "gu"))].map(
    (match) => ({
      start: match.index,
      end: match.index + match[0].length,
      text: decode(match[1] ?? ""),
    })
  );
  if (runs.length === 0) return { xml: paragraph, count: 0 };
  const full = runs.map((run) => run.text).join("");
  const hits: number[] = [];
  for (
    let at = full.indexOf(find);
    at !== -1;
    at = full.indexOf(find, at + find.length)
  ) {
    hits.push(at);
    if (!all) break;
  }
  if (hits.length === 0) return { xml: paragraph, count: 0 };
  const texts = runs.map((run) => run.text);
  // From the last, so an earlier one's positions still stand.
  for (const hit of hits.toReversed()) {
    let offset = 0;
    let placed = false;
    for (let index = 0; index < texts.length; index += 1) {
      const text = texts[index] ?? "";
      const from = offset;
      const to = offset + text.length;
      offset = to;
      const cutStart = Math.max(hit, from);
      const cutEnd = Math.min(hit + find.length, to);
      if (cutStart >= cutEnd) continue;
      const before = text.slice(0, cutStart - from);
      const after = text.slice(cutEnd - from);
      texts[index] = placed ? before + after : before + replacement + after;
      placed = true;
    }
  }
  let xml = "";
  let last = 0;
  runs.forEach((run, index) => {
    xml += paragraph.slice(last, run.start);
    const words = encode(clean(texts[index] ?? ""));
    // Only a run whose words changed is written again, so every other run stays byte for byte.
    xml +=
      texts[index] === run.text
        ? paragraph.slice(run.start, run.end)
        : tag === "w"
          ? `<w:t xml:space="preserve">${words}</w:t>`
          : `<a:t>${words}</a:t>`;
    last = run.end;
  });
  xml += paragraph.slice(last);
  return { xml, count: hits.length };
}

const paragraphs = String.raw`<w:p(?=[\s>])[\s\S]*?<\/w:p>`;

function paragraphXml(text: string, style?: string) {
  const look = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${look}<w:r><w:t xml:space="preserve">${encode(clean(text))}</w:t></w:r></w:p>`;
}

function editDocx(
  files: Record<string, Uint8Array>,
  edits: readonly DocumentEdit[]
) {
  const part = files["word/document.xml"];
  if (!part) broken("it has no document part");
  let xml = strFromU8(part);
  const results: EditedDocument["results"][number][] = [];
  for (const edit of edits) {
    if (edit.type === "replace") {
      let count = 0;
      xml = xml.replaceAll(new RegExp(paragraphs, "gu"), (paragraph) => {
        if (!edit.all && count > 0) return paragraph;
        const done = replaceInParagraph(
          paragraph,
          edit.find,
          edit.with,
          edit.all
        );
        count += done.count;
        return done.xml;
      });
      results.push(
        count > 0 ? { done: true, count } : { done: false, why: "not_found" }
      );
      continue;
    }
    if (edit.type === "append") {
      const added = edit.paragraphs
        .map((one) =>
          one.style === "heading"
            ? paragraphXml(one.text, "Heading2")
            : one.style === "bullet"
              ? paragraphXml(`• ${one.text}`)
              : paragraphXml(one.text)
        )
        .join("");
      const sectionAt = xml.lastIndexOf("<w:sectPr");
      const bodyEnd = xml.lastIndexOf("</w:body>");
      const at = sectionAt > -1 && sectionAt < bodyEnd ? sectionAt : bodyEnd;
      if (at === -1) {
        results.push({ done: false, why: "not_found" });
        continue;
      }
      xml = `${xml.slice(0, at)}${added}${xml.slice(at)}`;
      results.push({ done: true, count: edit.paragraphs.length });
      continue;
    }
    results.push({ done: false, why: "wrong_kind" });
  }
  files["word/document.xml"] = strToU8(xml);
  return results;
}

// PowerPoint ------------------------------------------------------------------------------------

/** The deck's slide parts in the order it shows them, from its own list, not the file names. */
function slideParts(files: Record<string, Uint8Array>) {
  const presentation = files["ppt/presentation.xml"];
  const links = files["ppt/_rels/presentation.xml.rels"];
  if (!presentation || !links) broken("it has no presentation");
  const linkXml = strFromU8(links);
  const targets = new Map(
    [...linkXml.matchAll(/<Relationship\b[^>]*>/gu)].flatMap((match) => {
      const id = /\bId="([^"]*)"/u.exec(match[0])?.[1];
      const target = /\bTarget="([^"]*)"/u.exec(match[0])?.[1];
      return id && target ? [[id, target] as const] : [];
    })
  );
  return [
    ...strFromU8(presentation).matchAll(/<p:sldId\b[^>]*\br:id="([^"]*)"/gu),
  ].flatMap((match) => {
    const target = targets.get(match[1] ?? "");
    if (!target) return [];
    const path = target.startsWith("/")
      ? target.slice(1)
      : `ppt/${target.replace(/^\.\//u, "")}`;
    return files[path] ? [path] : [];
  });
}

const drawingParagraphs = String.raw`<a:p(?=[\s>])[\s\S]*?<\/a:p>`;
const textBoxes = String.raw`<p:sp(?=[\s>])[\s\S]*?<\/p:sp>`;

/** A box's placeholder tag, where it is one. */
function placeholderOf(box: string) {
  return /<p:ph\b[^>]*>/u.exec(box)?.[0];
}

/** The box a slide's body text goes in: its body placeholder, else its last box of words. */
function bodyBox(slide: string) {
  const all = [...slide.matchAll(new RegExp(textBoxes, "gu"))].filter((box) =>
    box[0].includes("<p:txBody")
  );
  const body = all.find((box) => {
    const ph = placeholderOf(box[0]);
    if (ph === undefined) return false;
    const type = /\btype="([^"]*)"/u.exec(ph)?.[1];
    return type === undefined || type === "body" || type === "obj";
  });
  return (
    body ??
    all.findLast((box) => {
      const type = /\btype="([^"]*)"/u.exec(placeholderOf(box[0]) ?? "")?.[1];
      return type !== "title" && type !== "ctrTitle" && type !== "subTitle";
    })
  );
}

function drawingParagraph(
  text: string,
  style: "paragraph" | "heading" | "bullet"
) {
  const look =
    style === "heading"
      ? '<a:rPr lang="en-US" b="1" dirty="0"/>'
      : '<a:rPr lang="en-US" dirty="0"/>';
  const bullet =
    style === "bullet" ? "" : '<a:pPr marL="0" indent="0"><a:buNone/></a:pPr>';
  return `<a:p>${bullet}<a:r>${look}<a:t>${encode(clean(text))}</a:t></a:r></a:p>`;
}

function editPptx(
  files: Record<string, Uint8Array>,
  edits: readonly DocumentEdit[]
) {
  const slides = slideParts(files);
  if (slides.length === 0) broken("it has no slides");
  const results: EditedDocument["results"][number][] = [];
  for (const edit of edits) {
    if (edit.type !== "replace" && edit.type !== "append") {
      results.push({ done: false, why: "wrong_kind" });
      continue;
    }
    if (edit.slide !== undefined && edit.slide > slides.length) {
      results.push({ done: false, why: "no_such_slide" });
      continue;
    }
    if (edit.type === "replace") {
      const among =
        edit.slide === undefined ? slides : [slides[edit.slide - 1] ?? ""];
      let count = 0;
      for (const path of among) {
        const part = files[path];
        if (!part || (!edit.all && count > 0)) continue;
        const xml = strFromU8(part);
        const next = xml.replaceAll(
          new RegExp(drawingParagraphs, "gu"),
          (paragraph) => {
            if (!edit.all && count > 0) return paragraph;
            const done = replaceInParagraph(
              paragraph,
              edit.find,
              edit.with,
              edit.all,
              "a"
            );
            count += done.count;
            return done.xml;
          }
        );
        // A slide nothing changed on keeps its bytes as they came.
        if (next !== xml) files[path] = strToU8(next);
      }
      results.push(
        count > 0 ? { done: true, count } : { done: false, why: "not_found" }
      );
      continue;
    }
    const path = slides[(edit.slide ?? slides.length) - 1] ?? "";
    const part = files[path];
    const xml = part ? strFromU8(part) : "";
    const box = bodyBox(xml);
    const close = box ? box[0].lastIndexOf("</p:txBody>") : -1;
    if (!box || close === -1) {
      results.push({ done: false, why: "not_found" });
      continue;
    }
    const added = edit.paragraphs
      .map((one) => drawingParagraph(one.text, one.style))
      .join("");
    const at = box.index + close;
    files[path] = strToU8(`${xml.slice(0, at)}${added}${xml.slice(at)}`);
    results.push({ done: true, count: edit.paragraphs.length });
  }
  return results;
}

// Excel -----------------------------------------------------------------------------------------

function columnIndex(ref: string) {
  const letters = /^[A-Z]+/u.exec(ref)?.[0] ?? "A";
  let index = 0;
  for (let at = 0; at < letters.length; at += 1)
    index = index * 26 + letters.charCodeAt(at) - 64;
  return index;
}

function columnName(index: number) {
  let name = "";
  for (let left = index; left > 0; left = Math.floor((left - 1) / 26)) {
    name = String.fromCharCode(65 + ((left - 1) % 26)) + name;
  }
  return name;
}

function cellXml(
  ref: string,
  value: string | number | null,
  style: string | undefined
) {
  const look = style ? ` s="${style}"` : "";
  if (value === null || value === "") return `<c r="${ref}"${look}/>`;
  if (Number.isFinite(value)) {
    return `<c r="${ref}"${look}><v>${String(value)}</v></c>`;
  }
  return `<c r="${ref}"${look} t="inlineStr"><is><t xml:space="preserve">${encode(clean(String(value)))}</t></is></c>`;
}

/** The part a sheet is in, by its name, or the first sheet when none is named. */
function sheetPart(
  files: Record<string, Uint8Array>,
  name: string | undefined
) {
  const workbook = files["xl/workbook.xml"];
  const links = files["xl/_rels/workbook.xml.rels"];
  if (!workbook || !links) broken("it has no workbook");
  const sheets = [
    ...strFromU8(workbook).matchAll(
      /<sheet\b[^>]*\bname="([^"]*)"[^>]*\br:id="([^"]*)"/gu
    ),
  ].map((match) => ({ name: decode(match[1] ?? ""), id: match[2] ?? "" }));
  const sheet =
    name === undefined
      ? sheets[0]
      : sheets.find((one) => one.name.toLowerCase() === name.toLowerCase());
  if (!sheet) return undefined;
  const target =
    new RegExp(
      `<Relationship\\b[^>]*\\bId="${sheet.id}"[^>]*\\bTarget="([^"]*)"`,
      "u"
    ).exec(strFromU8(links))?.[1] ??
    new RegExp(
      `<Relationship\\b[^>]*\\bTarget="([^"]*)"[^>]*\\bId="${sheet.id}"`,
      "u"
    ).exec(strFromU8(links))?.[1];
  if (!target) return undefined;
  return `xl/${target.replace(/^\/?xl\//u, "")}`;
}

const rowPattern = String.raw`<row\b[^>]*\br="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)`;

function setCell(sheet: string, ref: string, value: string | number | null) {
  const rowNumber = Number(/\d+$/u.exec(ref)?.[0] ?? "0");
  const rows = [...sheet.matchAll(new RegExp(rowPattern, "gu"))];
  const row = rows.find((match) => Number(match[1]) === rowNumber);
  let hadFormula = false;
  if (!row) {
    const next = rows.find((match) => Number(match[1]) > rowNumber);
    const added = `<row r="${String(rowNumber)}">${cellXml(ref, value, undefined)}</row>`;
    if (next)
      return {
        xml: sheet.slice(0, next.index) + added + sheet.slice(next.index),
        hadFormula,
      };
    const close = sheet.lastIndexOf("</sheetData>");
    if (close === -1) {
      const empty = sheet.indexOf("<sheetData/>");
      if (empty === -1) broken("the sheet has no data");
      return {
        xml: `${sheet.slice(0, empty)}<sheetData>${added}</sheetData>${sheet.slice(empty + 12)}`,
        hadFormula,
      };
    }
    return {
      xml: sheet.slice(0, close) + added + sheet.slice(close),
      hadFormula,
    };
  }
  const rowXml = row[0];
  const opened = rowXml.endsWith("/>")
    ? `${rowXml.slice(0, -2)}></row>`
    : rowXml;
  const cells = [
    ...opened.matchAll(
      /<c\b[^>]*\br="([A-Z]+\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/gu
    ),
  ];
  const held = cells.find((match) => match[1] === ref);
  let changed: string;
  if (held) {
    const style = /\bs="(\d+)"/u.exec(held[0])?.[1];
    hadFormula = held[0].includes("<f");
    changed =
      opened.slice(0, held.index) +
      cellXml(ref, value, style) +
      opened.slice(held.index + held[0].length);
  } else {
    const after = cells.find(
      (match) => columnIndex(match[1] ?? "") > columnIndex(ref)
    );
    const at = after ? after.index : opened.lastIndexOf("</row>");
    changed =
      opened.slice(0, at) + cellXml(ref, value, undefined) + opened.slice(at);
  }
  return {
    xml:
      sheet.slice(0, row.index) +
      changed +
      sheet.slice(row.index + rowXml.length),
    hadFormula,
  };
}

function editXlsx(
  files: Record<string, Uint8Array>,
  edits: readonly DocumentEdit[]
) {
  const results: EditedDocument["results"][number][] = [];
  let formulaGone = false;
  for (const edit of edits) {
    if (edit.type !== "set" && edit.type !== "appendRow") {
      results.push({ done: false, why: "wrong_kind" });
      continue;
    }
    const path = sheetPart(files, edit.sheet);
    const part = path === undefined ? undefined : files[path];
    if (!path || !part) {
      results.push({ done: false, why: "no_such_sheet" });
      continue;
    }
    let sheet = strFromU8(part);
    if (edit.type === "set") {
      const done = setCell(sheet, edit.cell, edit.value);
      sheet = done.xml;
      formulaGone ||= done.hadFormula;
      results.push({ done: true, count: 1 });
    } else {
      const last = Math.max(
        0,
        ...[...sheet.matchAll(new RegExp(rowPattern, "gu"))].map((match) =>
          Number(match[1])
        )
      );
      const rowNumber = last + 1;
      edit.values.forEach((value, index) => {
        sheet = setCell(
          sheet,
          `${columnName(index + 1)}${String(rowNumber)}`,
          value
        ).xml;
      });
      results.push({ done: true, count: edit.values.length });
    }
    files[path] = strToU8(sheet);
  }
  // A value where a formula was leaves the workbook's list of what to recalculate out of date, and
  // Excel offers to repair a file whose list names a cell that is no longer a formula.
  if (formulaGone && files["xl/calcChain.xml"]) {
    delete files["xl/calcChain.xml"];
    for (const [path, strip] of [
      [
        "[Content_Types].xml",
        /<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/gu,
      ],
      [
        "xl/_rels/workbook.xml.rels",
        /<Relationship\b[^>]*Target="calcChain\.xml"[^>]*\/>/gu,
      ],
    ] as const) {
      const held = files[path];
      if (held) files[path] = strToU8(strFromU8(held).replaceAll(strip, ""));
    }
  }
  return results;
}

/** The same file with these edits made, and what each did. */
export function editDocument(
  format: EditableFormat,
  bytes: Uint8Array,
  edits: readonly DocumentEdit[]
): EditedDocument {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    broken("it is not a zip");
  }
  if (!files["[Content_Types].xml"]) broken("it has no content types");
  const results =
    format === "docx"
      ? editDocx(files, edits)
      : format === "pptx"
        ? editPptx(files, edits)
        : editXlsx(files, edits);
  return { format, bytes: zipSync(files, { level: 6 }), results };
}
