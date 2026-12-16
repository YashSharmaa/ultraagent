/**
 * Making a file someone asked for, and reading one back to check it opens and says what we
 * think it says. Ordinary formats need no vendor: an adapter does this inside the process.
 *
 * Everything that goes into a file is text or a number. Nothing in a spec can become code in
 * the file, whatever it says: no script, no macro and no link that runs anything. The one
 * exception is a sheet's own formula column or total (decision MOF1): only the few functions in
 * `sheetFormulaFunctions`, over the same sheet's cells, each proved safe by the safe-formula
 * check, so a formula can only add up what the sheet already holds. A cell's text that starts
 * with `=` is still that text. A page the agent read can end up in a document, so that is a rule
 * of the port, not a habit.
 */
import { z } from "zod";
import { formats } from "./formats";
import {
  defaultModeFor,
  designDensities,
  designModes,
  pickTheme,
  themeIds,
} from "../design/themes";
import type { DesignDensity, DesignMode, ThemeId } from "../design/themes";
import type { Ctl } from "./common";
import type { InvoiceSheet } from "./invoice";
import type { DesignLayout, LaidChart } from "./design-layout";
import type { BrandLook } from "../teams/kit";
import { formulaVerdict } from "../media/safe-formula";

export const documentFormats = [
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "ics",
  "csv",
  "vcf",
] as const;
export const documentFormatSchema = z.enum(documentFormats);
export type DocumentFormat = z.infer<typeof documentFormatSchema>;

export const documentMediaTypes: Readonly<Record<DocumentFormat, string>> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ics: "text/calendar",
  csv: "text/csv",
  vcf: "text/vcard",
};

const line = z.string().max(4000);
const short = z.string().trim().min(1).max(200);
const cellSchema = z.union([z.string().max(4000), z.number(), z.null()]);
export type DocumentCell = z.infer<typeof cellSchema>;

/** Prose, for a PDF or a Word file. A table is for what reads as one, a few columns wide. */
export const documentBlockSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("heading"),
    text: short,
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  }),
  z.strictObject({ type: z.literal("paragraph"), text: line }),
  z.strictObject({
    type: z.literal("bullets"),
    items: z.array(line).min(1).max(200),
  }),
  z.strictObject({
    type: z.literal("table"),
    columns: z.array(short).min(1).max(12),
    rows: z.array(z.array(cellSchema).max(12)).max(2000),
  }),
  /** Small print: a source, a caveat, a date it was checked. */
  z.strictObject({ type: z.literal("note"), text: line }),
]);
export type DocumentBlock = z.infer<typeof documentBlockSchema>;

/*
 * A block's words as a person reads them in a made file (decision SXS1-7). A finding a worker wrote
 * can hold a link as markup, "[label](address)", and a lead line can already start with its own
 * "• ": the 2026-11-26 acceptance run's research PDF printed "[Granola pricing](" with the pricing
 * page's address, then "): Basic $0 ...", as typed, and "• • Fireflies Pro · ...". A link is its
 * label, with the address behind it where the format carries one, and a list draws each item's
 * marker once.
 */

/** A link written as markup, the same form the hosted page reads (`core/pages/assemble.ts`). */
export const linkMarkup = () =>
  /\[([^[\]\n]{1,200})\]\((https?:\/\/[^\s()]{1,2000})\)/gu;

/** A piece of a block's line: words, or a link's label with its address. */
interface WordRun {
  readonly text: string;
  readonly url?: string | undefined;
}

/** The line as runs of words and links, in order; one plain run where it holds no markup. */
export function linkRuns(text: string): readonly WordRun[] {
  const runs: WordRun[] = [];
  let from = 0;
  for (const found of text.matchAll(linkMarkup())) {
    const [whole, label = "", url = ""] = found;
    if (found.index > from) runs.push({ text: text.slice(from, found.index) });
    runs.push({ text: label, url });
    from = found.index + whole.length;
  }
  if (from < text.length || runs.length === 0) {
    runs.push({ text: text.slice(from) });
  }
  return runs;
}

/** The line as a made file shows it: each link's label where its markup stood. */
export function withLinkLabels(text: string) {
  return text.replaceAll(linkMarkup(), "$1");
}

/**
 * A list item without a marker of its own, since the list draws one: "• Fireflies Pro" from
 * `tableLines`, "- a point" or "* a point". A figure such as "-5%" keeps its sign.
 */
