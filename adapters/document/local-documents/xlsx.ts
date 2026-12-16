/**
 * A spreadsheet, written here as Office Open XML and zipped with fflate. No maintained JavaScript
 * library writes an Excel chart, so this writes the few parts a workbook needs by hand: sheets of
 * plain values; a dark header with white bold words, frozen; columns as wide as what they show,
 * with long words wrapped; rows shaded by what they are (a finding by how much it matters, a check
 * that came out fine, a total); and a chart drawn from a sheet's own cells, with its colours set
 * on it, which Excel, Numbers, LibreOffice and Google Sheets all draw. A quick preview, such as
 * macOS Quick Look, shows the cells and not the chart, so the words that go with a file say where
 * the chart is.
 *
 * Every string is an inline string, so a cell that starts with `=` is that text and never runs.
 * The only formulas are a sheet's own formula columns, total row and the cells code gives a
 * formula of their own, such as a ledger's total rows (decisions MOF1 and SV4): functions
 * from the port's short list over the same sheet, each written with the value worked out here
 * beside it, so a preview shows the figure and every spreadsheet computes it again on opening.
 * Conditional formatting shades a column's numbers by a rule (negatives, past a value, top N).
 */
import { strToU8, zipSync } from "fflate";
import { z } from "zod";
import type { RowTone, SheetSpec } from "@core/ports/document";
import type { DrawTheme } from "./brand";
import { xmlText } from "./text";
import { evaluateFormula, formulaNumber, formulaText } from "./formula";
import type { FormulaValue } from "./formula";

const ns = Object.freeze({
  main: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  rel: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  pkg: "http://schemas.openxmlformats.org/package/2006/relationships",
  chart: "http://schemas.openxmlformats.org/drawingml/2006/chart",
  drawing:
    "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
});
const relType = (name: string) => `${ns.rel}/${name}`;
const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** What a cell's number looks like. Dates are written as their ISO text and read as text. */
type Format = "text" | "money" | "percent" | "number";
/** A row's shade: a port tone, or the plain yellow of a row marked with a reason. */
type Tone = RowTone | "flagged" | "none";

const formats: readonly Format[] = ["text", "money", "percent", "number"];
const toneList: readonly Tone[] = [
  "none",
  "flagged",
  "suspicious",
  "duplicate",
  "unusual",
  "check",
  "ok",
  "total",
];

/** Soft fills a printed page still reads through, and a dark header with white words on it. */
const fillOf: Readonly<Record<Tone, string | undefined>> = {
  none: undefined,
  flagged: "FFFFF2B3",
  suspicious: "FFF8D7DA",
  duplicate: "FFFFF2CC",
  unusual: "FFDDEBF7",
  check: "FFEDEDED",
  ok: "FFE2EFDA",
  total: "FFF2F2F2",
};
const gridColour = "FFD0D5DD";

/**
 * The workbook's own colours from its theme (field round 1, decision THM10): the header in the
 * theme's dark ground with its light ink on it (4.5:1 at least), and chart colours from its
 * accents, set on each series, so a reader without the Office theme draws the same. The tone
 * fills above are state colours and stay the same in every theme.
 */
interface Palette {
  readonly headerFill: string;
  readonly headerInk: string;
  readonly font: string;
  readonly series: readonly string[];
}

function paletteOf(theme: DrawTheme): Palette {
  const { colors } = theme;
  return {
    headerFill: `FF${colors.dk2}`,
    headerInk: `FF${colors.lt1}`,
    font: theme.fonts.body,
    series: [
      colors.accent1,
      colors.accent2,
      colors.accent4,
      colors.accent5,
      colors.accent6,
      colors.accent3,
      colors.dk2,
      colors.hlink,
    ],
  };
}

const numberFormatId: Readonly<Record<Format, number>> = {
  text: 0,
  money: 164,
  percent: 165,
  number: 0,
};

/** Every body style, one per format, wrap and tone, after the plain default and the header. */
function bodyStyleId(format: Format, wrap: boolean, tone: Tone) {
  return (
    2 +
    (formats.indexOf(format) * 2 + (wrap ? 1 : 0)) * toneList.length +
    toneList.indexOf(tone)
  );
}
const headerStyleId = 1;

