/**
 * The grounding check (field round 1, B3; decision DLT5): every number on a slide or a sheet must
 * be in what the person said, in what this conversation read, or worked out from those, unless the
 * slide or sheet says its figures are illustrative. It follows SlideLab's finding that numbers are
 * where generated decks go wrong (arXiv 2609.30294); the check is our own code.
 *
 * It fails closed in the honest direction: a number is "invented" only with positive proof that it
 * came from nowhere. What was read is kept as a digest that can say "certainly not in there" and
 * never misses a number it holds (`core/safety/read-digest.ts`), but it remembers numbers of three
 * or more digits only. So a two-digit figure in a conversation that read something cannot be
 * proved invented: it is "unchecked", which is said and never blocks. Pure.
 *
 * Since MFF1 the check holds no file: a Word file's and a PDF's prose and tables and the caption are
 * traced too, a file they sent backs its figures as their words do, and what nothing backs goes
 * with the file, marked (`agent/tools/documents.ts`).
 */
import { z } from "zod";
import { withLinkLabels } from "../ports/document";
import type { DocumentBlock, DocumentSpec } from "../ports/document";
import { digitValue } from "../safety/card-guard";
import { tokensToRemember } from "../safety/saved-text";
import { finding } from "./lint";
import type { DesignFinding } from "./lint";

/** Where a number may have come from, as this conversation has it. */
export interface NumberSources {
  /** What the person typed or said, word for word. */
  readonly own: string;
  /** What was forwarded or heard from a recording, word for word. */
  readonly forwarded: string;
  readonly heard: string;
  /** Whether a read handed the model this token, as `tokensToRemember` writes it. */
  readonly inRead: (token: string) => boolean;
  /** Something was read in this conversation, so a short number could have come from there. */
  readonly readAnything: boolean;
  /** It read something no words of which are on record (a photo, a PDF): nothing can be proved. */
  readonly unseen: boolean;
  /**
   * The words of every file they sent in this conversation, as our reader gave them (MFF2): their
   * own figures, held by value as their words are.
   */
  readonly files?: readonly string[] | undefined;
}

/** One place figures sit together: a slide, a sheet, a page's section or the caption. */
export interface NumberGroup {
  readonly where: string;
  /**
   * A Word file's or a PDF's section, or the caption (MFF8, MFF9): a figure in it may be worked out
   * from any group's backed figures, as a summary or a caption's total is; and only a line that says
   * its figures are illustrative excuses it, never a lone word such as "hypothetical".
   */
  readonly prose?: boolean | undefined;
  /** Every string on it a reader sees. */
  readonly texts: readonly string[];
  /** Numbers held as numbers (a sheet's cells, a chart's values). */
  readonly values?: readonly number[] | undefined;
}

interface Found {
  readonly shown: string;
  readonly value: number;
  readonly digits: string;
}

const scaleOf: ReadonlyMap<string, number> = new Map([
  ["k", 1e3],
  ["m", 1e6],
  ["mn", 1e6],
  ["bn", 1e9],
  ["b", 1e9],
  ["lakh", 1e5],
  ["lakhs", 1e5],
  ["cr", 1e7],
  ["crore", 1e7],
  ["crores", 1e7],
]);

const month =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const day = "\\d{1,2}(?:st|nd|rd|th)?";
const days = `${day}(?:\\s*(?:to|-|–|—)\\s*${day})?`;
/**
 * A day written as a date in words (MFF7): beside a month's name or short form either way round,
 * a range of them ("12 to 15 Dec", "15th of March", "December 12,"), after a weekday ("Friday 19"),
 * an ordinal alone ("the 19th"), and a trip's or a plan's count ("Day 12", "Week 3", "Night 2").
 * Whole month names and their short forms only, so "12 marks" or "15 junk" stay figures.
 */
const dayDates = (): readonly RegExp[] => [
  new RegExp(
    `(?<![\\p{L}\\p{N}])${days}(?:\\s+of)?\\s+${month}\\.?(?![\\p{L}])`,
    "giu"
  ),
  new RegExp(`(?<![\\p{L}])${month}\\.?\\s+${days}(?![\\p{L}\\p{N}])`, "giu"),
  new RegExp(
    `(?<![\\p{L}])(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\\s+(?:the\\s+)?${day}(?![\\p{L}\\p{N}])`,
    "giu"
  ),
  /(?<![\p{L}\p{N}])\d{1,2}(?:st|nd|rd|th)(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}])(?:day|week|night)\s+\d{1,2}(?![\p{L}\p{N}])/giu,
];

