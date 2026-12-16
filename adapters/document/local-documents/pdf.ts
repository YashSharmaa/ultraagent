/**
 * A PDF, laid out here with pdfkit, in the theme's colours and the bundled OFL face of the
 * theme's kind (field round 1, decisions THM5 and THM10), or the built-in face of that kind when
 * the bundled ones are not on this machine. The check below still allows Western European text
 * only, so anything else is written as close as it can be and counted, and the caller is told: a
 * Hindi paragraph does not silently become question marks. No script, form or link that runs
 * anything goes in.
 */
import PdfWriter from "pdfkit";
import {
  densityRules,
  linkRuns,
  withLinkLabels,
  withoutListMarker,
} from "@core/ports/document";
import type { DesignDensity, DocumentBlock } from "@core/ports/document";
import { logoBox } from "./brand";
import type { DrawTheme } from "./brand";
import { builtIn, facesOf } from "./faces";
import { cellText } from "./text";

/** What WinAnsi has beyond Latin-1, which the built-in fonts can draw. */
const winAnsiExtras = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";

const spelledOut: ReadonlyMap<string, string> = new Map([
  ["₹", "Rs "],
  ["−", "-"],
  ["≈", "~"],
  ["≤", "<="],
  ["≥", ">="],
  ["→", "->"],
  ["←", "<-"],
  ["✓", "yes"],
  ["✔", "yes"],
  ["✗", "no"],
  [" ", " "],
]);

interface Drawable {
  readonly text: string;
  /** Characters these fonts cannot draw, which were written as something close or left out. */
  readonly lost: number;
}

export function drawable(text: string): Drawable {
  let lost = 0;
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (
      code === 10 ||
      (code >= 32 && code <= 126) ||
      (code >= 160 && code <= 255) ||
      winAnsiExtras.includes(char)
    ) {
      out += char;
      continue;
    }
    const named = spelledOut.get(char);
    if (named !== undefined) {
      out += named;
      continue;
    }
    const plain = char.normalize("NFKD").replaceAll(/[̀-ͯ]/gu, "");
    if (plain !== char && /^[ -~]+$/u.test(plain)) {
      out += plain;
      continue;
    }
    if (code < 32) continue;
    lost += 1;
    out += "?";
  }
  return { text: out, lost };
}

const margin = 54;
const rule = "#bfbfbf";

/**
 * A line of words where a link is its label, underlined, with its web address behind it, never the
 * markup typed out (the acceptance run's research PDF, 2026-11-26). Only an http(s) address is a
 * link, so nothing in the file runs anything. At `at` where given, else where the text stands.
 */
function drawWords(
  doc: PDFKit.PDFDocument,
  text: string,
  options: PDFKit.Mixins.TextOptions,
  at?: { readonly x: number; readonly y: number }
) {
  const runs = linkRuns(text);
  runs.forEach((run, index) => {
    const own = {
      ...options,
      continued: index < runs.length - 1,
      link: run.url ?? null,
      underline: run.url !== undefined,
    };
    if (index === 0 && at !== undefined) doc.text(run.text, at.x, at.y, own);
    else doc.text(run.text, own);
  });
}

interface Type {
  readonly body: string;
  readonly bold: string;
  readonly italic: string;
  readonly heading: string;
}

/** The theme's faces registered on this document, or the built-in ones of the same kind. */
function typeFor(doc: PDFKit.PDFDocument, theme: DrawTheme): Type {
  const bodyKind = theme.kinds.body;
  const headKind = theme.kinds.heading;
  const body = facesOf(bodyKind);
  const head = headKind === bodyKind ? body : facesOf(headKind);
  if (!body || !head) {
    return {
      body: builtIn[bodyKind].regular,
      bold: builtIn[bodyKind].bold,
      italic: builtIn[bodyKind].italic,
      heading: builtIn[headKind].bold,
    };
  }
  doc.registerFont("Body", Buffer.from(body.regular));
  doc.registerFont("Body-Bold", Buffer.from(body.bold));
  doc.registerFont("Body-Italic", Buffer.from(body.italic));
  doc.registerFont("Heading", Buffer.from(head.bold));
  return {
    body: "Body",
    bold: "Body-Bold",
    italic: "Body-Italic",
    heading: "Heading",
  };
}

interface PdfInput {
  readonly title: string;
  readonly madeFor?: string | undefined;
  readonly blocks: readonly DocumentBlock[];
  readonly author: string;
  readonly createdAt: number;
  readonly label?: string | undefined;
  readonly theme: DrawTheme;
  readonly density: DesignDensity;
}

