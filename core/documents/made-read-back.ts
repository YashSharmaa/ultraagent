/**
 * The read-back of a document a job's worker made, as `make_document` writes it on the job's record
 * for the judge (decisions RSA40, RSA41, RSA73): its name, then its words as a parser read them back
 * from the file, each line that is a heading by the file's own structure marked "# ", so the
 * delivery's check tells a heading from a statement by structure and never by a word list. A line
 * of the file's own words that starts with "#" is set apart with a backslash, so no line of a
 * worker's words can pass for a heading. Pure.
 */
import { withLinkLabels } from "../ports/document";
import type { DocumentSpec } from "../ports/document";

/** The longest read-back kept on the record, as before (RSA40). */
export const madeReadBackMostChars = 20_000;

/**
 * The last line of a read-back cut at `madeReadBackMostChars`: what follows it was never read back,
 * so the delivery counts it as unjudged, and the line that not all of it was double-checked is said.
 */
export const readBackCutLine = "[the rest of the file was not read back]";

/** A line as a person reads it: letters and digits alone, in lower case. */
function folded(text: string) {
  return withLinkLabels(text)
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The mark before a table's row in the read-back (RSA102): its cells as one line, joined by " · ",
 * so a row's label is read with its value, never as a statement of its own, and a row a check cut
 * any part of goes whole, its label with it. A line of the file's own words never starts with "#"
 * unset apart, so no line of a worker's words can pass for one.
 */
export const readBackRowMark = "#| ";

/** How a table row's cells are joined on its one line (RSA102). */
const rowJoin = " · ";

/**
 * Every line of a document that is a heading by its structure (RSA73), with how many times the file
 * holds it: its title and the byline our renderer writes under it, a heading block, a table's column
 * names, a slide's title, a column's heading and a stat's label, a chart's title, a sheet's name and
 * its header row, a CSV's header. A paragraph, a bullet, a note, a table's cell, a slide's bullet or
 * a stat's value is a statement. Counted (RSA102): a paragraph whose words are a heading's is marked
 * only as many times as the file holds that heading, so it is never lost to the judge as one (the
 * cold check of da31, E1, where a claim the judge would cut went out twice, unasked).
 */
function headingsOf(spec: DocumentSpec, createdAt: number) {
  const day = new Date(createdAt).toISOString().slice(0, 10);
  const lines: string[] = [
    spec.title,
    day,
    ...(spec.madeFor === undefined
      ? []
      : [`Made for ${spec.madeFor} · ${day}`]),
  ];
  switch (spec.format) {
    case "pdf":
    case "docx":
      for (const block of spec.blocks) {
        if (block.type === "heading") lines.push(block.text);
        if (block.type === "table") {
          lines.push(...block.columns, block.columns.join(" "));
        }
      }
      break;
    case "pptx":
      for (const slide of spec.slides) {
        lines.push(slide.title);
        for (const column of slide.columns ?? []) {
          if (column.heading !== undefined) lines.push(column.heading);
        }
        if (slide.table !== undefined) {
          lines.push(...slide.table.columns, slide.table.columns.join(" "));
        }
        if (slide.chart !== undefined) lines.push(slide.chart.title);
        if (slide.stat !== undefined) lines.push(slide.stat.label);
        for (const stat of slide.stats ?? []) lines.push(stat.label);
      }
      break;
    case "xlsx":
      for (const sheet of spec.sheets) {
        lines.push(
          `# ${sheet.name}`,
          sheet.columns.map(({ header }) => header).join(" ")
        );
        if (sheet.chart !== undefined) lines.push(sheet.chart.title);
      }
      break;
    case "csv":
      lines.push(spec.columns.join(" "));
      break;
    case "ics":
    case "vcf":
      break;
  }
  const counted = new Map<string, number>();
  for (const line of lines.map(folded)) {
    if (line !== "") counted.set(line, (counted.get(line) ?? 0) + 1);
  }
  return counted;
}

/**
 * One block of a document as it was made, which a parser may read back over several lines (RSA102):
 * a PDF wraps a paragraph, a bullet, a heading or its title at the page's width, and a table's cells
 * at their column's, a Word file reads a table a cell a line. A table's row keeps its cells.
 */
interface Block {
  readonly text: string;
  readonly row?: readonly string[] | undefined;
}

/** The blocks of a PDF, a Word file or a deck's tables, in the order the file holds them. */
function blocksOf(spec: DocumentSpec): readonly Block[] {
  const rowOf = (cells: readonly (string | number | null)[]): Block => {
    const kept = cells
      .flatMap((cell) => (cell === null ? [] : [String(cell)]))
      .filter((cell) => folded(cell) !== "");
    return kept.length > 1
      ? { text: kept.join(" "), row: kept }
      : { text: kept.join(" ") };
  };
  switch (spec.format) {
    case "pdf":
    case "docx":
      return [
        { text: spec.title },
        ...spec.blocks.flatMap((block): Block[] => {
          switch (block.type) {
            case "heading":
            case "paragraph":
            case "note":
              return [{ text: block.text }];
            case "bullets":
              return block.items.map((item) => ({ text: item }));
            case "table":
              return block.rows.map(rowOf);
          }
          return [];
        }),
      ];
    case "pptx":
      return spec.slides.flatMap((slide) =>
        (slide.table?.rows ?? []).map(rowOf)
      );
    default:
      return [];
  }
}

/** Letters and digits alone, run together: a block's words however its lines wrap or break. */
function squashed(text: string) {
  return folded(text).replaceAll(" ", "");
}

/** The letters and digits of a table's row in any order: its cells, however its columns wrap. */
function lettersInAnyOrder(text: string) {
  return text.split("").toSorted().join("");
}

/** A line of the read-back before it is written down: its words, and whether it is a table's row. */
interface ReadLine {
  readonly text: string;
  readonly row?: true;
}

/**
 * The read-back's lines with each block the file holds back on one line (RSA102): a run of lines
 * whose letters are a block's, in order (a table's row: in any order, since its columns wrap side
 * by side), becomes that block's one line, a row marked `readBackRowMark` with its cells joined.
 * So a sentence a PDF wrapped is read and judged whole, never as two halves, a row's label is read
 * with its value, and a file made again from it has its paragraphs whole. A line that is no block
 * of the file stays as read.
 */
function rejoined(
  lines: readonly string[],
  blocks: readonly Block[]
): readonly ReadLine[] {
  const open = blocks.map((block) => {
    const letters = squashed(block.text);
    return {
      block,
      letters,
      sorted: block.row === undefined ? "" : lettersInAnyOrder(letters),
      used: false,
    };
  });
  const out: ReadLine[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    let found:
      | { readonly one: (typeof open)[number]; readonly to: number }
      | undefined;
    if (squashed(line) !== "") {
      for (const one of open) {
        if (one.used || one.letters === "") continue;
        let joined = "";
        for (let to = at; to < lines.length; to += 1) {
          joined += squashed(lines[to] ?? "");
          if (joined.length < one.letters.length) continue;
          const same =
            joined.length === one.letters.length &&
            (one.block.row === undefined
              ? joined === one.letters
              : lettersInAnyOrder(joined) === one.sorted);
          if (same) found = { one, to };
          break;
        }
        if (found !== undefined) break;
      }
    }
    if (found === undefined) {
      out.push({ text: line });
      at += 1;
      continue;
    }
    found.one.used = true;
    const { row, text } = found.one.block;
    // A block on one line stays as read. One a PDF wrapped is its own words as made, which hold
    // the very letters read (a link or a word broken at the line's end whole again), after the
    // list's mark the file drew before it.
    const marker = /^\s*[•·▪◦‣∙*-]\s+/u.exec(line)?.[0].trim();
    out.push(
      row !== undefined
        ? { text: row.map(withLinkLabels).join(rowJoin), row: true }
        : found.to === at
          ? { text: line }
          : {
              text: `${marker === undefined ? "" : `${marker} `}${withLinkLabels(text)}`,
            }
    );
    at = found.to + 1;
  }
  return out;
}

/**
 * The read-back as the record keeps it (RSA73): the name, then each line, each block the file
 * holds back on one line (`rejoined`, RSA102), a heading by the file's structure marked "# " (as
 * many times as the file holds it), each table row marked `readBackRowMark`, any other line that
 * starts with "#" set apart with a backslash, cut at `madeReadBackMostChars` with `readBackCutLine`
 * after it where the file holds more.
 */
export function madeReadBackText(input: {
  readonly name: string;
  readonly text: string;
  readonly spec: DocumentSpec;
  readonly createdAt: number;
}) {
  const headings = headingsOf(input.spec, input.createdAt);
  const cut = input.text.length > madeReadBackMostChars;
  const lines = rejoined(
    input.text.slice(0, madeReadBackMostChars).split("\n"),
    blocksOf(input.spec)
  ).map((line) => {
    if (line.row === true) return `${readBackRowMark}${line.text}`;
    const key = folded(line.text);
    const left = headings.get(key) ?? 0;
    if (line.text.trim() !== "" && left > 0) {
      headings.set(key, left - 1);
      return `# ${line.text.replace(/^#\s+/u, "")}`;
    }
    return /^\s*#/u.test(line.text) ? `\\${line.text.trimStart()}` : line.text;
  });
  return [input.name, ...lines, ...(cut ? [readBackCutLine] : [])].join("\n");
}
