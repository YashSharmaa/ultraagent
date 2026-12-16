/**
 * What a made file holds, said under it in the chat (QA1): its title, and for a workbook the row
 * that sums a table, with each sum under its column's own heading, or where no row sums one, the
 * headings of what it holds. Every word is the file's own, so it reads in the file's language and
 * can never say a figure the file does not hold. A row is a sum only where its value equals the
 * sum of the values straight above it in that column, worked out here, never read from a label.
 * Pure: it reads the text the media port took out of the file, and nothing else.
 */

/** A sheet as the media port writes it: "Sheet: <name>", then its rows, cells split by tabs. */
interface SheetText {
  readonly name: string;
  readonly rows: readonly (readonly string[])[];
}

/** The most a caption holds, in characters: a phone shows this much under a file at a glance. */
const captionMost = 320;
/** The most sums one caption names, so it stays a line. */
const sumsMost = 4;
/** The most lines a caption holds: its title and three more. */
const linesMost = 4;
/** The most headings a caption names where no row sums a table. */
const headingsMost = 5;
/** How far a sum may stand from its parts and still be theirs: a cent, or float noise. */
const sumSlack = 0.005;

const sheetMark = "Sheet: ";

function sheetsOf(text: string): readonly SheetText[] {
  const sheets: { name: string; rows: string[][] }[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith(sheetMark)) {
      sheets.push({ name: line.slice(sheetMark.length).trim(), rows: [] });
      continue;
    }
    if (line.trim() === "") continue;
    if (sheets.length === 0) sheets.push({ name: "", rows: [] });
    sheets.at(-1)?.rows.push(line.split("\t").map((cell) => cell.trim()));
  }
  return sheets.filter((sheet) => sheet.rows.length > 0);
}

/** A cell's number, as a workbook keeps it (no grouping, no symbol), or undefined. */
function numberIn(cell: string | undefined) {
  if (cell === undefined || !/^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/u.test(cell)) {
    return undefined;
  }
  const value = Number(cell);
  return Number.isFinite(value) ? value : undefined;
}

/** A cell that names something: words, not a number and not empty. */
const isWords = (cell: string | undefined) =>
  cell !== undefined && cell !== "" && numberIn(cell) === undefined;

/**
 * The values straight above a cell in its column, up to the first that is not one, or to a row
 * that already sums the block above it: a second block's sum starts after the first's.
 */
function runAbove(
  rows: readonly (readonly string[])[],
  at: number,
  column: number,
  sumsAt: ReadonlySet<number>
) {
  let top = at;
  const values: number[] = [];
  while (top > 0 && !sumsAt.has(top - 1)) {
    const value = numberIn(rows[top - 1]?.[column]);
    if (value === undefined) break;
    values.push(value);
    top -= 1;
  }
  return { values, top };
}

interface SumRow {
  readonly at: number;
  readonly label: string | undefined;
  readonly sums: readonly {
    readonly heading: string | undefined;
    readonly value: number;
  }[];
}

/**
 * The rows of a sheet that sum the block above them: in more than half the columns where it stands
 * under two or more numbers, its value is their sum. One such column alone counts only where the
 * sum closes it, with no number straight under it: a lone match among a list's rows is chance.
 */
function sumRowsOf(rows: readonly (readonly string[])[]): readonly SumRow[] {
  const found: SumRow[] = [];
  const sumsAt = new Set<number>();
  rows.forEach((row, at) => {
    let eligible = 0;
    let closes = true;
    const sums: { heading: string | undefined; value: number }[] = [];
    row.forEach((cell, column) => {
      const value = numberIn(cell);
      // A zero under zeros sums them too, and says nothing: it neither counts for nor against.
      if (value === undefined || value === 0) return;
      const { values, top } = runAbove(rows, at, column, sumsAt);
      if (values.length < 2) return;
      eligible += 1;
      const total = values.reduce((sum, one) => sum + one, 0);
      if (
        Math.abs(total - value) > Math.max(sumSlack, Math.abs(value) * 1e-9)
      ) {
        return;
      }
      if (numberIn(rows[at + 1]?.[column]) !== undefined) closes = false;
      // The column's heading: the nearest words above its numbers.
      let heading: string | undefined;
      for (let up = top - 1; up >= 0 && heading === undefined; up -= 1) {
        const above = rows[up]?.[column];
        if (isWords(above)) heading = above;
      }
      sums.push({ heading, value });
    });
    const sure = sums.length >= 2 || (sums.length === 1 && closes);
    if (sure && sums.length * 2 > eligible) {
      sumsAt.add(at);
      found.push({ at, label: row.find((cell) => isWords(cell)), sums });
    }
  });
  return found;
}