/** The style sheet: the same for every workbook, built when one is written. */
function stylesXml(palette: Palette) {
  const toneFills = toneList.flatMap((tone) => {
    const colour = fillOf[tone];
    return colour === undefined ? [] : [[tone, colour] as const];
  });
  const fillIndex = new Map<Tone, number>(
    toneFills.map(([tone], at) => [tone, 3 + at])
  );
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    `<fill><patternFill patternType="solid"><fgColor rgb="${palette.headerFill}"/><bgColor indexed="64"/></patternFill></fill>`,
    ...toneFills.map(
      ([, colour]) =>
        `<fill><patternFill patternType="solid"><fgColor rgb="${colour}"/><bgColor indexed="64"/></patternFill></fill>`
    ),
  ];
  const side = (name: string) =>
    `<${name} style="thin"><color rgb="${gridColour}"/></${name}>`;
  const body: string[] = [];
  for (const format of formats) {
    for (const wrap of [false, true]) {
      for (const tone of toneList) {
        const fill = fillIndex.get(tone) ?? 0;
        const font = tone === "total" ? 1 : 0;
        const numFmt = numberFormatId[format];
        body.push(
          `<xf numFmtId="${String(numFmt)}" fontId="${String(font)}" fillId="${String(fill)}" borderId="1" xfId="0" applyBorder="1"${numFmt === 0 ? "" : ' applyNumberFormat="1"'}${fill === 0 ? "" : ' applyFill="1"'}${font === 0 ? "" : ' applyFont="1"'} applyAlignment="1"><alignment vertical="top"${wrap ? ' wrapText="1"' : ""}/></xf>`
        );
      }
    }
  }
  const xfs = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    `<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>`,
    ...body,
  ];
  return `${xmlHead}<styleSheet xmlns="${ns.main}">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="0.0%"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="${palette.font}"/></font><font><b/><sz val="11"/><name val="${palette.font}"/></font><font><b/><sz val="11"/><color rgb="${palette.headerInk}"/><name val="${palette.font}"/></font></fonts>
<fills count="${String(fills.length)}">${fills.join("")}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${side("left")}${side("right")}${side("top")}${side("bottom")}<diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${String(xfs.length)}">
${xfs.join("\n")}
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
<dxfs count="2"><dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf><dxf><font><color rgb="FF006100"/></font><fill><patternFill><bgColor rgb="FFC6EFCE"/></patternFill></fill></dxf></dxfs>
</styleSheet>`;
}

function columnName(index: number): string {
  let name = "";
  let rest = index + 1;
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    name = String.fromCharCode(65 + digit) + name;
    rest = Math.floor((rest - 1) / 26);
  }
  return name;
}

function quotedSheet(name: string) {
  return `'${name.replaceAll("'", "''")}'`;
}