/**
 * Dates, times and version-like strings are not figures this check reads; with `inWords`, nor is a
 * day written as a date in words (MFF7): a made "Saturday the 15" is not traced. Their own words are
 * read twice more with those days kept, so their "15 March" backs a made bare "15"; their "15th"
 * does through the letter set apart from its digit ("15 th").
 */
function withoutDatesAndTimes(text: string, inWords = true) {
  const plain = text
    .replaceAll(/\b\d{4}-\d{1,2}-\d{1,2}\b/gu, " ")
    .replaceAll(/\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/gu, " ")
    .replaceAll(/\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/giu, " ");
  return inWords
    ? dayDates().reduce((read, dated) => read.replaceAll(dated, " "), plain)
    : plain;
}

/**
 * Made per call, as `dayDates` is: a /g pattern keeps where it stopped between callers. Digits
 * grouped in thousands or the Indian way are one figure, so "₹12,50,000" is not ₹12 (FDY1), and a
 * currency written as letters, before or after, counts as money: "Rs4,210", "USD 4,210" and "4,210
 * INR" are figures as "$4,210" is. The read digest reads them the same way (`ungrouped` in
 * `core/safety/saved-text.ts`).
 */
const numberPattern = () =>
  /(?<![\p{L}\p{N}.,])((?:[$€£₹¥]|(?:rs\.?|inr|usd|aud|eur|gbp|sgd|aed|nzd|cad)\s?)?)(\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)(?:\.(\d+))?(\s?(?:%|k|mn|m|bn|b|x|lakhs?|crores?|cr|usd|inr|aud|eur|gbp|sgd|aed|nzd|cad)\b|%)?(?![\p{L}\p{N}])/giu;

export function numbersIn(text: string, inWords = true): Found[] {
  const found: Found[] = [];
  for (const match of withoutDatesAndTimes(text, inWords).matchAll(
    numberPattern()
  )) {
    const [shown, money = "", whole = "", fraction, unitRaw] = match;
    const unit = (unitRaw ?? "").trim().toLowerCase();
    const integer = whole.replaceAll(",", "");
    const base = Number(
      `${integer}${fraction === undefined ? "" : `.${fraction}`}`
    );
    if (!Number.isFinite(base)) continue;
    const value = base * (scaleOf.get(unit) ?? 1);
    // A bare small count or a year is not a figure anyone checks.
    const bare = money === "" && unit === "" && fraction === undefined;
    if (bare && base <= 10) continue;
    if (bare && /^(?:19|20)\d{2}$/u.test(integer)) continue;
    found.push({
      shown: shown.trim(),
      value,
      digits: `${integer}${fraction ?? ""}`,
    });
  }
  return found;
}

function near(a: number, b: number) {
  if (a === b) return true;
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return scale > 0 && Math.abs(a - b) / scale <= 0.005;
}