/** The headings of the widest row of words that has numbers under it. */
function headingsOf(rows: readonly (readonly string[])[]) {
  let best: readonly string[] = [];
  rows.forEach((row, at) => {
    const words = row.filter((cell) => isWords(cell));
    const under = rows[at + 1]?.some((cell) => numberIn(cell) !== undefined);
    if (under === true && words.length >= 2 && words.length > best.length) {
      best = words;
    }
  });
  return best;
}

/** A number as a person reads it where the file was made for: grouped, at most two decimals. */
function shownNumber(value: number, locale: string) {
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
      value
    );
  } catch {
    return new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(
      value
    );
  }
}

/** A market's country as a locale for its numbers ("in" groups 1,20,000), else plain English. */
export function numberLocaleOf(market: string | undefined) {
  if (market === undefined || !/^[a-z]{2}$/u.test(market)) return "en";
  const locale = `en-${market.toUpperCase()}`;
  try {
    return Intl.NumberFormat.supportedLocalesOf(locale).length > 0
      ? locale
      : "en";
  } catch {
    return "en";
  }
}

/** A sum row as a line: its label, then each sum under its column's heading. */
function sumLine(
  sumRow: SumRow,
  sheet: SheetText,
  locale: string,
  named: boolean
) {
  // Past the most a line holds, the first and the last ones: a table's grand total is its last.
  const sums =
    sumRow.sums.length <= sumsMost
      ? sumRow.sums
      : [sumRow.sums[0], ...sumRow.sums.slice(-(sumsMost - 1))].filter(
          (sum) => sum !== undefined
        );
  const parts = sums.map(({ heading, value }) =>
    heading === undefined
      ? shownNumber(value, locale)
      : `${heading} ${shownNumber(value, locale)}`
  );
  // With two sheets or more, which sheet it is goes first, so like rows read apart.
  const label =
    named && sheet.name !== ""
      ? [sheet.name, sumRow.label]
          .filter((part) => part !== undefined)
          .join(" · ")
      : sumRow.label;
  return label === undefined || label === ""
    ? parts.join(" · ")
    : `${label}: ${parts.join(" · ")}`;
}

/** A sheet's headings as a line, where it sums nothing. */
function headingsLine(sheet: SheetText, named: boolean) {
  const headings = headingsOf(sheet.rows).slice(0, headingsMost);
  if (headings.length === 0) return undefined;
  return named && sheet.name !== ""
    ? `${sheet.name}: ${headings.join(", ")}`
    : headings.join(", ");
}

/** A title from a file's name where nothing else gave one: "q3-plan.xlsx" reads "q3 plan". */
export function titleFromName(name: string) {
  return name
    .replace(/\.[A-Za-z0-9]{1,5}$/u, "")
    .replaceAll(/[-_]+/gu, " ")
    .trim();
}

/**
 * The caption a made file goes with when nothing else wrote one: its title, then for a workbook
 * up to three lines, each a row that sums a table, or where no row sums one, a sheet's headings.
 * Undefined where there is not even a title.
 */
export function madeFileCaption(input: {
  readonly title: string;
  /** What the file is, as `thumbnailKindOf` says: only a workbook's text is read for more. */
  readonly kind: "sheet" | "page" | undefined;
  /** The file's text as the media port took it out, where it could. */
  readonly text?: string | undefined;
  readonly locale: string;
}) {
  const title = input.title.replaceAll(/\s+/gu, " ").trim();
  const lines = title === "" ? [] : [title];
  if (input.kind === "sheet" && input.text !== undefined) {
    const sheets = sheetsOf(input.text);
    const named = sheets.length > 1;
    const sumLines = sheets.flatMap((sheet) =>
      sumRowsOf(sheet.rows).map((sumRow) =>
        sumLine(sumRow, sheet, input.locale, named)
      )
    );
    const more =
      sumLines.length > 0
        ? sumLines
        : sheets.flatMap((sheet) => headingsLine(sheet, named) ?? []);
    for (const line of more) {
      if (lines.length >= linesMost) break;
      if (line !== title && !lines.includes(line)) lines.push(line);
    }
  }
  const caption = lines.join("\n");
  if (caption === "") return undefined;
  return caption.length <= captionMost
    ? caption
    : `${caption.slice(0, captionMost - 1).trimEnd()}…`;
}