export function withoutListMarker(item: string) {
  return item.replace(/^\s*[•·▪◦‣∙*-]\s+/u, "");
}

const columnKindSchema = z.enum(["text", "number", "money", "date", "percent"]);

/**
 * The functions a made sheet's formula may call (decision MOF1): adding up, counting, rounding and
 * one condition, each of which IronCalc, Excel, Numbers and Sheets all compute the same. Anything
 * that fetches, names a file or turns text into a reference (INDIRECT, HYPERLINK, WEBSERVICE) is
 * not here, and the safe-formula check refuses it again behind this list.
 */
export const sheetFormulaFunctions = [
  "SUM",
  "AVERAGE",
  "MIN",
  "MAX",
  "COUNT",
  "COUNTA",
  "ROUND",
  "IF",
  "SUMIF",
  "COUNTIF",
  "AVERAGEIF",
] as const;

const allowedSheetFunctions: ReadonlySet<string> = new Set(
  sheetFormulaFunctions
);

/** The longest formula a column may hold, as written with its `{r}`. */
const maxSheetFormulaChars = 300;

/**
 * Why a sheet's formula is refused, or undefined when it is proved safe: every function on the
 * short list, and every reference to a cell of the same sheet. `{r}` stands for the row's number.
 */
export function sheetFormulaProblem(formula: string): string | undefined {
  const written = formula.replaceAll("{r}", "2");
  if (written.length > maxSheetFormulaChars) return "it is too long";
  const calls = [...written.matchAll(/([A-Za-z_][A-Za-z0-9_.]*)\s*\(/gu)];
  for (const call of calls) {
    const name = (call[1] ?? "").toUpperCase();
    if (!allowedSheetFunctions.has(name)) {
      return `${name} is not one of ${sheetFormulaFunctions.join(", ")}`;
    }
  }
  // Only this sheet's cells: no other sheet, workbook or name, which an empty list refuses.
  const verdict = formulaVerdict(written, { sheets: [], names: [] });
  if (!verdict.safe) {
    return `it is not safe (${verdict.why}${verdict.detail === undefined ? "" : `: ${verdict.detail}`})`;
  }
  return undefined;
}

/** A reference to one cell of this sheet, as a formula writes it, with its row as written. */
interface CellReference {
  readonly text: string;
  readonly column: string;
  /** Its row's number, or `{r}` for each row's own. */
  readonly row: string;
  /** `$` before the row: one cell meant on purpose, whichever row copies it. */
  readonly rowAnchored: boolean;
}

/** A formula with its quoted text taken out, so `"B2 paid"` is never read as a cell. */
function outsideText(formula: string) {
  return formula.replaceAll(/"(?:[^"]|"")*"/gu, '""');
}

/**
 * The single cells a formula reads, never the ends of a range (`B2:B9` is a range, and a running
 * total's `B$2:B{r}` too). A function's name is followed by `(`, so it is never a cell.
 */