/** A number another one was worked out from: a sum, a difference, a ratio or a share. */
function derivedFrom(
  value: number,
  grounded: readonly number[],
  sums: readonly number[]
) {
  if (sums.some((sum) => near(sum, value))) return true;
  const pool = grounded.slice(0, 80);
  for (const a of pool) {
    for (const b of pool) {
      if (
        near(a + b, value) ||
        near(Math.abs(a - b), value) ||
        near(a * b, value)
      )
        return true;
      if (b !== 0) {
        const ratio = a / b;
        if (
          near(ratio, value) ||
          near(Math.round(ratio * 1000) / 10, value) ||
          near(Math.round(ratio * 100), value)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

const illustrative =
  /\b(?:illustrative|hypothetical|for illustration|example figures|sample data|made-up|not real figures)\b/iu;
/** On a page or in a caption only a line that says its figures are illustrative (MFF9). */
const saysIllustrative =
  /\b(?:(?:figures|numbers|amounts|data)\s+(?:here\s+)?(?:are|is)\s+(?:only\s+)?(?:illustrative|hypothetical|made-up|examples?)|illustrative\s+(?:figures|numbers|amounts|data|only)|for illustration|example figures|sample (?:data|figures)|not real figures)\b/iu;

/** Whether a sorted list holds a value within `near` of this one: a binary search (MFF10). */
function holdsNear(sorted: Float64Array, value: number) {
  const slack = Math.abs(value) * 0.0051;
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sorted[middle] ?? 0) < value - slack) low = middle + 1;
    else high = middle;
  }
  for (let at = low; at < sorted.length; at += 1) {
    const held = sorted[at] ?? 0;
    if (held > value + slack) return false;
    if (near(held, value)) return true;
  }
  return false;
}

export interface GroundingResult {
  readonly invented: readonly {
    readonly where: string;
    readonly shown: string;
  }[];
  readonly unchecked: readonly {
    readonly where: string;
    readonly shown: string;
  }[];
  /** Figures that stood: on their words or files, on a read, or worked out from those (MFF3). */
  readonly backed: number;
}

/**
 * Their words as they may write a figure (MFF4, MFF6): compatibility forms as plain ("１，２００"),
 * any script's digits as ASCII ("१२००", "١٬٢٠٠"), the Arabic decimal sign as a point; a dot, a
 * space, an apostrophe or the Arabic thousands sign between a digit and three more taken out
 * ("1.200 €", "1 200", "1'200"); a comma before one or two last digits read as a decimal point
 * ("12,5", "12,50 €"); and a letter set apart from a digit it touches ("家賃1200円"). Read beside the
 * words as written, so it only ever adds backing: an English "1.200" is 1.2 there and 1200 here, and
 * an English "1,200" keeps its own reading. One pass each, linear in the text's length.
 */
const asTheyWriteIt = (text: string) =>
  text
    .normalize("NFKC")
    .replaceAll(/[^\P{Nd}0-9]/gu, (digit) => digitValue(digit) ?? digit)
    .replaceAll("\u066B", ".")
    .replaceAll(/(?<=\d)[. '\u2019\u066C](?=\d{3}(?!\d))/gu, "")
    .replaceAll(/(?<=\d),(?=\d{1,2}(?!\d))/gu, ".")
    .replaceAll(/(?<=[\p{L}\p{M}])(?=\d)|(?<=\d)(?=[\p{L}\p{M}])/gu, " ");

/** Words read with every comma a gap, so a list "1200,400,90" is its three figures (MFF4, MFF6). */
const commaGaps = (text: string) =>
  asTheyWriteIt(text.replaceAll(/[,\uFF0C]/gu, " , "));

export function groundNumbers(
  groups: readonly NumberGroup[],
  sources: NumberSources
): GroundingResult {
  const theirWords = [
    sources.own,
    sources.forwarded,
    sources.heard,
    ...(sources.files ?? []),
  ].join("\n");
  // Their figures read the base's way, the ways they may write one, and with every comma a gap,
  // each read once and searched by value (MFF10). The second and third keep a day written in words,
  // so it backs a made figure; the made file's own figures still never read one.
  const theirs = Float64Array.from(
    [
      ...numbersIn(theirWords),
      ...numbersIn(asTheyWriteIt(theirWords), false),
      ...numbersIn(commaGaps(theirWords), false),
    ].map((item) => item.value)
  ).toSorted();
  // A negative cell of their debit is theirs, and a cell held as a fraction, a percent column's,
  // is their "42%" (MFF6); a figure written in words is never read a hundred times larger.
  const theirsHold = (value: number, cell: boolean) =>
    holdsNear(theirs, value) ||
    holdsNear(theirs, Math.abs(value)) ||
    (cell &&
      !Number.isInteger(value) &&
      Math.abs(value) < 10 &&
      holdsNear(theirs, Math.abs(value) * 100));
  const readHolds = (item: Found) => {
    const tokens = [...tokensToRemember(item.shown)].filter((token) =>
      /^\d+$/u.test(token)
    );
    return tokens.length > 0 && tokens.every((token) => sources.inRead(token));
  };
  const isGrounded = (item: Found, cell = false) =>
    theirsHold(item.value, cell) || readHolds(item);
  const read = groups.flatMap((group) => {
    const excuse = group.prose === true ? saysIllustrative : illustrative;
    if (group.texts.some((text) => excuse.test(text))) return [];
    const found = [
      // A text whose figures, read the ways they may be written, all stand is backed as a whole:
      // "Miete: 1.200 €" or "Taux : 12,5 %" made from their 1200 or 12.5% (MFF6).
      ...group.texts.flatMap((text) => {
        const strict = numbersIn(text).map((item) => ({
          item,
          grounded: isGrounded(item),
        }));
        if (strict.every((entry) => entry.grounded)) return strict;
        const loose = numbersIn(asTheyWriteIt(text));
        const stands =
          loose.length > 0 && loose.every((item) => isGrounded(item));
        return strict.map((entry) => ({
          item: entry.item,
          grounded: entry.grounded || stands,
        }));
      }),
      ...(group.values ?? [])
        .filter(
          (value) =>
            Number.isFinite(value) &&
            !(Number.isInteger(value) && value >= 0 && value <= 10)
        )
        .map((value) => {
          const item = {
            shown: String(value),
            value,
            digits: String(value).replaceAll(/\D/gu, ""),
          };
          return { item, grounded: isGrounded(item, true) };
        }),
    ];
    const grounded = found
      .filter((entry) => entry.grounded)
      .map((entry) => entry.item.value);
    const total = grounded.reduce((sum, value) => sum + value, 0);
    return [{ group, found, grounded, total }];
  });
  // Every group's backed figures and totals, for a figure worked out across them (MFF8).
  const pooled = read.flatMap((entry) => entry.grounded);
  const totals = [
    ...read.map((entry) => entry.total),
    pooled.reduce((sum, value) => sum + value, 0),
  ];
  const invented: { where: string; shown: string }[] = [];
  const unchecked: { where: string; shown: string }[] = [];
  let backed = 0;
  for (const { group, found, grounded, total } of read) {
    for (const { item, grounded: stood } of found) {
      if (stood || derivedFrom(item.value, grounded, [total])) {
        backed += 1;
        continue;
      }
      // Worked out from another group's figures: a page's summary or the caption's total stands; on
      // a slide or a sheet it may be chance, so it is only untraced, never told (MFF8).
      const across = derivedFrom(item.value, pooled, totals);
      if (across && group.prose === true) {
        backed += 1;
        continue;
      }
      // Positive proof it came from nowhere: nothing was read at all, or the digest, which never
      // misses a number it holds, would hold this one and does not.
      const digestWouldHold = [...tokensToRemember(item.shown)].some((token) =>
        /^\d{3,}$/u.test(token)
      );
      const proved =
        !across &&
        !sources.unseen &&
        (!sources.readAnything || digestWouldHold);
      (proved ? invented : unchecked).push({
        where: group.where,
        shown: item.shown,
      });
    }
  }
  return { invented, unchecked, backed };
}

/** Whether a group is a slide, its notes or a sheet, where examples may be marked so (DOES-4, MFF9). */
const onSlideOrSheet = (where: string) =>
  /^(?:the slide |the notes of the slide |sheet |the sheet$)/u.test(where);

export function groundingFindings(result: GroundingResult): DesignFinding[] {
  const found: DesignFinding[] = [];
  const byPlace = new Map<string, string[]>();
  for (const item of result.invented) {
    byPlace.set(item.where, [...(byPlace.get(item.where) ?? []), item.shown]);
  }
  for (const [where, shown] of byPlace) {
    found.push(
      finding(
        "invented_number",
        where,
        `${[...new Set(shown)].slice(0, 6).join(", ")} is in nothing they said or you read here; ${onSlideOrSheet(where) ? "look it up, take it out, or mark it as illustrative." : "look it up, or take it out if you made it up."}`
      )
    );
  }
  if (result.unchecked.length > 0) {
    found.push(
      finding(
        "number_unchecked",
        "the file",
        `${String(result.unchecked.length)} figures could not be traced either way.`
      )
    );
  }
  return found;
}

// What a reader sees, per slide or sheet --------------------------------------------------------

const textCell = z.string();
const numberCell = z.number();
const textsOf = (cells: readonly unknown[]) =>
  cells.flatMap((cell) => {
    const read = textCell.safeParse(cell);
    return read.success ? [read.data] : [];
  });
const valuesOf = (cells: readonly unknown[]) =>
  cells.flatMap((cell) => {
    const read = numberCell.safeParse(cell);
    return read.success ? [read.data] : [];
  });

/**
 * The figures on each slide or sheet a person reads, for the grounding check (DLT5): every field a
 * renderer draws, so a figure in a stat, a column, a table or a series name is traced as one in a
 * bullet is (FDY1). A slide's notes are their own group: the audience never sees them, so a word
 * there cannot mark the slide's figures as illustrative.
 */
export function numberGroupsOfSpec(spec: DocumentSpec): NumberGroup[] {
  if (spec.format === "pptx") {
    return spec.slides.flatMap((slide) => {
      const where = `the slide "${slide.title.slice(0, 60)}"`;
      const shown: NumberGroup = {
        where,
        texts: [
          slide.title,
          ...slide.bullets,
          ...(slide.stat
            ? [
                slide.stat.value,
                slide.stat.label,
                ...(slide.stat.note ? [slide.stat.note] : []),
              ]
            : []),
          // Each stat card's figure is traced as a stat's is (SXSY1-4).
          ...(slide.stats ?? []).flatMap((card) =>
            [card.value, card.label].concat(card.note ? [card.note] : [])
          ),
          ...(slide.columns ?? []).flatMap((column) =>
            column.heading === undefined
              ? column.bullets
              : [column.heading].concat(column.bullets)
          ),
          ...(slide.table
            ? [...slide.table.columns, ...textsOf(slide.table.rows.flat())]
            : []),
          ...(slide.chart
            ? [
                slide.chart.title,
                ...slide.chart.categories,
                ...slide.chart.series.map((series) => series.name),
              ]
            : []),
        ],
        values: [
          ...(slide.chart?.series.flatMap((series) => series.values) ?? []),
          ...(slide.table ? valuesOf(slide.table.rows.flat()) : []),
        ],
      };
      return slide.notes
        ? [shown, { where: `the notes of ${where}`, texts: [slide.notes] }]
        : [shown];
    });
  }
  if (spec.format === "xlsx") {
    return spec.sheets.map((sheet) => ({
      where: `sheet ${sheet.name}`,
      texts: [
        ...sheet.columns.map((column) => column.header),
        ...textsOf(sheet.rows.flat()),
        ...(sheet.chart ? [sheet.chart.title] : []),
      ],
      values: valuesOf(sheet.rows.flat()),
    }));
  }
  if (spec.format === "csv") {
    return [
      {
        where: "the sheet",
        texts: [...spec.columns, ...textsOf(spec.rows.flat())],
        values: valuesOf(spec.rows.flat()),
      },
    ];
  }
  if (spec.format === "docx" || spec.format === "pdf") {
    return proseGroups(spec.blocks);
  }
  return [];
}

/** A block's words as a reader sees them: a link's label, never its address (SXS1-7). */
function blockTexts(block: DocumentBlock): readonly string[] {
  if (block.type === "bullets") return block.items.map(withLinkLabels);
  if (block.type === "table") {
    return [
      ...block.columns,
      ...textsOf(block.rows.flat()).map(withLinkLabels),
    ];
  }
  return [withLinkLabels(block.text)];
}

/**
 * A Word file's or a PDF's figures, a group to each heading's section (MFF5): its paragraphs,
 * lists, notes and tables, so "illustrative" in one section excuses that section's figures alone.
 */
function proseGroups(blocks: readonly DocumentBlock[]): NumberGroup[] {
  const sections: {
    where: string;
    prose: true;
    texts: string[];
    values: number[];
  }[] = [];
  for (const block of blocks) {
    if (block.type === "heading" || sections.length === 0) {
      sections.push({
        where:
          block.type === "heading"
            ? `the section "${block.text.slice(0, 60)}"`
            : "the document",
        prose: true,
        texts: [],
        values: [],
      });
    }
    const section = sections.at(-1);
    section?.texts.push(...blockTexts(block));
    if (block.type === "table")
      section?.values.push(...valuesOf(block.rows.flat()));
  }
  return sections;
}