/** Excel refuses these in a sheet's name. */
function sheetName(name: string, taken: Set<string>) {
  const base =
    name
      .replaceAll(/[[\]:*?/\\]/gu, " ")
      .trim()
      .slice(0, 31) || "Sheet";
  let candidate = base;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) {
    candidate = `${base.slice(0, 28)} ${String(n)}`;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

type Kind = SheetSpec["columns"][number]["kind"];
type Cell = string | number | null;

function formatOf(kind: Kind): Format {
  return kind === "money" || kind === "percent" || kind === "number"
    ? kind
    : "text";
}

interface LaidColumn {
  readonly header: string;
  readonly kind: Kind;
  readonly wrap: boolean;
  /** In Excel's units, about one digit wide each. */
  readonly width: number;
}

/** A formula cell: what it says, and its value as worked out here, when it could be. */
interface FormulaCell {
  readonly text: string;
  readonly value: FormulaValue | undefined;
}

interface Laid {
  readonly name: string;
  readonly columns: readonly LaidColumn[];
  readonly rows: readonly (readonly Cell[])[];
  /** Formula cells by row (from 0 among the rows) and column. */
  readonly formulas: ReadonlyMap<number, ReadonlyMap<number, FormulaCell>>;
  /** The rows that are the data, before a total row. */
  readonly dataRows: number;
  readonly highlight: SheetSpec["highlight"];
  readonly tones: ReadonlyMap<number, Tone>;
  /** A row's height in points, where its wrapped words need more than one line. */
  readonly heights: ReadonlyMap<number, number>;
  readonly headerHeight: number | undefined;
  readonly chart?: SheetSpec["chart"];
}

const numberCell = z.number();
const textCell = z.string();

/** A number in a cell, or undefined for words or nothing. */
function numberIn(value: Cell | undefined) {
  const number = numberCell.safeParse(value);
  return number.success && Number.isFinite(number.data)
    ? number.data
    : undefined;
}

function isEmpty(value: Cell | undefined) {
  return value === null || value === undefined || value === "";
}

/** How many characters a cell shows, as its format writes it. */
function shownLength(value: Cell | undefined, kind: Kind) {
  const number = numberIn(value);
  if (number !== undefined) {
    if (kind === "money") {
      return number.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).length;
    }
    if (kind === "percent") return `${(number * 100).toFixed(1)}%`.length;
    return String(number).length;
  }
  const words = textCell.safeParse(value);
  if (!words.success) return 0;
  // A block or a wide character takes about two digits' room, whatever font draws it.
  const wide = /[\u2580-\u259F\u3000-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/gu;
  return Math.max(
    ...words.data
      .split("\n")
      .map((line) => line.length + (line.match(wide)?.length ?? 0))
  );
}

/** Past this a column of words wraps, so a long reason reads in full and the sheet stays narrow. */
const wrapAt = 60;
const lineHeight = 15;

/** Lines a cell takes in a column this wide, counted a little generously so nothing is cut off. */
function linesIn(value: Cell | undefined, width: number) {
  const words = textCell.safeParse(value);
  if (!words.success) return 1;
  const perLine = Math.max(1, Math.floor(width - 2));
  return words.data
    .split("\n")
    .reduce(
      (total, line) => total + Math.max(1, Math.ceil(line.length / perLine)),
      0
    );
}

const notComputed: FormulaValue = Object.freeze({
  kind: "error",
  error: "#N/A",
});

/** A cell the spec holds, as a formula reads it. */
function asFormulaValue(value: Cell | undefined): FormulaValue {
  const number = numberIn(value);
  if (number !== undefined) return formulaNumber(number);
  const words = textCell.safeParse(value);
  return words.success && words.data !== ""
    ? formulaText(words.data)
    : { kind: "empty" };
}

/**
 * The rows with each formula column's cells and the total row worked out (decision MOF1). `{r}`
 * in a column's formula is its row's number on the sheet; the header is row 1. A formula that
 * reads another formula cell gets that cell's value, and one that reads itself gets none.
 */
function withFormulas(sheet: SheetSpec, data: readonly (readonly Cell[])[]) {
  const rows = data.map((row) => [...row]);
  const texts = new Map<number, Map<number, string>>();
  const put = (row: number, column: number, text: string) => {
    const held = texts.get(row) ?? new Map<number, string>();
    held.set(column, text.startsWith("=") ? text.slice(1) : text);
    texts.set(row, held);
  };
  sheet.columns.forEach((column, at) => {
    if (column.formula === undefined) return;
    rows.forEach((_, index) => {
      put(
        index,
        at,
        column.formula?.replaceAll("{r}", String(index + 2)) ?? ""
      );
    });
  });
  // A cell's own formula, over its column's (W25): a total row's SUM, written by code.
  for (const { row, column, formula } of sheet.cellFormulas ?? []) {
    if (row < rows.length && column < sheet.columns.length) {
      put(row, column, formula);
    }
  }
  const dataRows = rows.length;
  const totals = sheet.totals ?? [];
  if (totals.length > 0 && dataRows > 0) {
    const total: Cell[] = sheet.columns.map(() => null);
    if (!totals.includes(0)) total[0] = "Total";
    for (const column of new Set(totals)) {
      if (column >= sheet.columns.length) continue;
      const letters = columnName(column);
      put(
        dataRows,
        column,
        `SUM(${letters}2:${letters}${String(dataRows + 1)})`
      );
    }
    rows.push(total);
  }
  const values = new Map<string, FormulaValue | undefined>();
  const working = new Set<string>();
  const valueAt = (column: number, sheetRow: number): FormulaValue => {
    const index = sheetRow - 2;
    if (sheetRow === 1) return asFormulaValue(sheet.columns[column]?.header);
    const text = texts.get(index)?.get(column);
    if (text === undefined) return asFormulaValue(rows[index]?.[column]);
    const key = `${String(column)}:${String(index)}`;
    if (values.has(key)) return values.get(key) ?? notComputed;
    if (working.has(key)) return { kind: "error", error: "#REF!" };
    working.add(key);
    const value = evaluateFormula(text, valueAt, rows.length + 1);
    working.delete(key);
    values.set(key, value);
    return value ?? notComputed;
  };
  const formulas = new Map<number, Map<number, FormulaCell>>();
  for (const [index, held] of texts) {
    const cells = new Map<number, FormulaCell>();
    for (const [column, text] of held) {
      valueAt(column, index + 2);
      const value = values.get(`${String(column)}:${String(index)}`);
      cells.set(column, { text, value });
      const row = rows[index];
      if (row) {
        row[column] =
          value?.kind === "number"
            ? value.number
            : value?.kind === "text"
              ? value.text
              : null;
      }
    }
    formulas.set(index, cells);
  }
  return { rows, formulas, dataRows };
}

/**
 * The sheet as it will be written. A marked row says why in a column of its own, unless the sheet
 * has one already. A column with nothing in it is left out (a chart's column stays), widths fit
 * what the cells show, and long words wrap with the row made tall enough to show them.
 */
function laidOut(sheet: SheetSpec, name: string): Laid {
  const flagged = new Map<number, string>();
  for (const { row, reason } of sheet.flagged) {
    if (row < sheet.rows.length) {
      flagged.set(row, [flagged.get(row), reason].filter(Boolean).join(" "));
    }
  }
  const saysWhy = sheet.columns.some(({ header }) =>
    /flag|lead|why|reason/iu.test(header)
  );
  const withWhy =
    flagged.size === 0 || saysWhy
      ? { columns: sheet.columns, rows: sheet.rows }
      : {
          columns: [
            ...sheet.columns,
            { header: "Flagged because", kind: "text" as const, wrap: true },
          ],
          rows: sheet.rows.map((row, index) => [
            ...sheet.columns.map((_, at) => row[at] ?? null),
            flagged.get(index) ?? null,
          ]),
        };

  const charted = new Set(
    sheet.chart ? [sheet.chart.categoryColumn, ...sheet.chart.valueColumns] : []
  );
  // A formula names columns by their letters, so with one in the sheet no column moves.
  const lettersFixed =
    sheet.columns.some((column) => column.formula !== undefined) ||
    (sheet.totals?.length ?? 0) > 0 ||
    (sheet.cellFormulas?.length ?? 0) > 0 ||
    (sheet.highlight?.length ?? 0) > 0;
  const kept = withWhy.columns.flatMap((_, at) =>
    withWhy.rows.length === 0 ||
    lettersFixed ||
    charted.has(at) ||
    withWhy.rows.some((row) => !isEmpty(row[at]))
      ? [at]
      : []
  );
  const newIndex = new Map(kept.map((from, to) => [from, to]));
  const worked = withFormulas(
    sheet,
    withWhy.rows.map((row) => kept.map((at) => row[at] ?? null))
  );
  const rows = worked.rows;

  const columns = kept.map((at, to): LaidColumn => {
    const column = withWhy.columns[at] ?? { header: "", kind: "text" };
    const longest = Math.max(
      0,
      ...rows.slice(0, 2000).map((row) => shownLength(row[to], column.kind))
    );
    const wrap =
      formatOf(column.kind) === "text" &&
      (("wrap" in column && column.wrap === true) || longest > wrapAt);
    const content = wrap ? Math.min(longest, wrapAt) : Math.min(longest, 80);
    const header = Math.min(column.header.length, 40);
    return {
      header: column.header,
      kind: column.kind,
      wrap,
      width: Math.max(6, content + 2, header + 2),
    };
  });

  const tones = new Map<number, Tone>();
  for (const row of flagged.keys()) tones.set(row, "flagged");
  for (const { row, tone } of sheet.tones) {
    if (row < worked.dataRows) tones.set(row, tone);
  }
  if (rows.length > worked.dataRows) tones.set(worked.dataRows, "total");

  const heights = new Map<number, number>();
  rows.forEach((row, index) => {
    const lines = Math.max(
      1,
      ...columns.map((column, at) =>
        column.wrap ? linesIn(row[at], column.width) : 1
      )
    );
    if (lines > 1) heights.set(index, lines * lineHeight + 3);
  });
  const headerLines = Math.max(
    1,
    ...columns.map((column) => linesIn(column.header, column.width))
  );

  const chart = sheet.chart
    ? {
        ...sheet.chart,
        // A total row is not a bar of its own.
        lastRow: Math.min(
          sheet.chart.lastRow ?? worked.dataRows - 1,
          worked.dataRows - 1
        ),
        categoryColumn:
          newIndex.get(sheet.chart.categoryColumn) ??
          sheet.chart.categoryColumn,
        valueColumns: sheet.chart.valueColumns.map(
          (column) => newIndex.get(column) ?? column
        ),
      }
    : undefined;
  return {
    name,
    columns,
    rows,
    formulas: worked.formulas,
    dataRows: worked.dataRows,
    highlight: sheet.highlight,
    tones,
    heights,
    headerHeight: headerLines > 1 ? headerLines * lineHeight + 3 : undefined,
    chart,
  };
}

function cellXml(ref: string, value: Cell, styleId: number) {
  if (value === null || value === "")
    return styleId === 0 ? "" : `<c r="${ref}" s="${String(styleId)}"/>`;
  const number = numberIn(value);
  if (number !== undefined) {
    return `<c r="${ref}" s="${String(styleId)}"><v>${String(number)}</v></c>`;
  }
  const words = textCell.safeParse(value);
  return words.success
    ? `<c r="${ref}" s="${String(styleId)}" t="inlineStr"><is><t xml:space="preserve">${xmlText(words.data)}</t></is></c>`
    : "";
}

/** A formula cell, with the value worked out here beside it where there is one. */
function formulaCellXml(ref: string, cell: FormulaCell, styleId: number) {
  const f = `<f>${xmlText(cell.text)}</f>`;
  const at = `<c r="${ref}" s="${String(styleId)}"`;
  switch (cell.value?.kind) {
    case "number":
      return `${at}>${f}<v>${String(cell.value.number)}</v></c>`;
    case "text":
      return `${at} t="str">${f}<v>${xmlText(cell.value.text)}</v></c>`;
    case "truth":
      return `${at} t="b">${f}<v>${cell.value.truth ? "1" : "0"}</v></c>`;
    case "error":
      return `${at} t="e">${f}<v>${xmlText(cell.value.error)}</v></c>`;
    default:
      return `${at}>${f}</c>`;
  }
}

/** Each column's rule as conditional formatting over its data rows, never the total. */
function highlightXml(sheet: Laid) {
  if (!sheet.highlight || sheet.dataRows === 0) return "";
  let priority = 0;
  return sheet.highlight
    .filter(({ column }) => column < sheet.columns.length)
    .map(({ column, rule, value }) => {
      const letters = columnName(column);
      const range = `${letters}2:${letters}${String(sheet.dataRows + 1)}`;
      priority += 1;
      const p = String(priority);
      const limit = String(value ?? 0);
      const body =
        rule === "top"
          ? `<cfRule type="top10" dxfId="1" priority="${p}" rank="${String(Math.max(1, Math.min(1000, Math.round(value ?? 3))))}"/>`
          : rule === "above"
            ? `<cfRule type="cellIs" dxfId="1" priority="${p}" operator="greaterThan"><formula>${limit}</formula></cfRule>`
            : `<cfRule type="cellIs" dxfId="0" priority="${p}" operator="lessThan"><formula>${rule === "neg" ? "0" : limit}</formula></cfRule>`;
      return `<conditionalFormatting sqref="${range}">${body}</conditionalFormatting>`;
    })
    .join("");
}

function rowOpen(index: number, height: number | undefined) {
  return height === undefined
    ? `<row r="${String(index)}">`
    : `<row r="${String(index)}" ht="${String(height)}" customHeight="1">`;
}

/**
 * The line every sheet carries at its foot, where Excel, Numbers and LibreOffice show it on the
 * page and in print: the product's mark, never a cell that would move the data.
 */
function footerXml(label: string | undefined) {
  if (label === undefined || label.trim() === "") return "";
  // `&` starts a code in a header or footer, so a literal one is doubled first.
  const text = label.replaceAll("&", "&&").slice(0, 200);
  return `<headerFooter><oddFooter>${xmlText(`&L&8${text}`)}</oddFooter></headerFooter>`;
}

function sheetXml(sheet: Laid, hasChart: boolean, label?: string) {
  const header = `${rowOpen(1, sheet.headerHeight)}${sheet.columns
    .map((column, index) =>
      cellXml(`${columnName(index)}1`, column.header, headerStyleId)
    )
    .join("")}</row>`;
  const body = sheet.rows
    .map((row, rowIndex) => {
      const tone = sheet.tones.get(rowIndex) ?? "none";
      const formulas = sheet.formulas.get(rowIndex);
      const cells = sheet.columns
        .map((column, index) => {
          const ref = `${columnName(index)}${String(rowIndex + 2)}`;
          const style = bodyStyleId(formatOf(column.kind), column.wrap, tone);
          const formula = formulas?.get(index);
          return formula
            ? formulaCellXml(ref, formula, style)
            : cellXml(ref, row[index] ?? null, style);
        })
        .join("");
      return `${rowOpen(rowIndex + 2, sheet.heights.get(rowIndex))}${cells}</row>`;
    })
    .join("");
  const last = `${columnName(sheet.columns.length - 1)}${String(sheet.rows.length + 1)}`;
  // A filter sorts rows, which would scatter a sheet's totals, so a sheet with totals has none.
  const filter =
    sheet.rows.length > 1 &&
    ![...sheet.tones.values()].some((tone) => tone === "total");
  return `${xmlHead}<worksheet xmlns="${ns.main}" xmlns:r="${ns.rel}">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="${String(lineHeight)}"/>
<cols>${sheet.columns.map((column, index) => `<col min="${String(index + 1)}" max="${String(index + 1)}" width="${String(column.width)}" customWidth="1"/>`).join("")}</cols>
<sheetData>${header}${body}</sheetData>
${filter ? `<autoFilter ref="A1:${last}"/>` : ""}
${highlightXml(sheet)}
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
${footerXml(label)}
${hasChart ? '<drawing r:id="rId1"/>' : ""}
</worksheet>`;
}

function stringCache(values: readonly string[]) {
  return `<c:strCache><c:ptCount val="${String(values.length)}"/>${values
    .map(
      (value, index) =>
        `<c:pt idx="${String(index)}"><c:v>${xmlText(value)}</c:v></c:pt>`
    )
    .join("")}</c:strCache>`;
}

function numberCache(values: readonly (number | null)[]) {
  return `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${String(values.length)}"/>${values
    .flatMap((value, index) => {
      const number = numberIn(value);
      return number === undefined
        ? []
        : [`<c:pt idx="${String(index)}"><c:v>${String(number)}</c:v></c:pt>`];
    })
    .join("")}</c:numCache>`;
}

function solid(colour: string) {
  return `<c:spPr><a:solidFill><a:srgbClr val="${colour}"/></a:solidFill></c:spPr>`;
}

/** The rows a chart draws, counted from 0 among the sheet's rows. */
function chartRows(sheet: Laid) {
  const chart = sheet.chart;
  if (!chart || sheet.rows.length === 0) return undefined;
  const first = Math.min(chart.firstRow ?? 0, sheet.rows.length - 1);
  const last = Math.min(
    Math.max(chart.lastRow ?? sheet.rows.length - 1, first),
    sheet.rows.length - 1
  );
  return { first, last };
}

function chartXml(sheet: Laid, { series: palette }: Palette) {
  const chart = sheet.chart;
  const range = chartRows(sheet);
  if (!chart || !range) return undefined;
  const drawn = sheet.rows.slice(range.first, range.last + 1);
  const at = (column: number, row: number) =>
    `$${columnName(column)}$${String(row)}`;
  const where = quotedSheet(sheet.name);
  const top = range.first + 2;
  const bottom = range.last + 2;
  const categories = drawn.map((row) => {
    const value = row[chart.categoryColumn];
    return value === null || value === undefined ? "" : String(value);
  });
  const series = chart.valueColumns
    .filter((column) => column < sheet.columns.length)
    .map((column, index) => {
      const values = drawn.map((row) => numberIn(row[column]) ?? null);
      const colour = palette[index % palette.length] ?? "000000";
      const look =
        chart.kind === "pie"
          ? categories
              .map(
                (_, point) =>
                  `<c:dPt><c:idx val="${String(point)}"/><c:bubble3D val="0"/>${solid(palette[point % palette.length] ?? "000000")}</c:dPt>`
              )
              .join("")
          : chart.kind === "line"
            ? `<c:spPr><a:ln w="28575"><a:solidFill><a:srgbClr val="${colour}"/></a:solidFill></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="5"/>${solid(colour)}</c:marker>`
            : `${solid(colour)}<c:invertIfNegative val="0"/>`;
      return `<c:ser><c:idx val="${String(index)}"/><c:order val="${String(index)}"/>
<c:tx><c:strRef><c:f>${where}!${at(column, 1)}</c:f>${stringCache([sheet.columns[column]?.header ?? ""])}</c:strRef></c:tx>
${look}
<c:cat><c:strRef><c:f>${where}!${at(chart.categoryColumn, top)}:${at(chart.categoryColumn, bottom)}</c:f>${stringCache(categories)}</c:strRef></c:cat>
<c:val><c:numRef><c:f>${where}!${at(column, top)}:${at(column, bottom)}</c:f>${numberCache(values)}</c:numRef></c:val>
${chart.kind === "line" ? '<c:smooth val="0"/>' : ""}</c:ser>`;
    });
  if (series.length === 0) return undefined;
  const axes = '<c:axId val="50010001"/><c:axId val="50010002"/>';
  const plot =
    chart.kind === "pie"
      ? `<c:pieChart><c:varyColors val="1"/>${series[0] ?? ""}<c:firstSliceAng val="0"/></c:pieChart>`
      : chart.kind === "line"
        ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series.join("")}<c:marker val="1"/>${axes}</c:lineChart>`
        : `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series.join("")}<c:gapWidth val="80"/><c:overlap val="-10"/>${axes}</c:barChart>`;
  const axisXml =
    chart.kind === "pie"
      ? ""
      : `<c:catAx><c:axId val="50010001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:crossAx val="50010002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>