function singleCells(formula: string): readonly CellReference[] {
  return [
    ...outsideText(formula).matchAll(
      /(?<![A-Za-z0-9_.$:!])\$?([A-Za-z]{1,3})(\$?)(\d+|\{r\})(?![A-Za-z0-9_(:{])/gu
    ),
  ].map((found) => ({
    text: found[0].replaceAll("$", ""),
    column: (found[1] ?? "").toUpperCase(),
    row: found[3] ?? "",
    rowAnchored: found[2] === "$",
  }));
}

/** Whether a formula reads any cell of the sheet, alone or in a range. */
function readsACell(formula: string) {
  return /(?<![A-Za-z0-9_.!$])\$?[A-Za-z]{1,3}\$?\d+(?![A-Za-z0-9_(])/u.test(
    outsideText(formula)
  );
}

/**
 * Why a column's formula is refused, over what any formula is refused for (OM-2). A column's
 * formula is each row's own, written once with `{r}` for that row's number. One that names a data
 * row's cell (row 2 on, under the header) with no `$` on its row reads that one row on every row:
 * a commission or a total the same for everyone, whatever their own figures say. One with no `{r}`
 * at all that reads the sheet comes out the same on every row too. Both go back with the reason,
 * so the model writes it again in the same turn. A row anchored with `$` (`$F$2`) is one cell
 * meant for every row, said so.
 */
export function sheetColumnFormulaProblem(formula: string): string | undefined {
  const general = sheetFormulaProblem(formula);
  if (general !== undefined) return general;
  const loose = singleCells(formula).find(
    (cell) => cell.row !== "{r}" && Number(cell.row) >= 2 && !cell.rowAnchored
  );
  if (loose !== undefined) {
    return `it reads ${loose.text}, one fixed row, on every row: write ${loose.column}{r} for each row's own cell (${loose.column}$${loose.row} only if every row truly reads that one cell)`;
  }
  if (!formula.includes("{r}") && readsACell(formula)) {
    return "it has no {r}, so every row would show the same figure: write each row's own cell with {r}, such as B{r}, or, if every row truly shows one figure, write it as a value";
  }
  return undefined;
}

/**
 * A made sheet's formula columns that came out the same on every data row while a column they read
 * differs from row to row, from a read-back of the file (OM-2). Only a column whose
 * formula also reads one fixed data-row cell can be wrong this way once its formula passed
 * `sheetColumnFormulaProblem`, so only such a column is named: a cap or a flag that is the same on
 * every row reads no fixed cell, and a column whose inputs are all alike is the same by right.
 * `read.rows` is the sheet as the read-back gives it: the header first, then the data rows.
 */
export function flatFormulaColumns(
  sheet: Pick<SheetSpec, "columns" | "rows">,
  read: { readonly rows: readonly (readonly string[])[] }
): readonly { column: number; header: string; value: string }[] {
  const data = read.rows.slice(1, 1 + sheet.rows.length);
  if (data.length < 2) return [];
  return sheet.columns.flatMap((column, at) => {
    if (column.formula === undefined) return [];
    // Only the fixed data-row cells it reads can make it flat by mistake: a column read on each row's
    // own row varying beside a flat result is a cap or a band every row reached (OX8).
    const fixed = singleCells(column.formula).filter(
      (cell) => cell.row !== "{r}" && Number(cell.row) >= 2
    );
    if (fixed.length === 0) return [];
    const values = data.map((row) => (row[at] ?? "").trim());
    const [first] = values;
    if (
      first === undefined ||
      first === "" ||
      values.some((value) => value !== first)
    ) {
      return [];
    }
    // The columns of the fixed cells it reads: an empty cell is no figure.
    const differ = fixed.some((cell) => {
      const index = columnIndexOf(cell.column);
      const seen = new Set(
        data.map((row) => (row[index] ?? "").trim()).filter(Boolean)
      );
      return seen.size > 1;
    });
    return differ ? [{ column: at, header: column.header, value: first }] : [];
  });
}

/** A column's place from its letters: A is 0, Z 25, AA 26. */
function columnIndexOf(letters: string) {
  let index = 0;
  for (let at = 0; at < letters.length; at += 1) {
    index = index * 26 + (letters.toUpperCase().charCodeAt(at) - 64);
  }
  return index - 1;
}

/** Past this many columns, a sheet of one data row is most likely its items laid across. */
const wideRowColumns = 6;

/**
 * A sheet with one data row across many columns (OM-2): items laid side by side where a sheet
 * reads one row per item. A note for the model, never a refusal: a one-line summary can be right.
 */
export function oneWideRow(sheet: Pick<SheetSpec, "columns" | "rows">) {
  return sheet.rows.length === 1 && sheet.columns.length >= wideRowColumns;
}

// Its limits are in the check, not the schema, so the tool's words stay short.
const sheetFormula = z
  .string()
  .trim()
  .superRefine((formula, issue) => {
    const problem = sheetFormulaProblem(formula);
    if (problem !== undefined) {
      issue.addIssue({
        code: "custom",
        message: `Formula refused: ${problem}.`,
      });
    }
  });

/** A column's formula: each row's own, under the column's check (OM-2). */
const sheetColumnFormula = z
  .string()
  .trim()
  .superRefine((formula, issue) => {
    const problem = sheetColumnFormulaProblem(formula);
    if (problem !== undefined) {
      issue.addIssue({
        code: "custom",
        message: `Formula refused: ${problem}.`,
      });
    }
  });

/** A shade a column's numbers take by a rule, as conditional formatting, so it follows edits. */
export const sheetHighlightSchema = z.strictObject({
  column: z.number().int().min(0).max(25),
  /** neg: below 0. above or below: past `value`. top: the `value` largest. */
  rule: z.enum(["neg", "above", "below", "top"]),
  value: z.number().optional(),
});

/**
 * One of a sheet's rows, counted from 0, so at most its 20,000th: a bound of its own, where zod's
 * default is the largest safe integer, 16 digits every turn's tools carry for nothing (SXSY1-9).
 */
const sheetRow = z.number().int().min(0).max(19_999);

/** A chart over a sheet's own rows: one column names the categories, others hold the values. */
export const sheetChartSchema = z.strictObject({
  kind: z.enum(["bar", "line", "pie"]).default("bar"),
  title: short,
  /** The column, counted from 0, whose cells name each bar or point. */
  categoryColumn: z.number().int().min(0).max(25),
  valueColumns: z.array(z.number().int().min(0).max(25)).min(1).max(8),
  /** Only these rows, counted from 0, when the sheet also holds totals the chart should leave out. */
  firstRow: sheetRow.optional(),
  lastRow: sheetRow.optional(),
});

/**
 * How a row reads at a glance: a finding by how much it matters, a check that came out fine, or a
 * total. An adapter picks the colours; the meaning is the port's.
 */
export const rowToneSchema = z.enum([
  "suspicious",
  "duplicate",
  "unusual",
  "check",
  "ok",
  "total",
]);
export type RowTone = z.infer<typeof rowToneSchema>;

export const sheetSchema = z.strictObject({
  name: z.string().trim().min(1).max(31),
  columns: z
    .array(
      z.strictObject({
        header: short,
        kind: columnKindSchema.default("text"),
        /** Long words wrap inside the column instead of running past it. */
        wrap: z.boolean().optional(),
        /** Each row's own formula, such as `=B{r}*C{r}`; the column's cells are left out. */
        formula: sheetColumnFormula.optional(),
      })
    )
    .min(1)
    .max(26),
  rows: z.array(z.array(cellSchema).max(26)).max(20_000),
  /** Rows, counted from 0, to mark rather than remove, with why. */
  flagged: z
    .array(z.strictObject({ row: sheetRow, reason: line.min(1) }))
    .max(2000)
    .default([]),
  /** Rows, counted from 0, shaded by what they are, without a column saying why. */
  tones: z
    .array(z.strictObject({ row: sheetRow, tone: rowToneSchema }))
    .max(20_000)
    .default([]),
  chart: sheetChartSchema.optional(),
  /** A total row under the rows: the columns, by their index, each added up with SUM. */
  totals: z.array(z.number().int().min(0).max(25)).max(26).optional(),
  highlight: z.array(sheetHighlightSchema).max(10).optional(),
  /**
   * A formula in one cell, such as a total row's `=SUM(B3:B9)` (W25): under the same check as a
   * column's formula, so it adds up only this sheet's cells, and over a column's formula in that
   * cell. The cell's value stays in `rows` for a format with no formulas; a spreadsheet gets the
   * formula with its value worked out. Code sets it; `make_document` leaves it out of what a model
   * may write.
   */
  cellFormulas: z
    .array(
      z.strictObject({
        row: z.number().int().min(0),
        column: z.number().int().min(0).max(25),
        formula: sheetFormula,
      })
    )
    .max(2000)
    .optional(),
});
export type SheetSpec = z.infer<typeof sheetSchema>;
export type SheetSpecInput = z.input<typeof sheetSchema>;

/**
 * The frame a slide sits in (decision THM7). With none, the renderer reads it from what the slide
 * holds: a chart, a stat, two columns, a table or bullets. A row of stat cards takes its frame from
 * its `stats` alone, as a chart does from its chart, so it is no layout a slide names (SXSY1-9).
 */
export const slideLayouts = [
  "title",
  "section",
  "bullets",
  "two-column",
  "stat",
  "chart",
  "table",
  "closing",
] as const;
export const slideLayoutSchema = z.enum(slideLayouts);
export type SlideLayout = z.infer<typeof slideLayoutSchema>;

export const slideSchema = z.strictObject({
  title: short,
  /** "chart" is a chart with its commentary beside it, in the bullets. */
  layout: slideLayoutSchema.optional(),
  bullets: z.array(line).max(12).default([]),
  /** One figure that carries the slide, from the source or their words, never made up. */
  stat: z
    .strictObject({
      value: z.string().trim().min(1).max(24),
      label: short,
      /** Where the figure is from, or that it is illustrative. */
      note: z.string().trim().min(1).max(200).optional(),
    })
    .optional(),
  /**
   * Two to four figures side by side, each a card with its label (SXSY1-4): a deck's traction or
   * results slide, where the figures are the message. From the source or their words, never made up.
   */
  stats: z
    .array(
      z.strictObject({
        value: z.string().trim().min(1).max(16),
        label: z.string().trim().min(1).max(60),
        note: z.string().trim().min(1).max(80).optional(),
      })
    )
    .min(2)
    .max(4)
    .optional(),
  /** Two columns side by side, such as before and after, or options compared. */
  columns: z
    .array(
      z.strictObject({
        heading: short.optional(),
        bullets: z.array(line).min(1).max(8),
      })
    )
    .length(2)
    .optional(),
  /** A small table that reads on a slide; a longer one belongs in a sheet. */
  table: z
    .strictObject({
      columns: z.array(short).min(1).max(6),
      rows: z.array(z.array(cellSchema).max(6)).min(1).max(10),
    })
    .optional(),
  /** What the presenter says, which the audience does not see. */
  notes: line.optional(),
  chart: z
    .strictObject({
      kind: z.enum(["bar", "line", "pie"]).default("bar"),
      title: short,
      categories: z.array(short).min(1).max(40),
      series: z
        .array(
          z.strictObject({ name: short, values: z.array(z.number()).max(40) })
        )
        .min(1)
        .max(6),
    })
    .optional(),
});
export type SlideSpec = z.infer<typeof slideSchema>;

/**
 * A slide as `make_document` takes one from a model (decision SXSY1-9): its figures in one list,
 * `stats`, where the spec has two fields, so a model has one to fill and every turn's tools carry
 * one. A single figure is the slide's `stat`, drawn alone as before; two to four are its cards. Their
 * sizes are the spec's, checked as the spec is parsed, so they are not spelled out here.
 */
export const slideAskSchema = z.strictObject({
  title: slideSchema.shape.title,
  layout: slideSchema.shape.layout,
  bullets: slideSchema.shape.bullets,
  stats: z
    .array(
      z.strictObject({
        value: z.string().trim(),
        label: z.string().trim(),
        note: z.string().trim().optional(),
      })
    )
    .min(1)
    .max(4)
    .optional(),
  columns: slideSchema.shape.columns,
  table: slideSchema.shape.table,
  notes: slideSchema.shape.notes,
  chart: slideSchema.shape.chart,
});

/** A slide as a model gave it, as the spec holds it: one figure its `stat`, two to four its `stats`. */
export function slideOfAsk({
  stats,
  ...slide
}: z.infer<typeof slideAskSchema>): z.input<typeof slideSchema> {
  if (stats === undefined) return slide;
  const [only, ...more] = stats;
  return only !== undefined && more.length === 0
    ? { ...slide, stat: only }
    : { ...slide, stats };
}

/** A moment with its offset, or a day for something that lasts all day. */
const momentSchema = z.union([
  formats.isoDatetime({ offset: true }),
  formats.isoDate(),
]);

export const calendarEventSchema = z.strictObject({
  title: short,
  start: momentSchema,
  end: momentSchema.optional(),
  location: z.string().max(400).optional(),
  description: line.optional(),
});
export type CalendarEventSpec = z.infer<typeof calendarEventSchema>;

/**
 * A contact card, as a phone saves it (decision MOF4). Only what they gave, never looked up. Its
 * limits are checked here rather than spelled in the schema, so the tool's words stay short: a
 * value of at most 400 characters, six numbers and six addresses, and a link that is a web page.
 */
const cardValue = z.string().trim().max(400);
export const contactSchema = z
  .strictObject({
    name: short,
    phones: z.array(cardValue).optional(),
    emails: z.array(cardValue).optional(),
    org: cardValue.optional(),
    role: cardValue.optional(),
    address: cardValue.optional(),
    url: cardValue.optional(),
    note: cardValue.optional(),
  })
  .superRefine((card, issue) => {
    if ((card.phones?.length ?? 0) > 6 || (card.emails?.length ?? 0) > 6) {
      issue.addIssue({
        code: "custom",
        message: "At most 6 phones and 6 emails a card.",
      });
    }
    if (card.url !== undefined && !/^https?:\/\/\S+$/u.test(card.url)) {
      issue.addIssue({
        code: "custom",
        message: "url is a web address, starting with https.",
      });
    }
  });
export type ContactSpec = z.infer<typeof contactSchema>;

/** Which card field a column's header names, in English, the way a sheet of contacts heads them. */
const contactFields: readonly (readonly [RegExp, keyof ContactSpec])[] = [
  [/phone|mobile|cell|tel|whatsapp/iu, "phones"],
  [/e-?mail/iu, "emails"],
  [/org|company|employer|business/iu, "org"],
  [/role|title|position|job/iu, "role"],
  [/address|street/iu, "address"],
  [/url|web|site|link/iu, "url"],
  [/note|comment/iu, "note"],
  [/name/iu, "name"],
];

/**
 * Contact cards from a table, one a row, each column a field by its header (MOF4): the tool takes
 * contacts as csv's columns and rows, so it needs no words of its own. A header that names no
 * field is left out, and so is a row with no name.
 */
export function contactsFromTable(
  columns: readonly string[],
  rows: readonly (readonly (string | number | null)[])[]
): z.input<typeof contactSchema>[] {
  const fields = columns.map(
    (header) => contactFields.find(([pattern]) => pattern.test(header))?.[1]
  );
  return rows.flatMap((row) => {
    const values = (wanted: keyof ContactSpec) =>
      fields.flatMap((field, at) => {
        const value = row[at];
        const text =
          value === null || value === undefined ? "" : String(value).trim();
        return field === wanted && text !== "" ? [text] : [];
      });
    const [name] = values("name");
    if (name === undefined) return [];
    return [
      {
        name,
        phones: values("phones"),
        emails: values("emails"),
        org: values("org")[0],
        role: values("role")[0],
        address: values("address")[0],
        url: values("url")[0],
        note: values("note")[0],
      },
    ];
  });
}

const common = Object.freeze({
  title: short,
  /** Who it was made for, in the words they go by, shown on the file. */
  madeFor: z.string().trim().min(1).max(80).optional(),
  /**
   * A look from the vetted table, by id: never a colour (decision THM1). With none, one of the
   * mode's themes is picked from the title (THM3).
   */
  theme: z.enum(themeIds).optional(),
  /** What the file is for: persuade, read, operate or experience. With none, the format's own. */
  mode: z.enum(designModes).optional(),
  /** How much goes on a slide or a page before it splits (THM4). With none, standard. */
  density: z.enum(designDensities).optional(),
});

/** What the person asked for, in neutral terms. An adapter decides how it looks. */
export const documentSpecSchema = z.discriminatedUnion("format", [
  z.strictObject({
    format: z.literal("pdf"),
    ...common,
    blocks: z.array(documentBlockSchema).min(1).max(800),
  }),
  z.strictObject({
    format: z.literal("docx"),
    ...common,
    blocks: z.array(documentBlockSchema).min(1).max(800),
  }),
  z.strictObject({
    format: z.literal("xlsx"),
    ...common,
    sheets: z.array(sheetSchema).min(1).max(12),
  }),
  z.strictObject({
    format: z.literal("pptx"),
    ...common,
    slides: z.array(slideSchema).min(1).max(60),
    /**
     * How many slides they asked for, when they gave a number (SXSY1-1): a title slide counts. Our
     * own title slide is left out where the deck opens with one, or where it would make one too
     * many; the read-back count is checked against it before anything is sent.
     */
    slidesAsked: z.number().int().min(1).max(60).optional(),
  }),
  z.strictObject({
    format: z.literal("ics"),
    ...common,
    events: z.array(calendarEventSchema).min(1).max(50),
  }),
  z.strictObject({
    format: z.literal("csv"),
    ...common,
    columns: z.array(short).min(1).max(60),
    rows: z.array(z.array(cellSchema).max(60)).max(50_000),
  }),
  z.strictObject({
    format: z.literal("vcf"),
    ...common,
    contacts: z.array(contactSchema).min(1).max(200),
  }),
]);
export type DocumentSpec = z.infer<typeof documentSpecSchema>;
export type DocumentSpecInput = z.input<typeof documentSpecSchema>;

export interface RenderRequest {
  readonly spec: DocumentSpec;
  /** Who made it, on the file's own properties: the product, never a person. */
  readonly author: string;
  /** Epoch ms, so the same request makes the same file. */
  readonly createdAt: number;
  /** A line the file carries where it can, such as a footer, for a market whose law asks for one. */
  readonly label?: string | undefined;
  /**
   * A Word file bound for their Drive, which becomes a Google Doc with no page footer: its label is
   * its last paragraph instead (VS3's placement, SXS2-P1-8). Left out, the footer as before.
   */
  readonly labelAtEnd?: boolean | undefined;
  /**
   * A deck's label on every slide, as a footer (SXSY1-3). A deck always carries the label in its
   * file's properties; `false` keeps it off the slides, so a deck someone presents is theirs on
   * screen, which `make_document` says wherever the market's own law asks for no label of its own.
   * Left out, it is on every slide, as every deck's was: a caller that forgets cannot drop a label
   * a law asks for (fail closed).
   */
  readonly labelOnSlides?: boolean | undefined;
  /**
   * How a date on the file reads (SXSY1-5): the market's locale (BCP 47) and the person's time zone
   * (IANA). Left out, the day as ISO 8601.
   */
  readonly dates?:
    | { readonly locale: string; readonly timeZone?: string | undefined }
    | undefined;
  /**
   * A team's brand kit, settled and checked (field round 2, B9; TMK7): its colours and fonts in
   * place of the spec's theme, and its logo on every slide or page. Left out, the vetted table.
   */
  readonly brand?: BrandLook | undefined;
}

/**
 * What a deck or a Word file a person sent holds for a kit (TMK2): its theme part, as text, and
 * the image its masters, layouts or headers use, which is its logo. Nothing else is read.
 */
export interface BrandParts {
  readonly format: "pptx" | "docx";
  readonly themeXml?: string | undefined;
  readonly logo?:
    | {
        readonly mediaType: "image/png" | "image/jpeg";
        readonly bytes: Uint8Array;
        readonly width: number;
        readonly height: number;
      }
    | undefined;
}

export interface RenderedDocument {
  readonly format: DocumentFormat;
  /** A file name made from the title, safe on every system. */
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  /** Characters its fonts could not draw, written as something close or as `?`. Worth saying. */
  readonly lostCharacters?: number | undefined;
}

/** What a separate parser found in a file, which is what anyone checking a claim about it reads. */
export interface DocumentReadBack {
  readonly format: DocumentFormat;
  /** Every word in it, in reading order. */
  readonly text: string;
  readonly pages?: number | undefined;
  readonly sheets?:
    | readonly {
        readonly name: string;
        readonly rows: readonly (readonly string[])[];
        readonly charts: number;
      }[]
    | undefined;
  readonly slides?: number | undefined;
  readonly events?: number | undefined;
  readonly contacts?: number | undefined;
  /** Where things were placed and how they are drawn, for the design lint (DLT1). */
  readonly layout?: DesignLayout | undefined;
  /**
   * Every chart the file holds, each as its own chart part draws it, in reading order: a
   * workbook's sheet by sheet, a deck's slide by slide (SXSY1-10). Left out where none was read.
   */
  readonly charts?: readonly LaidChart[] | undefined;
}

/** What a form field takes (decision FN9). A signature is never filled from here. */
export const formFieldKinds = [
  "text",
  "checkbox",
  "radio",
  "choice",
  "signature",
  "other",
] as const;
export type FormFieldKind = (typeof formFieldKinds)[number];

/**
 * One field of a PDF form, as the file itself names it (decision FN9): its full name, its own
 * tooltip where it has one, and what it takes. What it holds already is the file's word, untrusted.
 */
export interface FormField {
  readonly name: string;
  readonly label: string;
  readonly kind: FormFieldKind;
  readonly page: number;
  readonly readOnly: boolean;
  readonly maxLength?: number | undefined;
  /** For a choice or a radio group: what it offers. For a checkbox: its "on" value. */
  readonly options?: readonly string[] | undefined;
  readonly value?: string | undefined;
}

/** A form's fields, and the same form with values in them, read back by the same parser. */
export interface FormFill {
  readonly bytes: Uint8Array;
  /** Each field filled, by name, with what the filled file now holds there. */
  readonly holds: ReadonlyMap<string, string>;
}

/**
 * A change to a Word, Excel or PowerPoint file someone sent (8G, from 7F; a deck's text runs,
 * MOF3): exact words replaced, paragraphs added at the end (of a deck's `slide`, or its last), a
 * cell set, a row added. Text and numbers only: a cell that is set loses its formula and gets the
 * value, and nothing written can run, as with a file we make. `slide` counts from 1, as shown.
 */
export const documentEditSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("replace"),
    find: z.string().min(1).max(500),
    with: z.string().max(2000),
    all: z.boolean().default(false),
    slide: z.number().int().min(1).optional(),
  }),
  z.strictObject({
    type: z.literal("append"),
    paragraphs: z
      .array(
        z.strictObject({
          text: line.min(1),
          style: z
            .enum(["paragraph", "heading", "bullet"])
            .default("paragraph"),
        })
      )
      .min(1)
      .max(50),
    slide: z.number().int().min(1).optional(),
  }),
  z.strictObject({
    type: z.literal("set"),
    sheet: short.optional(),
    cell: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/u),
    value: cellSchema,
  }),
  z.strictObject({
    type: z.literal("appendRow"),
    sheet: short.optional(),
    values: z.array(cellSchema).min(1).max(26),
  }),
]);
export type DocumentEdit = z.infer<typeof documentEditSchema>;