export async function renderPdf(input: PdfInput) {
  let lost = 0;
  const clean = (text: string) => {
    const drawn = drawable(text);
    lost += drawn.lost;
    return drawn.text;
  };
  const doc = new PdfWriter({
    size: "A4",
    margin,
    bufferPages: true,
    info: {
      Title: clean(input.title),
      Author: clean(input.author),
      Creator: clean(input.author),
      CreationDate: new Date(input.createdAt),
    },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  const done = new Promise<void>((resolve, reject) => {
    doc.on("end", resolve);
    doc.on("error", reject);
  });
  const type = typeFor(doc, input.theme);
  const hex = (slot: keyof DrawTheme["colors"]) =>
    `#${input.theme.colors[slot]}`;
  const ink = hex("dk1");
  const quiet = hex("dk2");
  const bodySize = densityRules[input.density].pageBodyPt;
  const width = doc.page.width - margin * 2;
  const bottom = () => doc.page.height - margin - 18;
  const roomFor = (height: number) => {
    if (doc.y + height > bottom()) doc.addPage();
  };

  doc.fillColor(quiet).font(type.heading).fontSize(20);
  doc.text(clean(input.title), { width });
  const byline = [
    input.madeFor ? `Made for ${input.madeFor}` : undefined,
    new Date(input.createdAt).toISOString().slice(0, 10),
  ]
    .filter(Boolean)
    .join(" · ");
  doc.moveDown(0.2).font(type.body).fontSize(9.5).fillColor(quiet);
  doc.text(clean(byline), { width });
  doc.moveDown(0.8).fillColor(ink);

  for (const block of input.blocks) {
    switch (block.type) {
      case "heading": {
        const size = block.level === 1 ? 15 : block.level === 2 ? 12.5 : 11;
        roomFor(size * 3);
        // 14 pt bold is large text, so the accent (3:1 at least) carries the top level only.
        doc
          .moveDown(0.5)
          .font(type.heading)
          .fontSize(size)
          .fillColor(block.level === 1 ? hex("accent1") : quiet);
        doc.text(clean(block.text), { width });
        doc.moveDown(0.25).fillColor(ink);
        break;
      }
      case "paragraph":
        doc.font(type.body).fontSize(bodySize).fillColor(ink);
        drawWords(doc, clean(block.text), { width, lineGap: 2 });
        doc.moveDown(0.5);
        break;
      case "note":
        doc.font(type.italic).fontSize(9).fillColor(quiet);
        drawWords(doc, clean(block.text), { width, lineGap: 1 });
        doc.moveDown(0.5).fillColor(ink);
        break;
      case "bullets":
        doc.font(type.body).fontSize(bodySize).fillColor(ink);
        for (const item of block.items) {
          // The list draws the marker, so an item's own "• " is not drawn again (06's "• •").
          const text = clean(withoutListMarker(item));
          const height = doc.heightOfString(withLinkLabels(text), {
            width: width - 14,
          });
          roomFor(height);
          const top = doc.y;
          doc.text("•", margin, top, { width: 10 });
          drawWords(
            doc,
            text,
            { width: width - 14, lineGap: 2 },
            { x: margin + 14, y: top }
          );
          doc.x = margin;
          doc.moveDown(0.2);
        }
        doc.moveDown(0.4);
        break;
      case "table":
        drawTable(
          doc,
          block.columns.map(clean),
          block.rows.map((row) => row.map((cell) => clean(cellText(cell)))),
          {
            width,
            bottom,
            type,
            ink,
            fill: hex("lt2"),
          }
        );
        doc.moveDown(0.6);
        break;
    }
  }

  const range = doc.bufferedPageRange();
  const footer = clean(input.label ?? `Made by ${input.author}`);
  const logo = input.theme.logo
    ? { ...input.theme.logo, data: Buffer.from(input.theme.logo.bytes) }
    : undefined;
  for (let page = range.start; page < range.start + range.count; page += 1) {
    doc.switchToPage(page);
    // Written below the margin, a footer would otherwise start a page of its own.
    doc.page.margins.bottom = 0;
    const y = doc.page.height - margin + 6;
    doc.font(type.body).fontSize(8).fillColor(quiet);
    doc.text(footer, margin, y, { width: width - 60, lineBreak: false });
    // A team kit's logo in the top margin of every page, its own shape kept (TMK7).
    if (logo) {
      const box = logoBox(logo, { w: 110, h: 26 });
      doc.image(logo.data, margin + width - box.w, 16, {
        width: box.w,
        height: box.h,
      });
    }
    doc.text(
      `${String(page + 1)} / ${String(range.count)}`,
      margin + width - 60,
      y,
      {
        width: 60,
        align: "right",
        lineBreak: false,
      }
    );
  }
  doc.end();
  await done;
  return {
    bytes: new Uint8Array(Buffer.concat(chunks)),
    lost,
    pages: range.count,
  };
}

function drawTable(
  doc: PDFKit.PDFDocument,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  layout: {
    readonly width: number;
    readonly bottom: () => number;
    readonly type: Type;
    readonly ink: string;
    readonly fill: string;
  }
) {
  const pad = 4;
  const size = rows.length > 40 || columns.length > 6 ? 8.5 : 9.5;
  const longest = columns.map((header, index) =>
    Math.min(
      40,
      Math.max(
        header.length,
        ...rows.map((row) => (row[index] ?? "").length),
        3
      )
    )
  );
  const total = longest.reduce((sum, value) => sum + value, 0);
  const widths = longest.map((value) => (value / total) * layout.width);
  const heightOf = (cells: readonly string[], bold: boolean) => {
    doc.font(bold ? layout.type.bold : layout.type.body).fontSize(size);
    return (
      Math.max(
        ...columns.map((_, index) =>
          doc.heightOfString(cells[index] ?? "", {
            width: (widths[index] ?? 0) - pad * 2,
          })
        )
      ) +
      pad * 2
    );
  };
  const drawRow = (cells: readonly string[], bold: boolean) => {
    const height = heightOf(cells, bold);
    if (doc.y + height > layout.bottom()) {
      doc.addPage();
      if (!bold) drawRow(columns, true);
    }
    const top = doc.y;
    let x = margin;
    if (bold) doc.rect(margin, top, layout.width, height).fill(layout.fill);
    doc
      .fillColor(layout.ink)
      .font(bold ? layout.type.bold : layout.type.body)
      .fontSize(size);
    columns.forEach((_, index) => {
      const cellWidth = widths[index] ?? 0;
      doc.text(cells[index] ?? "", x + pad, top + pad, {
        width: cellWidth - pad * 2,
      });
      x += cellWidth;
    });
    doc
      .moveTo(margin, top + height)
      .lineTo(margin + layout.width, top + height)
      .lineWidth(0.5)
      .strokeColor(rule)
      .stroke();
    doc.x = margin;
    doc.y = top + height;
  };
  drawRow(columns, true);
  for (const row of rows) drawRow(row, false);
}