<c:valAx><c:axId val="50010002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="#,##0" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="50010001"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
  return `${xmlHead}<c:chartSpace xmlns:c="${ns.chart}" xmlns:a="${ns.a}" xmlns:r="${ns.rel}">
<c:roundedCorners val="0"/>
<c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1400" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="1400" b="1"/><a:t>${xmlText(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}${axisXml}</c:plotArea>
<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>
</c:chartSpace>`;
}

/**
 * Where a chart sits: under a short table, so it is seen without scrolling sideways, and to the
 * right of a long one. About 100 characters wide and 20 rows tall.
 */
function chartAnchor(sheet: Laid) {
  if (sheet.rows.length <= 40) {
    let to = 0;
    for (let width = 0; width < 100 && to < 40; to += 1) {
      width += sheet.columns[to]?.width ?? 10;
    }
    const row = sheet.rows.length + 2;
    return { fromColumn: 0, fromRow: row, toColumn: to, toRow: row + 20 };
  }
  const column = sheet.columns.length + 1;
  return { fromColumn: column, fromRow: 1, toColumn: column + 8, toRow: 20 };
}

function drawingXml(anchor: ReturnType<typeof chartAnchor>) {
  return `${xmlHead}<xdr:wsDr xmlns:xdr="${ns.drawing}" xmlns:a="${ns.a}">
<xdr:twoCellAnchor>
<xdr:from><xdr:col>${String(anchor.fromColumn)}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${String(anchor.fromRow)}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
<xdr:to><xdr:col>${String(anchor.toColumn)}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${String(anchor.toRow)}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
<a:graphic><a:graphicData uri="${ns.chart}"><c:chart xmlns:c="${ns.chart}" xmlns:r="${ns.rel}" r:id="rId1"/></a:graphicData></a:graphic>
</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>
</xdr:wsDr>`;
}