/** The files someone sent that can be changed and sent back as a copy. */
export type EditableFormat = "docx" | "xlsx" | "pptx";

export interface EditedDocument {
  readonly format: EditableFormat;
  readonly bytes: Uint8Array;
  /** One per edit, in order: done, with how many places it changed, or why not. */
  readonly results: readonly (
    | { readonly done: true; readonly count: number }
    | {
        readonly done: false;
        readonly why:
          | "not_found"
          | "no_such_sheet"
          | "no_such_slide"
          | "wrong_kind";
      }
  )[];
}

export interface DocumentPort {
  /** Throws a `PortError` with a `document.*` code on a spec it cannot make. */
  render(request: RenderRequest, ctl: Ctl): Promise<RenderedDocument>;
  /** Reads a file this port made, with a parser other than the one that wrote it. */
  readBack(
    file: { readonly format: DocumentFormat; readonly bytes: Uint8Array },
    ctl: Ctl
  ): Promise<DocumentReadBack>;
  /**
   * The theme part and the logo of a deck or a Word file they sent, for a team's kit (TMK2).
   * Throws a `PortError` with `document.unreadable` on a file that is not an Office package.
   */
  readBrand?(
    file: { readonly format: "pptx" | "docx"; readonly bytes: Uint8Array },
    limits: { readonly logoBytes: number; readonly themeChars: number },
    ctl: Ctl
  ): Promise<BrandParts>;
  /** A PDF's form fields, read by a parser (FN9). Empty for a PDF with no form. */
  readForm?(bytes: Uint8Array, ctl: Ctl): Promise<readonly FormField[]>;
  /**
   * The same PDF with these values in its fields, their appearances drawn so any viewer shows
   * them, and what it holds read back from the filled file (FN9). A checkbox takes "on" or "off".
   */
  fillForm?(
    bytes: Uint8Array,
    values: ReadonlyMap<string, string>,
    ctl: Ctl
  ): Promise<FormFill>;
  /** The same Word, Excel or PowerPoint file with these edits made, and what each did (8G). */
  edit?(
    file: { readonly format: EditableFormat; readonly bytes: Uint8Array },
    edits: readonly DocumentEdit[],
    ctl: Ctl
  ): Promise<EditedDocument>;
  /**
   * An invoice as a PDF, laid out from a sheet whose every word and figure is decided already
   * (9B, decision MO6); read it back with `readBack` like any PDF this port makes.
   */
  renderInvoice?(
    request: {
      readonly sheet: InvoiceSheet;
      readonly author: string;
      readonly createdAt: number;
    },
    ctl: Ctl
  ): Promise<RenderedDocument>;
}

