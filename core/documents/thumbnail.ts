/**
 * A made file's own thumbnail (GAP-50): page one of a PDF, or the top rows of a workbook, drawn as
 * a small picture of our own from the words the file holds, so a document in the chat shows what
 * it is instead of a bare icon. Telegram takes a JPEG at most 320 on its longer side, which the
 * media port makes from this drawing. Nothing in it loads anything. Pure.
 */

/** The longer side a chat's document thumbnail may have. */
export const thumbnailSide = 320;

const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** A line cut to what fits at this size. */
function fitted(text: string, most: number) {
  const flat = text.replaceAll(/\s+/gu, " ").trim();
  return flat.length <= most ? flat : `${flat.slice(0, most - 1)}…`;
}

/** Words wrapped to lines of at most `width` characters, at most `rows` of them. */
function wrapped(text: string, width: number, rows: number) {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/u).filter(Boolean)) {
      if ((line === "" ? word : `${line} ${word}`).length > width) {
        if (line !== "") lines.push(line);
        line = word.slice(0, width);
      } else line = line === "" ? word : `${line} ${word}`;
      if (lines.length >= rows) return lines;
    }
    if (line !== "") lines.push(line);
    if (lines.length >= rows) return lines;
  }
  return lines;
}

/** Page one of a PDF: a page in its proportions, its first line as a heading, then its words. */
export function pageOneSvg(text: string) {
  const width = 226;
  const height = thumbnailSide;
  const [first = "", ...rest] = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const body = wrapped(rest.join("\n"), 38, 22);
  const lines = body
    .map(
      (line, at) =>
        `<text x="16" y="${String(62 + at * 11)}" font-size="8" fill="#3a3a3a" font-family="Helvetica, Arial, sans-serif">${escaped(line)}</text>`
    )
    .join("");
  return `<svg width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}"><rect width="100%" height="100%" fill="#ffffff"/><rect x="0.5" y="0.5" width="${String(width - 1)}" height="${String(height - 1)}" fill="none" stroke="#d0d0d0"/><text x="16" y="36" font-size="12" font-weight="bold" fill="#111111" font-family="Helvetica, Arial, sans-serif">${escaped(fitted(first, 30))}</text>${lines}</svg>`;
}

/** The top rows of a sheet: a grid, its first row as the header, as many columns as fit. */
export function topRowsSvg(text: string) {
  const width = thumbnailSide;
  const height = 200;
  const rows = text
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("Sheet: "))
    .slice(0, 9)
    .map((line) => line.split("\t").slice(0, 4));
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const cell = (width - 16) / columns;
  const lines = rows
    .map((row, at) => {
      const y = 14 + at * 20;
      const header = at === 0;
      const band = header
        ? `<rect x="8" y="${String(y - 12)}" width="${String(width - 16)}" height="18" fill="#eef2f7"/>`
        : "";
      const texts = row
        .map(
          (value, column) =>
            `<text x="${String(12 + column * cell)}" y="${String(y + 1)}" font-size="9" ${header ? 'font-weight="bold" ' : ""}fill="#222222" font-family="Helvetica, Arial, sans-serif">${escaped(fitted(value, Math.floor(cell / 5.6)))}</text>`
        )
        .join("");
      return `${band}${texts}<line x1="8" y1="${String(y + 6)}" x2="${String(width - 8)}" y2="${String(y + 6)}" stroke="#e1e1e1"/>`;
    })
    .join("");
  return `<svg width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}"><rect width="100%" height="100%" fill="#ffffff"/>${lines}</svg>`;
}

/** Which drawing a made file gets, by what it is, or none. */
export function thumbnailKindOf(mediaType: string) {
  if (mediaType === "application/pdf") return "page" as const;
  if (
    mediaType ===
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return "sheet" as const;
  }
  return undefined;
}
