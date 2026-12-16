/**
 * What every writer here shares: text that cannot be anything but text, whatever it says.
 */
import { z } from "zod";
import type { DocumentCell } from "@core/ports/document";

/** Characters XML 1.0 cannot hold at all. A file with one does not open. */
function withoutNonXml(text: string) {
  // oxlint-disable-next-line eslint/no-control-regex -- These are exactly what XML refuses.
  return text.replaceAll(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/gu, "");
}

export function xmlText(text: string) {
  return withoutNonXml(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Something a spreadsheet would run if it opened a CSV: a formula, or the start of one. */
const startsLikeAFormula = /^[=+\-@\t\r]/u;

const numberCell = z.number();

/** A cell from someone else's words, kept as words when a spreadsheet opens it. */
export function inertCsvCell(cell: DocumentCell) {
  if (cell === null) return "";
  const number = numberCell.safeParse(cell);
  if (number.success)
    return Number.isFinite(number.data) ? String(number.data) : "";
  const words = String(cell);
  const text = startsLikeAFormula.test(words) ? `'${words}` : words;
  return /[",\n\r]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function cellText(cell: DocumentCell) {
  if (cell === null) return "";
  const number = numberCell.safeParse(cell);
  return number.success ? number.data.toLocaleString("en-US") : String(cell);
}