function rels(
  entries: readonly {
    readonly id: string;
    readonly type: string;
    readonly target: string;
  }[]
) {
  return `${xmlHead}<Relationships xmlns="${ns.pkg}">${entries
    .map(
      (entry) =>
        `<Relationship Id="${entry.id}" Type="${entry.type}" Target="${entry.target}"/>`
    )
    .join("")}</Relationships>`;
}

export function renderXlsx(input: {
  readonly title: string;
  readonly sheets: readonly SheetSpec[];
  readonly author: string;
  readonly createdAt: number;
  /** The line at each sheet's foot: the market's own mark, or ours. */
  readonly label?: string | undefined;
  readonly theme: DrawTheme;
}) {
  const palette = paletteOf(input.theme);
  const taken = new Set<string>();
  const sheets = input.sheets.map((sheet) =>
    laidOut(sheet, sheetName(sheet.name, taken))
  );
  const files: Record<string, Uint8Array> = {};
  const overrides: string[] = [];
  let charts = 0;
  sheets.forEach((sheet, index) => {
    const n = String(index + 1);
    const chart = chartXml(sheet, palette);
    files[`xl/worksheets/sheet${n}.xml`] = strToU8(
      sheetXml(
        sheet,
        chart !== undefined,
        input.label ?? `Made by ${input.author}`
      )
    );
    overrides.push(
      `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    );
    if (chart === undefined) return;
    charts += 1;
    const c = String(charts);
    files[`xl/charts/chart${c}.xml`] = strToU8(chart);
    files[`xl/drawings/drawing${c}.xml`] = strToU8(
      drawingXml(chartAnchor(sheet))
    );
    files[`xl/drawings/_rels/drawing${c}.xml.rels`] = strToU8(
      rels([
        {
          id: "rId1",
          type: relType("chart"),
          target: `../charts/chart${c}.xml`,
        },
      ])
    );
    files[`xl/worksheets/_rels/sheet${n}.xml.rels`] = strToU8(
      rels([
        {
          id: "rId1",
          type: relType("drawing"),
          target: `../drawings/drawing${c}.xml`,
        },
      ])
    );
    overrides.push(
      `<Override PartName="/xl/charts/chart${c}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`,
      `<Override PartName="/xl/drawings/drawing${c}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`
    );
  });
  const created = new Date(input.createdAt)
    .toISOString()
    .replace(/\.\d{3}Z$/u, "Z");
  files["[Content_Types].xml"] = strToU8(
    `${xmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${overrides.join("")}</Types>`
  );
  files["_rels/.rels"] = strToU8(
    rels([
      {
        id: "rId1",
        type: relType("officeDocument"),
        target: "xl/workbook.xml",
      },
      {
        id: "rId2",
        type: `${ns.pkg}/metadata/core-properties`,
        target: "docProps/core.xml",
      },
      {
        id: "rId3",
        type: relType("extended-properties"),
        target: "docProps/app.xml",
      },
    ])
  );
  files["docProps/core.xml"] = strToU8(
    `${xmlHead}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlText(input.title)}</dc:title><dc:creator>${xmlText(input.author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created></cp:coreProperties>`
  );
  files["docProps/app.xml"] = strToU8(
    `${xmlHead}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>${xmlText(input.author)}</Application></Properties>`
  );
  files["xl/workbook.xml"] = strToU8(
    `${xmlHead}<workbook xmlns="${ns.main}" xmlns:r="${ns.rel}"><bookViews><workbookView/></bookViews><sheets>${sheets
      .map(
        (sheet, index) =>
          `<sheet name="${xmlText(sheet.name)}" sheetId="${String(index + 1)}" r:id="rId${String(index + 1)}"/>`
      )
      .join(
        ""
      )}</sheets>${sheets.some((sheet) => sheet.formulas.size > 0) ? '<calcPr calcId="191029" fullCalcOnLoad="1"/>' : ""}</workbook>`
  );
  files["xl/_rels/workbook.xml.rels"] = strToU8(
    rels([
      ...sheets.map((_, index) => ({
        id: `rId${String(index + 1)}`,
        type: relType("worksheet"),
        target: `worksheets/sheet${String(index + 1)}.xml`,
      })),
      {
        id: `rId${String(sheets.length + 1)}`,
        type: relType("styles"),
        target: "styles.xml",
      },
    ])
  );
  files["xl/styles.xml"] = strToU8(stylesXml(palette));
  // A fixed time on every entry, so the same request makes the same bytes.
  const { "[Content_Types].xml": types, ...rest } = files;
  return zipSync(
    { "[Content_Types].xml": types, ...rest },
    { level: 6, mtime: new Date("2026-01-01T00:00:00Z") }
  );
}