/** A name that means the same on every system, made from what it is called. */
export function documentFileName(title: string, format: DocumentFormat) {
  const base = title
    .normalize("NFKD")
    .replaceAll(/[̀-ͯ]/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 60);
  return `${base === "" ? "document" : base}.${format}`;
}

// The look of a file is part of this port's contract, so an adapter reads it from here (THM1).
export {
  defaultModeFor,
  densityRules,
  fontKind,
  pickTheme,
  schemeSlots,
  slideBodyFloorPt,
  theme,
  themeIds,
  themes,
} from "../design/themes";
export type {
  DesignDensity,
  DesignMode,
  SchemeColors,
  Theme,
  ThemeId,
} from "../design/themes";
export { contrast, contrastFloor } from "../design/color";
export type { BrandLook } from "../teams/kit";

/** The theme a spec draws with, and its mode and density, each defaulted (THM3). */
export function lookOf(spec: {
  readonly format: DocumentFormat;
  readonly title: string;
  readonly theme?: ThemeId | undefined;
  readonly mode?: DesignMode | undefined;
  readonly density?: DesignDensity | undefined;
}) {
  const mode = spec.mode ?? defaultModeFor[spec.format];
  return {
    theme: pickTheme({ theme: spec.theme, mode, seed: spec.title }),
    mode,
    density: spec.density ?? "standard",
  } as const;
}
