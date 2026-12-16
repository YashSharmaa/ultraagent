/**
 * An invoice as a PDF (wave 9, 9B; decision MO6), laid out with pdfkit and its built-in fonts from a
 * sheet whose every word and figure was decided before it came here: the seller and the title at
 * the top, the bill-to and the facts, the lines in a table with figures to the right, the totals,
 * the total in words, how to pay with a QR code drawn module by module, and the footer lines. One
 * A4 page for any invoice a chat makes. Nothing here works out a figure, and nothing on it can run.
 */
import PdfWriter from "pdfkit";
import type { InvoiceSheet } from "@core/ports/invoice";
import { drawable } from "./pdf";

const margin = 48;
const ink = "#1a1a1a";
const quiet = "#5f5f5f";
const rule = "#d0d0d0";
const band = "#f2f2f2";

export async function renderInvoicePdf(input: {
  readonly sheet: InvoiceSheet;
  readonly author: string;
  readonly createdAt: number;
}) {
  const { sheet } = input;
  let lost = 0;
  const clean = (text: string) => {
    const drawn = drawable(text);
    lost += drawn.lost;
    return drawn.text;
  };
  const doc = new PdfWriter({
    size: "A4",
    margin,
    info: {
      Title: clean(`${sheet.title} ${sheet.number}`),
      Author: clean(sheet.seller.name),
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
  const width = doc.page.width - margin * 2;
  const half = width / 2;

  // The seller on the left, the title and the facts on the right.
  const top = margin;
  doc.fillColor(ink).font("Helvetica-Bold").fontSize(15);
  doc.text(clean(sheet.seller.name), margin, top, { width: half - 10 });
  doc.font("Helvetica").fontSize(9).fillColor(quiet);
  for (const line of sheet.seller.lines) {
    doc.text(clean(line), { width: half - 10 });
  }
  const leftBottom = doc.y;
  doc.fillColor(ink).font("Helvetica-Bold").fontSize(18);
  doc.text(clean(sheet.title), margin + half, top, {
    width: half,
    align: "right",
  });
  doc.moveDown(0.3);
  doc.fontSize(9.5);
  for (const [label, value] of sheet.facts) {
    const y = doc.y;
    doc.font("Helvetica").fillColor(quiet);
    doc.text(clean(label), margin + half, y, { width: half * 0.45 });
    doc.font("Helvetica-Bold").fillColor(ink);
    doc.text(clean(value), margin + half + half * 0.45, y, {
      width: half * 0.55,
      align: "right",
    });
  }
  doc.y = Math.max(leftBottom, doc.y) + 18;

  // Bill to.
  doc.font("Helvetica").fontSize(8.5).fillColor(quiet);
  doc.text(clean(sheet.client.heading.toUpperCase()), margin, doc.y, {
    width,
    characterSpacing: 0.6,
  });
  doc.font("Helvetica-Bold").fontSize(11).fillColor(ink);
  doc.text(clean(sheet.client.name), { width });
  doc.font("Helvetica").fontSize(9).fillColor(quiet);
  for (const line of sheet.client.lines) doc.text(clean(line), { width });
  doc.moveDown(1);

  // The lines.
  const columns = sheet.columns.length;
  const descriptionShare = columns >= 5 ? 0.4 : 0.46;
  const rest = (1 - descriptionShare) / (columns - 1);
  const widths = sheet.columns.map((_, index) =>
    index === 0 ? width * descriptionShare : width * rest
  );
  const pad = 5;
  const drawRow = (cells: readonly string[], header: boolean) => {
    doc.font(header ? "Helvetica-Bold" : "Helvetica").fontSize(9.5);
    const texts = cells.map((cell) => clean(cell));
    const height =
      Math.max(
        ...texts.map((text, index) =>
          doc.heightOfString(text, { width: (widths[index] ?? 0) - pad * 2 })
        )
      ) +
      pad * 2;
    const y = doc.y;
    if (header) doc.rect(margin, y, width, height).fill(band);
    doc.fillColor(ink);
    let x = margin;
    texts.forEach((text, index) => {
      const cellWidth = widths[index] ?? 0;
      doc.text(text, x + pad, y + pad, {
        width: cellWidth - pad * 2,
        align: sheet.numeric[index] === true ? "right" : "left",
      });
      x += cellWidth;
    });
    doc
      .moveTo(margin, y + height)
      .lineTo(margin + width, y + height)
      .lineWidth(0.5)
      .strokeColor(rule)
      .stroke();
    doc.x = margin;
    doc.y = y + height;
  };
  drawRow(sheet.columns, true);
  for (const row of sheet.rows) drawRow(row, false);
  doc.moveDown(0.8);

  // The totals, to the right; the last is the total, in bold.
  const labelX = margin + width * 0.5;
  const labelWidth = width * 0.28;
  const valueWidth = width * 0.22;
  sheet.totals.forEach(([label, value], index) => {
    const last = index === sheet.totals.length - 1;
    const y = doc.y;
    if (last) {
      doc
        .moveTo(labelX, y - 2)
        .lineTo(margin + width, y - 2)
        .lineWidth(0.8)
        .strokeColor(ink)
        .stroke();
    }
    doc
      .font(last ? "Helvetica-Bold" : "Helvetica")
      .fontSize(last ? 11 : 9.5)
      .fillColor(ink);
    doc.text(clean(label), labelX, y + (last ? 2 : 0), { width: labelWidth });
    doc.text(clean(value), labelX + labelWidth, y + (last ? 2 : 0), {
      width: valueWidth,
      align: "right",
    });
    doc.y = Math.max(doc.y, y + 14);
  });
  doc.x = margin;
  if (sheet.inWords !== undefined) {
    doc.moveDown(0.6).font("Helvetica-Oblique").fontSize(9).fillColor(ink);
    doc.text(clean(sheet.inWords), margin, doc.y, { width });
  }
  doc.moveDown(1.2);

  // How to pay, with the code their UPI app scans.
  if (sheet.payment !== undefined) {
    const payTop = doc.y;
    const qr = sheet.payment.qr;
    const moduleSize =
      qr === undefined ? 0 : Math.min(2.6, 110 / (qr.size + 8));
    const qrSide = qr === undefined ? 0 : (qr.size + 8) * moduleSize;
    if (qr !== undefined) {
      doc.rect(margin, payTop, qrSide, qrSide).fill("#ffffff");
      doc.fillColor("#000000");
      qr.modules.forEach((row, y) => {
        row.forEach((dark, x) => {
          if (dark) {
            doc
              .rect(
                margin + (x + 4) * moduleSize,
                payTop + (y + 4) * moduleSize,
                moduleSize,
                moduleSize
              )
              .fill("#000000");
          }
        });
      });
    }
    const textX = margin + (qr === undefined ? 0 : qrSide + 14);
    doc.fillColor(ink).font("Helvetica-Bold").fontSize(10.5);
    doc.text(clean(sheet.payment.heading), textX, payTop + 4, {
      width: width - (textX - margin),
    });
    doc.font("Helvetica").fontSize(9.5);
    for (const line of sheet.payment.lines) {
      doc.text(clean(line), textX, doc.y, { width: width - (textX - margin) });
    }
    if (qr !== undefined) {
      doc.moveDown(0.3).font("Helvetica").fontSize(8.5).fillColor(quiet);
      doc.text(clean(qr.caption), textX, doc.y, {
        width: width - (textX - margin),
      });
    }
    doc.x = margin;
    doc.y = Math.max(doc.y, payTop + qrSide) + 14;
  }

  // The lines every such invoice carries, then whose tool made the file.
  doc.font("Helvetica").fontSize(8.5).fillColor(quiet);
  for (const line of sheet.footer)
    doc.text(clean(line), margin, doc.y, { width });
  doc.page.margins.bottom = 0;
  doc
    .fontSize(7.5)
    .text(
      clean(`Made with ${input.author}`),
      margin,
      doc.page.height - margin + 10,
      { width, lineBreak: false }
    );
  doc.end();
  await done;
  return { bytes: new Uint8Array(Buffer.concat(chunks)), lost };
}
