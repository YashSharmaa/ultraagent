/**
 * An OCR model's tables as rows (MX17). Models write tables three ways: HTML (`<table>`, GLM-OCR),
 * OTSL tokens (`<fcel>` a filled cell, `<ecel>` an empty one, `<lcel>` and `<ucel>` and `<xcel>`
 * spans, `<nl>` a row's end; PaddleOCR-VL, after Lysak et al., arXiv 2305.03393) and Markdown pipes.
 * Each becomes plain rows, and a whole reading becomes tab-separated text the statement reader
 * already reads (`readTransactions` in `core/documents/ledger.ts`), so a scanned statement goes
 * down the same checked path as an exported one. A tab never occurs in a cell: one is a space.
 */

type Rows = string[][];

const entities: ReadonlyMap<string, string> = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&nbsp;", " "],
]);

function asRow(cells: readonly string[]) {
  return cells.join("\t");
}

function plainCell(text: string) {
  return text
    .replaceAll(/<[^>]*>/gu, " ")
    .replaceAll(
      /&(?:amp|lt|gt|quot|#39|nbsp);/gu,
      (found) => entities.get(found) ?? found
    )
    .replaceAll(/[\t\s]+/gu, " ")
    .trim();
}

function htmlRows(table: string): Rows {
  const rows: Rows = [];
  for (const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const cells: string[] = [];
    for (const cell of (row[1] ?? "").matchAll(
      /<t([dh])\b([^>]*)>([\s\S]*?)<\/t\1>/giu
    )) {
      cells.push(plainCell(cell[3] ?? ""));
      const span = Number(/colspan="?(\d+)/iu.exec(cell[2] ?? "")?.[1] ?? 1);
      for (let more = 1; more < Math.min(span, 50); more += 1) cells.push("");
    }
    rows.push(cells);
  }
  return rows;
}

function otslRows(text: string): Rows {
  return text
    .split("<nl>")
    .map((row) =>
      [...row.matchAll(/<(fcel|ecel|lcel|ucel|xcel)>([^<]*)/gu)].map(
        ([, tag, cell]) => (tag === "fcel" ? plainCell(cell ?? "") : "")
      )
    )
    .filter((row) => row.length > 0);
}

function isPipeRow(line: string) {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 1;
}

function pipeCells(line: string) {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => plainCell(cell));
}

const otslTag = /<(?:fcel|ecel|lcel|ucel|xcel|nl)>/u;

/**
 * A reading as lines, every table row as tab-separated cells, every other line as it was with
 * any markup taken off. Markdown's divider rows (`|---|`) go.
 */
export function readingAsLines(reading: string): readonly string[] {
  const out: string[] = [];
  let rest = reading;
  // HTML tables first, each replaced in place by its rows.
  rest = rest.replaceAll(
    /<table\b[\s\S]*?<\/table>/giu,
    (table) => `\n${htmlRows(table).map(asRow).join("\n")}\n`
  );
  if (otslTag.test(rest)) {
    const at = rest.search(otslTag);
    const before = rest.slice(0, at);
    const lastBreak = before.lastIndexOf("\n");
    rest = `${before.slice(0, lastBreak + 1)}${otslRows(
      rest.slice(lastBreak + 1)
    )
      .map(asRow)
      .join("\n")}`;
  }
  for (const line of rest.split("\n")) {
    if (isPipeRow(line)) {
      const cells = pipeCells(line);
      if (cells.every((cell) => /^:?-{2,}:?$/u.test(cell) || cell === "")) {
        continue;
      }
      out.push(asRow(cells));
      continue;
    }
    if (line.includes("\t")) {
      out.push(line.split("\t").map(plainCell).join("\t"));
      continue;
    }
    const plain = line
      .replaceAll(/^#{1,6}\s+/gu, "")
      .replaceAll(/\*\*|__/gu, "")
      .replaceAll(/<[^>]*>/gu, " ")
      .replaceAll(/[  ]+/gu, " ")
      .trim();
    if (plain !== "") out.push(plain);
  }
  return out;
}

/** The reading as text a delimited-file reader takes: rows of a table, tab-separated. */
export function readingAsDelimited(reading: string) {
  return readingAsLines(reading).join("\n");
}
