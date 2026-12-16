/**
 * The one reader of figures (decision OWN85): every place that reads a figure a job's worker or a
 * read writes reads it here, by one small grammar, into one normal form. The tool's inputs
 * (`work-out.ts`), the re-derivation of a figure a worker worked out itself, the check on what is
 * said of their own records and the take-out of a figure our code refused all read with it, so
 * "A$15", "AUD 15" and "15 Australian dollars" are one figure everywhere, and no check matches a
 * token another reads apart.
 *
 * The grammar: an amount (a currency mark, code or word, digits with their grouping, a scale and a
 * sign), a per cent, a count and a clock time. What it cannot read one way only is no figure:
 * a decimal comma, a dot before three digits, a number glued to letters it does not read, a scale
 * it does not know, numbers run together by plain spaces. A piece of a date, a range, a version, a
 * link or an id is no figure either. Each token is classed: a figure, not a figure (with why), or
 * unclassed, and a claim's unclassed token is a figure nobody checked, never one that passed.
 *
 * A currency is the one written. A mark only one currency writes is its code ("A$" and "AUD" are
 * AUD). A mark several write ("$", "¥", "Rs", "kr", "dollars", "rupees") is its own unit, the same
 * only as itself, unless the passage it stands in (its sentence) names exactly one currency of
 * that mark in words or by code, standing free of any figure; it is never upgraded from a mark
 * another figure carries or from anything outside its sentence.
 *
 * Pure. Values are exact fractions.
 */

// Exact fractions --------------------------------------------------------------------------------

/** An exact fraction, its denominator above zero and the two with no factor in common. */
export interface Fraction {
  readonly top: bigint;
  readonly bottom: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x === 0n ? 1n : x;
}

export function fraction(top: bigint, bottom = 1n): Fraction {
  if (bottom === 0n) throw new RangeError("A fraction over zero.");
  const sign = bottom < 0n ? -1n : 1n;
  const common = gcd(top, bottom);
  return { top: (sign * top) / common, bottom: (sign * bottom) / common };
}

export const plus = (a: Fraction, b: Fraction) =>
  fraction(a.top * b.bottom + b.top * a.bottom, a.bottom * b.bottom);
export const minus = (a: Fraction, b: Fraction) =>
  fraction(a.top * b.bottom - b.top * a.bottom, a.bottom * b.bottom);
export const times = (a: Fraction, b: Fraction) =>
  fraction(a.top * b.top, a.bottom * b.bottom);
/** Undefined over zero. */
export const over = (a: Fraction, b: Fraction) =>
  b.top === 0n ? undefined : fraction(a.top * b.bottom, a.bottom * b.top);
export const sameValue = (a: Fraction, b: Fraction) =>
  a.top === b.top && a.bottom === b.bottom;

/** A decimal as written, "12.50", as an exact fraction. */
function decimalOf(digits: string): Fraction | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/u.exec(digits);
  if (match === null) return undefined;
  const whole = match[1] ?? "0";
  const part = match[2] ?? "";
  return fraction(BigInt(`${whole}${part}`), 10n ** BigInt(part.length));
}

/** A fraction rounded half away from zero to some decimals, written with its thousands marked. */
function groupedOf(value: Fraction, decimals: number) {
  const scale = 10n ** BigInt(decimals);
  const scaledTop = value.top * scale * 2n;
  const negative = scaledTop < 0n;
  const magnitude = negative ? -scaledTop : scaledTop;
  const units = (magnitude / value.bottom + 1n) / 2n;
  const whole = (units / scale).toString();
  const part = (units % scale).toString().padStart(decimals, "0");
  const grouped = whole.replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const sign = negative && units !== 0n ? "-" : "";
  return decimals === 0 ? `${sign}${grouped}` : `${sign}${grouped}.${part}`;
}

/** The value rounded half away from zero to some decimals, as a fraction. */
export function rounded(value: Fraction, decimals: number) {
  const scale = 10n ** BigInt(decimals);
  const scaledTop = value.top * scale * 2n;
  const negative = scaledTop < 0n;
  const magnitude = negative ? -scaledTop : scaledTop;
  const whole = (magnitude / value.bottom + 1n) / 2n;
  return fraction(negative ? -whole : whole, scale);
}

// Currencies -------------------------------------------------------------------------------------

/**
 * Marks written before a figure that only one currency writes, by their code. A mark not here and
 * not shared below is no currency mark this reads, so a figure carrying it is unclassed.
 */
const ownMarks: ReadonlyMap<string, string> = new Map([
  ["A$", "AUD"],
  ["AU$", "AUD"],
  ["US$", "USD"],
  ["C$", "CAD"],
  ["CA$", "CAD"],
  ["NZ$", "NZD"],
  ["S$", "SGD"],
  ["HK$", "HKD"],
  ["NT$", "TWD"],
  ["MX$", "MXN"],
  ["R$", "BRL"],
  ["€", "EUR"],
  ["£", "GBP"],
  ["₹", "INR"],
  ["₩", "KRW"],
  ["₦", "NGN"],
  ["₱", "PHP"],
  ["฿", "THB"],
  ["₫", "VND"],
  ["₪", "ILS"],
  ["₺", "TRY"],
  ["₽", "RUB"],
  ["₴", "UAH"],
]);

/** Marks several currencies write, each with the codes it may stand for. */
const sharedMarks: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "$",
    new Set([
      "USD",
      "AUD",
      "CAD",
      "NZD",
      "SGD",
      "HKD",
      "TWD",
      "MXN",
      "ARS",
      "CLP",
      "COP",
      "FJD",
      "JMD",
    ]),
  ],
  ["¥", new Set(["JPY", "CNY"])],
  ["Rs", new Set(["INR", "PKR", "LKR", "NPR", "MUR", "SCR"])],
  ["kr", new Set(["SEK", "NOK", "DKK", "ISK"])],
]);

/** Codes a figure may carry before or after it, written in capitals. */
const codes: ReadonlySet<string> = new Set([
  ...ownMarks.values(),
  ...[...sharedMarks.values()].flatMap((each) => Array.from(each)),
  "CHF",
  "AED",
  "SAR",
  "QAR",
  "KWD",
  "ZAR",
  "MYR",
  "IDR",
  "PLN",
  "CZK",
  "HUF",
]);

/** A currency's words after a figure: a word naming the country first names one code. */
const currencyWords: readonly {
  readonly words: RegExp;
  readonly code: string;
}[] = [
  { words: /^(?:australian)\s+dollars?\b/iu, code: "AUD" },
  { words: /^(?:us|u\.s\.|american)\s+dollars?\b/iu, code: "USD" },
  { words: /^(?:canadian)\s+dollars?\b/iu, code: "CAD" },
  { words: /^(?:new zealand)\s+dollars?\b/iu, code: "NZD" },
  { words: /^(?:singapore)\s+dollars?\b/iu, code: "SGD" },
  { words: /^(?:hong kong)\s+dollars?\b/iu, code: "HKD" },
  { words: /^(?:indian)\s+rupees?\b/iu, code: "INR" },
  { words: /^(?:pakistani)\s+rupees?\b/iu, code: "PKR" },
  { words: /^(?:sri lankan)\s+rupees?\b/iu, code: "LKR" },
  { words: /^(?:nepalese|nepali)\s+rupees?\b/iu, code: "NPR" },
  { words: /^euros?\b/iu, code: "EUR" },
  { words: /^pounds? sterling\b/iu, code: "GBP" },
  { words: /^(?:japanese\s+)?yen\b/iu, code: "JPY" },
  { words: /^(?:chinese\s+)?yuan\b|^renminbi\b|^rmb\b/iu, code: "CNY" },
  { words: /^dollars?\b/iu, code: "$" },
  { words: /^rupees?\b/iu, code: "Rs" },
];

/** A currency as written: its code, or a mark several write, by that mark ("$", "Rs"). */
export type Currency = string;

const isShared = (currency: Currency) => sharedMarks.has(currency);

/** Whether a currency could be the other: the same, or a shared mark and one of its codes. */
function couldBeSameCurrency(a: Currency, b: Currency) {
  if (a === b) return true;
  const familyOfA = sharedMarks.get(a);
  const familyOfB = sharedMarks.get(b);
  if (familyOfA !== undefined && familyOfB !== undefined) {
    return [...familyOfA].some((code) => familyOfB.has(code));
  }
  return familyOfA?.has(b) === true || familyOfB?.has(a) === true;
}

// Scales -----------------------------------------------------------------------------------------

/**
 * Scale words a figure may carry after a space or glued to it. Several after one another multiply
 * ("lakh crore" is 10^12, "hundred thousand" 10^5).
 */
const scaleWords: ReadonlyMap<string, bigint> = new Map([
  ["thousand", 1_000n],
  ["thousands", 1_000n],
  ["million", 1_000_000n],
  ["millions", 1_000_000n],
  ["mn", 1_000_000n],
  ["mio", 1_000_000n],
  ["billion", 1_000_000_000n],
  ["billions", 1_000_000_000n],
  ["bn", 1_000_000_000n],
  ["mrd", 1_000_000_000n],
  ["trillion", 1_000_000_000_000n],
  ["trillions", 1_000_000_000_000n],
  ["tn", 1_000_000_000_000n],
  ["lakh", 100_000n],
  ["lakhs", 100_000n],
  ["lac", 100_000n],
  ["lacs", 100_000n],
  ["crore", 10_000_000n],
  ["crores", 10_000_000n],
  ["hundred", 100n],
]);

/** One letter that scales a figure only glued to it: "45k", "A$2M", "US$3B", "$1.2T". */
const scaleLetters: ReadonlyMap<string, bigint> = new Map([
  ["k", 1_000n],
  ["m", 1_000_000n],
  ["b", 1_000_000_000n],
  ["t", 1_000_000_000_000n],
]);

/**
 * Words some pages write as a scale whose size differs by language or market ("mil" is a thousand
 * in Spanish and a million in English finance; "arab" a hundred crore): beside a figure, it is no
 * figure, never one read without it.
 */
const unsureScales: ReadonlySet<string> = new Set([
  "mil",
  "mille",
  "milliard",
  "milliards",
  "arab",
  "kharab",
  "lk",
  "bil",
  "bln",
  "mln",
  "tril",
  // "CR" is a credit on a bank statement as often as a crore, and "mm" millimetres as often as a
  // million (sb-fix-1, F6).
  "cr",
  "mm",
]);

// Figures ----------------------------------------------------------------------------------------

export type FigureKind = "money" | "percent" | "count" | "time";

/** A figure in its normal form. */
export interface Figure {
  readonly kind: FigureKind;
  /** Signed. A per cent as its fraction (14% is 0.14); a time as minutes after midnight. */
  readonly value: Fraction;
  /** Money's currency as written: a code, or a shared mark by itself. */
  readonly currency?: Currency | undefined;
  /** The decimals it is written to, after its scale: "A$3,750" 0, "18.4%" 1, "A$2.5 million" 0. */
  readonly decimals: number;
}

/** The periods a figure may be for, as the grammar reads them after a figure ("A$9 a month"). */
export const periods = [
  "hour",
  "day",
  "week",
  "month",
  "quarter",
  "year",
] as const;
export type Period = (typeof periods)[number];

/**
 * An unread period phrase whole, lower case and its spaces as one, so two periods the reader does
 * not read are never the same by a first word alone ("every 2 weeks", "every 2 months", sc-fix).
 */
const phraseOf = (found: string) =>
  found.trim().toLowerCase().replaceAll(/\s+/gu, " ");

/**
 * A rate in German, French, Spanish, Italian, Portuguese or Dutch right after a figure (figr5): the
 * word for "per" of each language and its period's noun, "pro Monat", "par an", "al mes", "al
 * mese", "ao ano", "per maand", or a slash before a period's noun ("20 €/Monat", "$20/mes": after a
 * slash "mes" is no English word, figr5-fix1). A word English also writes alone ("an", "tag",
 * "dag", "mes") is read otherwise only after its own language's "per". Italian's "per ora" is "for
 * now" as often as "an hour", so it is not read.
 */
const otherRate = new RegExp(
  String.raw`^\s?(?:(?:pro|je|im)\s(stunde|tag|woche|monat|quartal|jahr)|par\s(heure|jour|semaine|mois|trimestre|an|année)|(?:por|al|a\sla)\s(hora|día|semana|mes|trimestre|año)|(?:al|all['’]|a)\s?(giorno|settimana|mese|trimestre|anno)|(?:por|ao|à)\s(hora|dia|semana|mês|trimestre|ano)|per\s(uur|dag|maand|kwartaal|jaar)|\/\s?(stunde|woche|monat|quartal|jahr|heure|jour|semaine|mois|année|hora|día|semana|mes|año|giorno|settimana|mese|anno|mês|maand|kwartaal|jaar))(?![\p{L}])`,
  "iu"
);

/** A period's adverb in those languages: "monatlich", "mensuel", "mensual", "mensile", "maandelijks". */
const otherAdverb =
  /^\s?(stündlich|wöchentlich|monatlich|vierteljährlich|jährlich|hebdomadaire|mensuel(?:le)?(?:ment)?|trimestriel(?:le)?(?:ment)?|annuel(?:le)?(?:ment)?|semanal(?:mente)?|mensual(?:mente)?|mensal(?:mente)?|trimestral(?:mente)?|anual(?:mente)?|settimanale|mensile|trimestrale|annuale|wekelijks|maandelijks|jaarlijks)(?![\p{L}])/iu;

/** The period a word of `otherRate` or `otherAdverb` names, by its stem; undefined for any other. */
function periodOfOther(word: string): Period | undefined {
  const plain = word.toLowerCase();
  const stems: readonly (readonly [Period, RegExp])[] = [
    ["hour", /^(?:stund|stünd|heure|hora|uur)/u],
    ["day", /^(?:tag|jour|día|dia|giorno|dag)/u],
    [
      "week",
      /^(?:woche|wöchentlich|semaine|hebdomadaire|semana|semanal|settimana|wekelijks)/u,
    ],
    ["month", /^(?:monat|mois|mensu|mes|mês|mensal|mensile|maand)/u],
    ["quarter", /^(?:quartal|vierteljährlich|trimestr|kwartaal)/u],
    [
      "year",
      /^(?:jahr|jährlich|an$|année|annuel|año|anual|anno|annuale|ano$|jaar)/u,
    ],
  ];
  return stems.find(([, stem]) => stem.test(plain))?.[0];
}

/**
 * A period written right after a figure, as a rate of it (sb-fix-1, F3): "a month", "per month",
 * "/mo", "per user per month", "monthly", "an hour". A count of periods ("2 days") is no period of
 * a figure, and a period anywhere else in the sentence is not this figure's.
 *
 * A period phrase the reader does not read one way (sb-fix-3, the fifth check's low): a count of
 * periods it is for ("for 3 months", "per 6 months", "every 2 weeks"), a period it has no name for
 * ("a fortnight"), or a period that says when rather than how often ("a month ago", "a year
 * earlier"): `unread`, so no period is taken for it, by the reader or from a worker.
 */
function periodAfter(
  after: string
):
  | { readonly per: Period }
  | { readonly unread: true; readonly phrase: string }
  | undefined {
  const nouns = String.raw`hours?|hrs?|days?|weeks?|wks?|months?|mos?|mths?|quarters?|qtrs?|years?|yrs?|annum`;
  const counted = new RegExp(
    String.raw`^\s?(?:(?:per|\/)\s?[\p{L}-]+\s?)?(?:for|per|every|each|\/)\s?(?:\d+|[\p{L}]+)[\s-](?:${nouns})(?![\p{L}])`,
    "iu"
  );
  const unnamed =
    /^\s?(?:(?:per|\/)\s?[\p{L}-]+\s?)?(?:a|an|per|each|every|\/)\s?(?:fortnights?|semesters?|terms?|seasons?|cycles?)(?![\p{L}])/iu;
  const rate = new RegExp(
    String.raw`^\s?(?:(?:per|\/)\s?[\p{L}-]+\s?)?(?:a|an|per|each|every|\/)\s?(${nouns})(?![\p{L}])`,
    "iu"
  );
  const adverb =
    /^\s?(hourly|daily|weekly|monthly|quarterly|yearly|annually)(?![\p{L}])/iu;
  const unreadFound = counted.exec(after) ?? unnamed.exec(after);
  if (unreadFound !== null) {
    return { unread: true, phrase: phraseOf(unreadFound[0]) };
  }
  // A rate in the other languages whose pages we read (figr5, the figures verifier's low): "20 €
  // pro Monat", "20 € par an", "20 € al mes", "€ 20 per maand", "monatlich". Never a word English
  // writes for something else, so a period is read only where one is written.
  const other = otherRate.exec(after) ?? otherAdverb.exec(after);
  // One group alone matches, and `join` writes an unmatched one as nothing.
  const its = periodOfOther(other?.slice(1).join("") ?? "");
  if (its !== undefined) return { per: its };
  const found = rate.exec(after) ?? adverb.exec(after);
  const word = found?.[1]?.toLowerCase();
  if (found === null || word === undefined) return undefined;
  // A period that says when, not how often: "a month ago". These words only ever leave a period
  // unread, never read one.
  const past = after.slice(found[0].length);
  const when =
    /^\s(?:ago|earlier|later|before|back|since|prior)(?![\p{L}])/iu.exec(past);
  if (when !== null) {
    return { unread: true, phrase: phraseOf(`${found[0]}${when[0]}`) };
  }
  if (word.startsWith("h")) return { per: "hour" };
  if (word.startsWith("d")) return { per: "day" };
  if (word.startsWith("w")) return { per: "week" };
  if (word.startsWith("m")) return { per: "month" };
  if (word.startsWith("q")) return { per: "quarter" };
  return { per: "year" };
}

/** A figure where a text writes it. */
export interface Located extends Figure {
  readonly at: number;
  readonly end: number;
  /** As the text writes it. */
  readonly written: string;
  /**
   * Its currency as settled by a code attached to that very figure ("$20 (SGD)", "AUD $20"): a
   * shared mark's one code then; otherwise the currency as written (sb-fix-1, F7). Never from a
   * code elsewhere in its sentence, which may be another figure's.
   */
  readonly settled?: Currency | undefined;
  /** The period written right after it, where one is ("A$9 a month"). */
  readonly per?: Period | undefined;
  /**
   * A period phrase right after it the reader does not read one way ("A$99 for 3 months", "A$30 a
   * fortnight", "A$2,000 a month ago", sb-fix-3): no period is its, and none is taken from a worker.
   */
  readonly perUnread?: true | undefined;
  /**
   * The word right after it that the reader did not read as part of it, lower case ("₹10 hazaar",
   * "$1.5 grand", "€2 Tsd.", "A$15 for", sb-fix-3, the fifth check's medium): it may be a scale or
   * a unit of a size this reader does not know, so code never holds it the same as a figure
   * written with another word or none after it (`sameAfter`), and the decision layer is told of it
   * (`exactlyOf`). No list of words decides it.
   */
  readonly after?: string | undefined;
  /**
   * The units, periods and bases written after it in its own clause, up to the next figure
   * (`unitsAhead`, fx-final): "12 full weeks" writes week, "$20 billed monthly" month, "A$20 a
   * month per user" month and user, "1.299,00 € incl. VAT" incl and vat. Two figures stand one on
   * the other by form only where they write the same (`sameAfter`).
   */
  readonly ahead?: string | undefined;
  /**
   * The units, periods and bases the rest of its sentence writes past its own clause, up to the
   * next figure (`unitsBeyond`, fd-fix, OWN191): "$20/user/month (billed monthly)" month,
   * "$20/mo on the annual plan" year. A claim that writes any stands only on a source that writes
   * the very same there (`sameAfter`).
   */
  readonly beyond?: string | undefined;
  /**
   * Every word the rest of its sentence writes past its own clause, up to the next number, lower
   * case (`spanBeyond`, fd-close OWN197): where nothing reads the words after code, a claim's must
   * each be among its source's there (`beyondWordsHeld`), so "GST included" never stands on "plus
   * GST", nor "refundable" on "non-refundable". Undefined where it writes none.
   */
  readonly beyondWords?: readonly string[] | undefined;
  /** The words the sentences after it write, up to the next number (`spanBeyond`, OWN197). */
  readonly beyondLater?: readonly string[] | undefined;
  /**
   * `beyondLater` by sentence, in order (OWN232): which source sentence a claim's later words were
   * written in, so a negation is held only within the sentences that carry the claim's words.
   */
  readonly beyondSentences?: readonly (readonly string[])[] | undefined;
  /**
   * The step its written digits are exact to, in its own value: "A$3.8k" 100, "A$3,700" 100 (two
   * noughts or more at its end may be rounding), "A$15" 1, "18.4%" 0.001. For taking out a refused
   * figure the safe way, a rounded form of it included, never for saying one (sb-fix-2).
   */
  readonly step?: Fraction | undefined;
  /**
   * Where it is one side of a rate the text states as one ("US$1 = A$1.52"): the same mark on both
   * sides, so only such a pair divides as two currencies (sb-fix-1, F10).
   */
  readonly rate?: string | undefined;
}

/** Why a number-like token is no figure, though the reader knows what it is. */
type NotFigure = "date" | "range" | "version" | "id" | "link" | "ordinal";
/** Why a number-like token is no figure the reader could class: a claim's is unchecked. */
type Unclassed =
  | "decimal_comma"
  | "dot_thousands"
  | "glued"
  | "unsure_scale"
  | "unknown_mark"
  | "run"
  /** A currency or time sign beside it the reader does not attach: "300 aud", "1730 hrs". */
  | "loose_mark"
  /** Digits grouped by a mark no market here reads one way: "1'234.50". */
  | "group_mark"
  /**
   * A number in words, or a scale word standing alone ("three thousand dollars", "a dozen",
   * "half of"): the reader reads no number in words, so a claim's is a figure nobody checked
   * (sb-fix-2). Only ever a refusal.
   */
  | "number_word"
  /** A sign the reader cannot read one way only: "–A$5,000", "A$20 (US$13)", "5,000-". */
  | "sign";

export type Token =
  | { readonly class: "figure"; readonly figure: Located }
  | {
      readonly class: "range_end";
      readonly figure: Located;
    }
  | {
      readonly class: "not_figure";
      readonly why: NotFigure;
      readonly written: string;
      readonly at: number;
      readonly end: number;
      /** A date read whole, day, month, year and weekday as written (sb-fix-2). */
      readonly date?: DateForm | undefined;
    }
  | {
      readonly class: "unclassed";
      readonly why: Unclassed;
      readonly written: string;
      readonly at: number;
      readonly end: number;
      /**
       * The value its digits would have, where only a sign beside it went unread ("15 aud"): for
       * taking out a refused figure the safe way, never for saying one.
       */
      readonly loose?: Fraction | undefined;
      /**
       * The values its digits could have, where only their grouping went unread ("12,50" is 12.5
       * or 1250): for taking out a refused figure the safe way, never for saying one (sb-fix-2).
       */
      readonly either?: readonly Fraction[] | undefined;
      /** Whether a currency mark or code stands right beside it: only then is `either` money. */
      readonly marked?: boolean | undefined;
      /** Whether a per cent's sign the reader did not attach follows it ("18,4 %", "40 pct"). */
      readonly percentish?: boolean | undefined;
    };

/**
 * A date as written, read whole (sb-fix-2, the fourth check's high on their own records): its day,
 * month and year where written, and its weekday where written or, for a whole date, as the
 * calendar has it. "12 January 2026" and "12 December 2026" are two dates, never one by digits.
 */
export interface DateForm {
  readonly year?: number | undefined;
  readonly month?: number | undefined;
  readonly day?: number | undefined;
  /** 0 for Sunday to 6 for Saturday. */
  readonly weekday?: number | undefined;
  /** A numeric date whose day and month could be either way round ("12/11/2026"): as written. */
  readonly either?: string | undefined;
}

const monthName =
  /(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?/iu;
const monthBefore = new RegExp(`(?:^|[^\\p{L}])${monthName.source}\\s*$`, "iu");
const monthAfter = new RegExp(
  `^(?:st|nd|rd|th)?\\s*(?:of\\s+)?${monthName.source}(?![\\p{L}])`,
  "iu"
);

// Dates, read whole (sb-fix-2) ------------------------------------------------------------------

const monthWords = String.raw`jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?`;
const weekdayWords = String.raw`mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?`;
const monthsInOrder = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;
const weekdaysInOrder = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
] as const;

const monthNumber = (word: string) => {
  const piece = word.slice(0, 3).toLowerCase();
  const at = monthsInOrder.findIndex((month) => month === piece);
  return at === -1 ? undefined : at + 1;
};
const weekdayNumber = (word: string) => {
  const piece = word.slice(0, 3).toLowerCase();
  const at = weekdaysInOrder.findIndex((day) => day === piece);
  return at === -1 ? undefined : at;
};

/** Digits as a number, where any. */
const numberOf = (digits: string | undefined) =>
  digits === undefined ? undefined : Number(digits);

/** A year as written, two digits read in this century. */
const yearOf = (digits: string | undefined) => {
  const value = numberOf(digits);
  return value === undefined
    ? undefined
    : digits?.length === 2
      ? 2000 + value
      : value;
};

/** The weekday of a whole date, as the calendar has it; undefined for no such day. */
function weekdayOfDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.getUTCDay()
    : undefined;
}

/** A date's form from its pieces, undefined where they make no day of the calendar. */
function dateForm(pieces: {
  readonly year?: number | undefined;
  readonly month?: number | undefined;
  readonly day?: number | undefined;
  readonly weekday?: number | undefined;
}): DateForm | undefined {
  const { year, month, day, weekday } = pieces;
  if (month !== undefined && (month < 1 || month > 12)) return undefined;
  if (day !== undefined && (day < 1 || day > 31)) return undefined;
  const calendar =
    year !== undefined && month !== undefined && day !== undefined
      ? weekdayOfDate(year, month, day)
      : undefined;
  if (year !== undefined && month !== undefined && day !== undefined) {
    if (calendar === undefined) return undefined;
    // A weekday written beside a whole date that the calendar has otherwise is no date code reads.
    if (weekday !== undefined && weekday !== calendar) return undefined;
  }
  return { year, month, day, weekday: weekday ?? calendar };
}

/**
 * Every date a text writes, read whole, with where it stands: an ISO date ("2026-11-30"), a
 * numeric one ("30/12/2026", "12.11.2026"), a day and a month by name with a year and a weekday
 * where written ("Sat 12 December 2026", "December 12, 2026", "12th of Dec"), a month and a year,
 * and a month's or a weekday's name standing alone, capitalised ("in December", "on Sunday").
 */
function datesIn(text: string): readonly {
  readonly at: number;
  readonly end: number;
  readonly written: string;
  readonly date: DateForm | undefined;
}[] {
  const found: {
    readonly at: number;
    readonly end: number;
    readonly written: string;
    readonly date: DateForm | undefined;
  }[] = [];
  const free = (at: number, end: number) =>
    found.every((each) => end <= each.at || at >= each.end);
  const add = (at: number, written: string, date: DateForm | undefined) => {
    const end = at + written.length;
    if (free(at, end)) found.push({ at, end, written, date });
  };
  for (const match of text.matchAll(
    /(?<![\d/.-])(\d{4})-(\d{1,2})-(\d{1,2})(?![\d])/gu
  )) {
    add(
      match.index,
      match[0],
      dateForm({
        year: numberOf(match[1]),
        month: numberOf(match[2]),
        day: numberOf(match[3]),
      })
    );
  }
  for (const match of text.matchAll(
    /(?<![\d/.,-])(\d{1,2})([/.])(\d{1,2})\2(\d{4}|\d{2})(?![\d/.]\d|\d)/gu
  )) {
    const [, a = "", sep, b = "", y] = match;
    if (sep === "." && y?.length !== 4) continue;
    const first = Number(a);
    const second = Number(b);
    const date =
      first > 12
        ? dateForm({ year: yearOf(y), month: second, day: first })
        : second > 12
          ? dateForm({ year: yearOf(y), month: first, day: second })
          : {
              either: `${String(first)}/${String(second)}/${String(yearOf(y))}`,
            };
    add(match.index, match[0], date);
  }
  const weekdayBefore = String.raw`(?:(?<weekday>${weekdayWords})\.?,?\s+(?:the\s+)?)?`;
  for (const match of text.matchAll(
    new RegExp(
      String.raw`(?<![\p{L}\d])${weekdayBefore}(?<day>\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?<month>${monthWords})(?![\p{L}])\.?(?:,?\s+(?<year>\d{4})(?!\d))?`,
      "giu"
    )
  )) {
    const groups = match.groups ?? {};
    add(
      match.index,
      match[0],
      dateForm({
        year: numberOf(groups.year),
        month: monthNumber(groups.month ?? ""),
        day: numberOf(groups.day),
        weekday:
          groups.weekday === undefined
            ? undefined
            : weekdayNumber(groups.weekday),
      })
    );
  }
  for (const match of text.matchAll(
    new RegExp(
      String.raw`(?<![\p{L}])${weekdayBefore}(?<month>${monthWords})(?![\p{L}])\.?\s+(?<day>\d{1,2})(?:st|nd|rd|th)?(?![\d])(?:,?\s+(?<year>\d{4})(?!\d))?`,
      "giu"
    )
  )) {
    const groups = match.groups ?? {};
    add(
      match.index,
      match[0],
      dateForm({
        year: numberOf(groups.year),
        month: monthNumber(groups.month ?? ""),
        day: numberOf(groups.day),
        weekday:
          groups.weekday === undefined
            ? undefined
            : weekdayNumber(groups.weekday),
      })
    );
  }
  for (const match of text.matchAll(
    new RegExp(
      String.raw`(?<![\p{L}])(?<month>${monthWords})(?![\p{L}])\.?,?\s+(?<year>\d{4})(?!\d)`,
      "giu"
    )
  )) {
    const groups = match.groups ?? {};
    add(
      match.index,
      match[0],
      dateForm({
        year: numberOf(groups.year),
        month: monthNumber(groups.month ?? ""),
      })
    );
  }
  // A month's or a weekday's name standing alone, capitalised as a name is: "May" of "you may"
  // and "sat" of "we sat" are words, never dates.
  for (const match of text.matchAll(
    new RegExp(
      String.raw`(?<![\p{L}])(?:(?<weekday>${weekdayWords})|(?<month>${monthWords}))(?![\p{L}])`,
      "giu"
    )
  )) {
    const word = match[0];
    if (!/^\p{Lu}/u.test(word)) continue;
    const groups = match.groups ?? {};
    // A three-letter piece standing alone is a date only as a full name or an abbreviation with
    // a stop: "Sun" may be a name, "Wed." is a weekday.
    const whole =
      word.length > 3 || text.slice(match.index + word.length).startsWith(".");
    if (!whole) continue;
    add(
      match.index,
      word,
      groups.weekday === undefined
        ? dateForm({ month: monthNumber(groups.month ?? "") })
        : dateForm({ weekday: weekdayNumber(groups.weekday) })
    );
  }
  return found;
}

/**
 * Whether a date a claim writes is stated by a date a source writes (sb-fix-2): every piece the
 * claim gives the source gives the same, a weekday by the source's own or by the calendar's for
 * its whole date; a numeric date that could be read either way only as the same written. A date
 * read in no form is the same only as written.
 */
function sameDate(
  claimed: DateForm | undefined,
  stated: DateForm | undefined,
  writtenClaimed: string,
  writtenStated: string
) {
  if (claimed === undefined || stated === undefined) {
    return plain(writtenClaimed) === plain(writtenStated);
  }
  if (claimed.either !== undefined || stated.either !== undefined) {
    return claimed.either !== undefined && claimed.either === stated.either;
  }
  const fields = ["year", "month", "day", "weekday"] as const;
  return fields.every(
    (field) => claimed[field] === undefined || claimed[field] === stated[field]
  );
}

// Numbers in words (sb-fix-2) ------------------------------------------------------------------

/**
 * Numbers and scales in words, and the words that multiply or share a figure out: for refusing
 * only (a claim of their own records that says one names a figure nobody checked), never for
 * reading one.
 */
const numberWords = () =>
  new RegExp(
    String.raw`(?<![\p{L}\p{M}])(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|trillions?|lakhs?|crores?|dozens?|half|halves|twice|thrice|double|triple|quadruple)(?![\p{L}\p{M}])`,
    "giu"
  );

/** The mark a no-break or thin space between digit groups is held as, since NFKC makes it plain. */
const groupSpace = "";

/**
 * A decimal digit of any script as its ASCII digit (sc-fix): Unicode writes each script's digits
 * as ten code points in a run from its nought, so a digit's value is how far it stands from the
 * first digit of its run, counted in tens. "₹४९९" reads as "₹499". Never a value of its own: the
 * reader then reads it as it reads any digits, and a figure written so is never passed unread.
 */
function asciiDigit(digit: string) {
  const at = digit.codePointAt(0) ?? 0;
  let start = at;
  while (start > 0 && /\p{Nd}/u.test(String.fromCodePoint(start - 1))) {
    start -= 1;
  }
  return String((at - start) % 10);
}

/**
 * Every minus as "-", a no-break or thin space as `groupSpace`, then NFKC, and every decimal digit
 * of any script as its ASCII digit.
 */
export function normalised(text: string) {
  return (
    text
      .replaceAll(/[    ]/gu, groupSpace)
      // A footnote's raised or lowered digit is a mark, never a digit of the figure it sits on
      // (fx-final, the final verifier's low): "$49¹" is $49 and a note, never $491.
      .replaceAll(/[\u00B9\u00B2\u00B3\u2070-\u2079\u2080-\u2089]/gu, "\u2020")
      .normalize("NFKC")
      .replaceAll(/[^\P{Nd}0-9]/gu, asciiDigit)
      // The Arabic decimal and thousands marks, as the digits beside them are read.
      .replaceAll("٫", ".")
      .replaceAll("٬", ",")
      .replaceAll(/[−‒‐‑]/gu, "-")
      .replaceAll(/[—]/gu, "–")
  );
}

/** A clock time at a place, "11:55 pm", "23:55", "9.30am", "11pm". */
const clock =
  /^(?<hour>\d{1,2})(?:[:.](?<minute>\d{2}))?\s?(?<half>[ap]\.?m\.?)(?![\p{L}])|^(?<hour24>\d{1,2}):(?<minute24>\d{2})(?![\d:])/iu;

/** The digits of a figure as written: grouped, plain, with a decimal part. */
const coreDigits = /^\d+(?:[,.\uE000]\d+)*/u;

/**
 * A mark before the digits at the end of a text, and a minus between it and them: "A$", "US$ ",
 * "Rs. ", "AUD ", "€", "A$-", "AUD -".
 */
const markBefore =
  /(?:(?<![\p{L}])(?<letters>[A-Z]{1,3})\$|(?<symbol>[$€£₹¥₩₦₱฿₫₪₺₽₴])|(?<![\p{L}])(?<rs>Rs\.?|kr\.?)|(?<![\p{L}])(?<code>[A-Z]{3}))\s?(?<sign>-\s?)?$/u;

/** A currency mark written after a figure: "300€", "300 €", "500 Rs", "300 $". */
const markAfter =
  /^\s?(?<mark>[$€£₹¥₩₦₱฿₫₪₺₽₴]|Rs\.?|kr\.?)(?![\p{L}\p{N}])(?!\s?\d)/u;

/**
 * A sign beside a figure that says what it is, which this reader does not attach (sb-fix-1, F1): a
 * currency code in small letters ("300 aud"), a per cent or a clock's word it does not read ("40
 * pct", "1730 hrs", "5 o'clock"), money's slang. A figure beside one is unclassed, never a count.
 * Only ever a refusal.
 */
const looseWord =
  /^\s?(?:pc|pct|bps|percentage\s+points?|pp|pts?|hrs?|o['’]?clock|bucks|quid|grand|rs\.?|kr\.?)(?![\p{L}])/iu;
const looseCode = /^\s?([A-Za-z]{3})(?![\p{L}])/u;

/** The word right after a space at the start of a text, where one is. */
const spacedWord = (after: string) => /^\s([\p{L}\p{M}]+)/u.exec(after)?.[1];

/**
 * The word right after a figure that its phrase did not take, lower case, a dot after it kept
 * ("tsd."), read by its form alone: letters after one space, not after a stop, a comma or a
 * bracket. Undefined where none.
 */
export const wordAfterOf = (after: string) => {
  // A word after a space or a slash, an abbreviation's inner dots kept ("p.a.", "p.m.").
  const word = String.raw`[\p{L}\p{M}](?:[\p{L}\p{M}'’]|\.(?=[\p{L}\p{M}]))*\.?`;
  // A word joined by a hyphen too (fx-final): "3-year" and "3-month" are never one by nothing.
  // A word on the next line is read as the figure's too (figr5-fix1, FR5-11): by form nothing
  // tells a qualifier written there ("A$50\nper person", "$40\noff") from the next item ("₹12,999\nIn
  // stock"), so the bare figure is refused by form and goes to a reading where one exists.
  const first = new RegExp(String.raw`^(?:\s|\s?\/\s?|-)(${word})`, "u").exec(
    after
  );
  const said = first?.[1]?.toLowerCase();
  if (first === null || said === undefined) return undefined;
  const slashed = /^\s?\//u.test(after) ? "/" : "";
  // After a word the period grammar joins a figure to what it is for by ("a", "per", "for"), the
  // word after it too (sc-fix): "A$50 per night" and "A$50 per person" are never one by "per".
  if (!/^(?:a|an|per|each|every|for)$/u.test(said)) return `${slashed}${said}`;
  const second = /^[\s-]([\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.,-]*)/u.exec(
    after.slice(first[0].length)
  )?.[1];
  return second === undefined
    ? `${slashed}${said}`
    : `${slashed}${said} ${second.toLowerCase().replace(/[.,]$/u, "")}`;
};

/**
 * The word after a figure as two are compared (figr5, the figures verifier's low): without a final
 * stop, which may be its sentence's ("10% off." of "10% off") or its abbreviation's ("tsd."), and
 * either way names the same word. "" where there is none. The word itself is kept as written, so
 * the decision layer is told of it as written (`exactlyOf`).
 */
export const wordAfterForm = (word: string | undefined) =>
  (word ?? "").replace(/\.$/u, "");

/** Short and other forms of a unit word, as `unitOf` names them. */
const unitNames: ReadonlyMap<string, string> = new Map([
  ["monthly", "month"],
  ["annually", "year"],
  ["annual", "year"],
  ["yearly", "year"],
  ["annum", "year"],
  ["p.a", "year"],
  ["pa", "year"],
  ["p.m", "month"],
  ["weekly", "week"],
  ["daily", "day"],
  ["nightly", "night"],
  ["hourly", "hour"],
  ["quarterly", "quarter"],
  ["fortnightly", "fortnight"],
  ["hrs", "hour"],
  ["hr", "hour"],
  ["mins", "minute"],
  ["min", "minute"],
  ["yrs", "year"],
  ["yr", "year"],
  ["mos", "month"],
  ["mo", "month"],
  ["mths", "month"],
  ["mth", "month"],
  ["wks", "week"],
  ["wk", "week"],
  ["people", "person"],
  ["pax", "person"],
  ["children", "child"],
  ["including", "incl"],
  ["inc", "incl"],
  ["excluding", "excl"],
  ["ex", "excl"],
  ["kilometres", "km"],
  ["kilometers", "km"],
  ["kilometre", "km"],
  ["kilometer", "km"],
  ["miles", "mi"],
  ["mile", "mi"],
  ["metres", "m"],
  ["meters", "m"],
  ["metre", "m"],
  ["meter", "m"],
]);

/** A unit, period or basis word, as `unitsAhead` names it; undefined for any other word. */
export function unitOf(word: string): string | undefined {
  const plain = word.toLowerCase().replace(/\.$/u, "");
  const found = unitNames.get(plain);
  if (found !== undefined) return found;
  const single = plain.replace(/(?<=[a-z]{3})s$/u, "");
  return /^(?:second|minute|hour|day|night|week|fortnight|month|quarter|year|decade|semester|term|person|guest|adult|child|user|seat|member|head|unit|room|ticket|license|licence|total|incl|excl|gst|vat|tax|km|mi|m|kg|g|lb|gb|tb|mb|mg|ml|l)$/u.test(
    single
  )
    ? single
    : undefined;
}

/**
 * The units, periods and bases a figure's own clause writes after it (fx-final, the final
 * verifier's medium): every word up to the end of its clause (a stop, a comma, a colon, a new line)
 * or the next number, at most eight words, that names a unit, a period or a basis ("full weeks",
 * "billed monthly", "for the first year", "per seat annually", "incl. VAT"), in order, joined by a
 * space. Undefined where it writes none. Read by form, never by meaning: it only ever holds two
 * figures apart.
 */
export function unitsAhead(after: string): string | undefined {
  const { found } = clauseAhead(after);
  return found.length === 0 ? undefined : found.join(" ");
}

/** A word as `unitsAhead` reads one: letters, an abbreviation's inner dots kept, and a final dot. */
const aheadWord =
  /^[\s-]*([\p{L}\p{M}](?:[\p{L}\p{M}'’]|\.(?=[\p{L}\p{M}]))*\.?)/u;

/**
 * The units of a figure's own clause, and where in `after` that reading stopped: at the first word
 * that is neither a unit nor a word read past, at a comma, a bracket or another mark, or where its
 * sentence ended (`ended`).
 */
function clauseAhead(after: string) {
  // Words that join a figure to what it is for, or qualify it, and are read past.
  const past =
    /^(?:a|an|the|per|each|every|for|of|off|more|extra|full|whole|working|business|calendar|consecutive|additional|billed|paid|charged|first|last|next|plus|only|just|about|around|up|to|over|within)$/u;
  const found: string[] = [];
  // A sign the figure is written with comes first ("9,90 € a month"): what is after it is read.
  let rest = after.replace(/^\s?\p{Sc}+/u, "").replace(/^\s?\//u, " ");
  let ended = false;
  for (let at = 0; at < 8; at += 1) {
    const next = aheadWord.exec(rest);
    if (next === null) break;
    const written = next[1] ?? "";
    const unit = unitOf(written);
    if (unit !== undefined) found.push(unit);
    // The first word that is neither a unit nor a word read past is what the figure counts or
    // is said of ("users", "warranty", "price"): the figure's own phrase ends there.
    // A word read past with the stop that ends its sentence is read past too ("10% off.").
    else if (!past.test(written.toLowerCase().replace(/\.$/u, ""))) break;
    rest = rest.slice(next[0].length);
    // A stop after a word that is no unit's short form ends the sentence ("month." ends it,
    // "mo." does not; fd-close, the verifier's low: "$20/user/month. Billed annually." is a month).
    // A short form's stop ends nothing, even before a capital (figr5's FR5-5 withdrawn, FR5-15):
    // the sentence after it would go uncompared ("$20/mo. Billed monthly." of "Billed annually.").
    if (written.endsWith(".") && !shortForm(written, unit)) {
      ended = true;
      break;
    }
    if (!/^(?:\s|\s?\/\s?|-)/u.test(rest)) break;
    rest = rest.replace(/^\s?\/\s?/u, " ");
  }
  return { found, stop: Math.max(0, after.length - rest.length), ended };
}

/**
 * What the rest of a sentence may say of a figure's basis past its own clause (fd-fix, OWN191): a
 * period it is billed or paid for, and whether a charge is in it or not. Another unit there (a
 * tax, a user, a seat) may be another noun's ("for 25 users includes GST" is the price's GST), so
 * only these are read there; each is held all the same within the figure's own clause.
 */
const basisBeyond: ReadonlySet<string> = new Set([
  "hour",
  "day",
  "night",
  "week",
  "fortnight",
  "month",
  "quarter",
  "year",
  "incl",
  "excl",
]);

/**
 * Whether a word written with a stop is a unit's short form, whose stop is no sentence's end
 * (fd-close, the figures verifier's low): one with a stop inside it ("p.a."), one shorter than its
 * unit's name ("mo.", "yrs.", "hrs."), or "incl." and "excl.", whose names are short forms
 * themselves. "month.", "year." and "days." end their sentence.
 */
function shortForm(written: string, unit: string | undefined) {
  if (unit === undefined) return false;
  const plain = written.toLowerCase().replace(/\.$/u, "");
  return (
    plain.includes(".") ||
    plain.length < unit.length ||
    ((unit === "incl" || unit === "excl") && plain === unit)
  );
}

/**
 * What the rest of a figure's sentence writes past its own clause (fd-fix, OWN191; fd-close,
 * OWN197, the figures verifier's mediums): read past brackets, commas, colons and the words a
 * basis is introduced by, to the end of the sentence or the next number. `units`: every period
 * and every "including" or "excluding" there, in order (`basisBeyond`: "$20/user/month (billed
 * monthly)" writes month past its clause, "$20/mo on the annual plan" year, "$2,000 monthly,
 * excluding bills" excl). `words`: every word there, lower case, for where nothing reads the words
 * after code (`beyondWordsHeld`). `toNumber`: whether it stopped at the next number in the same
 * sentence, at `numberAt` in `after`. Read by form, never by meaning: it only ever holds two
 * figures apart.
 */
function spanBeyond(after: string) {
  const clause = clauseAhead(after);
  const units: string[] = [];
  const words: string[] = [];
  const later: string[] = [];
  const sentences: string[][] = [];
  // Whether the next word of `later` opens a sentence of its own.
  let opens = true;
  let rest = after.slice(clause.stop);
  // Units and `words` are read to the end of its sentence alone; `later` on past it, through the
  // sentences after it that write no number, so "Pro: $20/user/month. Billed monthly." never stands
  // on "Billed annually." where nothing reads the words after code.
  let inSentence = !clause.ended;
  let toNumber = false;
  let numberAt = -1;
  for (let at = 0; at < 60; at += 1) {
    const gap = /^[^\p{L}\p{M}]*/u.exec(rest)?.[0] ?? "";
    const number = gap.search(/\p{N}/u);
    const stop = gap.search(/[.!?;\n]/u);
    // The next figure ends what is its; the end of its sentence ends its units.
    if (number !== -1) {
      if (inSentence && (stop === -1 || number < stop)) {
        toNumber = true;
        numberAt = after.length - rest.length + number;
      }
      break;
    }
    if (stop !== -1) {
      inSentence = false;
      opens = true;
    }
    // A word with its hyphens, whole: "non-refundable" is never "refundable".
    const next = beyondWord.exec(rest.slice(gap.length));
    if (next === null) break;
    const written = next[0];
    const parts = written.split("-");
    if (inSentence) {
      for (const part of parts) {
        const unit = unitOf(part);
        if (unit !== undefined && basisBeyond.has(unit)) units.push(unit);
      }
    }
    const word = written.toLowerCase().replace(/\.$/u, "");
    if (inSentence) words.push(word);
    else {
      later.push(word);
      if (opens || sentences.length === 0) sentences.push([]);
      sentences.at(-1)?.push(word);
      opens = false;
    }
    rest = rest.slice(gap.length + written.length);
    const last = parts.at(-1) ?? "";
    if (written.endsWith(".") && !shortForm(last, unitOf(last))) {
      inSentence = false;
      opens = true;
    }
  }
  return {
    units: units.length === 0 ? undefined : units.join(" "),
    words,
    later,
    sentences,
    toNumber,
    numberAt,
  };
}

/** A word as `spanBeyond` reads one: letters, inner hyphens and stops kept, and a final stop. */
const beyondWord = /^[\p{L}\p{M}](?:[\p{L}\p{M}'’]|[-.](?=[\p{L}\p{M}]))*\.?/u;

/**
 * The periods and bases the rest of a figure's sentence writes past its own clause (`spanBeyond`),
 * joined by a space; undefined where it writes none. A claim that writes any must write the very
 * ones its source writes there (`sameAfter`); one that writes none leaves them out, as a period may
 * be left out.
 */
export function unitsBeyond(after: string): string | undefined {
  return spanBeyond(after).units;
}

/**
 * Whether the words a claim's figure writes past its own clause are its source's figure's there
 * (fd-close, OWN197, the figures verifier's medium), for where nothing reads the words after code:
 * to the end of its sentence or the next number, the very same words; in the sentences after it, up
 * to the next number, words its source writes after it. "$20 a month, GST included" never stands
 * on "$20 a month, plus GST", "(before tax)" on "(after tax)", "$500 deposit, refundable" on
 * "non-refundable" or "not refundable". No closed list of words: any word that differs holds it. A
 * claim that writes none there stands as before, as a period may be left out.
 */
export function beyondWordsHeld(
  claimed: Pick<Located, "beyondWords" | "beyondLater" | "beyondSentences">,
  stated: Pick<Located, "beyondWords" | "beyondLater" | "beyondSentences">
) {
  const own = new Set(claimed.beyondWords ?? []);
  const theirs = new Set(stated.beyondWords ?? []);
  // In its own sentence: none, or the very words its source writes there, no more and no fewer, so
  // a word the source writes and the claim drops ("not refundable") holds it too.
  const inSentence =
    own.size === 0 ||
    (own.size === theirs.size && [...own].every((word) => theirs.has(word)));
  // In the sentences after it, up to the next number: each a word its source writes after it.
  const later = claimed.beyondLater ?? [];
  const after = new Set([...theirs, ...(stated.beyondLater ?? [])]);
  if (!inSentence || !later.every((word) => after.has(word))) return false;
  // And where it writes words in a later sentence, a negation held both ways (nx-figures, OWN215,
  // the figures verifier's low): "Bills included." never stands on "Bills not included.", nor
  // "Refundable." on "non-refundable", since the later words alone are a subset check. Only within
  // the source's sentences that carry that sentence's words (OWN232): those holding all of them,
  // or, where none does, every one holding any of them. A negation the source writes in a sentence
  // the claim leaves out ("Bills included. No pets allowed.") is no part of what the claim says.
  const theirSentences = [
    [...theirs],
    ...(stated.beyondSentences ?? [stated.beyondLater ?? []]),
  ].filter((sentence) => sentence.length > 0);
  const ownSentences = claimed.beyondSentences ?? [later];
  // The figure's own sentence is always what the claim says of it: a negation the source writes
  // there must be the claim's too, wherever it writes it ("A$500. Refundable." never stands on
  // "A$500, non-refundable. Refundable: shoes and bags.").
  const written = negationsOf([...own, ...later]);
  if (
    later.length > 0 &&
    ![...negationsOf([...theirs])].every((each) => written.has(each))
  ) {
    return false;
  }
  return ownSentences.every((sentence) => {
    if (sentence.length === 0) return true;
    const whole = theirSentences.filter((each) =>
      sentence.every((word) => each.includes(word))
    );
    const carrying =
      whole.length > 0
        ? whole
        : theirSentences.filter((each) =>
            sentence.some((word) => each.includes(word))
          );
    return (
      carrying.length > 0 &&
      carrying.every((each) => negationsHeld(sentence, each))
    );
  });
}

/**
 * The negations a run of words writes, by form (nx-figures, OWN215): "not" and its "n't", "no",
 * "non-" before a word, "without", "never", "none", "nor", "neither", "cannot", and the same in
 * the other languages whose pages we read (German, French, Spanish, Italian, Portuguese, Dutch,
 * Hindi). Each by the form it is written in, so "no" is never "not". Only ever holds two apart.
 */
function negationsOf(words: readonly string[]) {
  const found = new Set<string>();
  for (const word of words) {
    const plainWord = word.toLowerCase().replaceAll("’", "'");
    if (negationWords.has(plainWord)) found.add(plainWord);
    if (plainWord.endsWith("n't") || plainWord === "cannot") found.add("not");
    const [head, ...rest] = plainWord.split("-");
    if (rest.length > 0 && head !== undefined && negationHeads.has(head)) {
      found.add(`${head}-`);
    }
  }
  return found;
}

/** Whole words that negate, by form, in each language whose pages we read (OWN215). */
const negationWords: ReadonlySet<string> = new Set([
  // English
  "not",
  "no",
  "non",
  "none",
  "nor",
  "neither",
  "never",
  "without",
  "nothing",
  // German
  "nicht",
  "kein",
  "keine",
  "keinen",
  "keiner",
  "keines",
  "ohne",
  "nie",
  // French
  "ne",
  "n'",
  "pas",
  "sans",
  "aucun",
  "aucune",
  "jamais",
  // Spanish, Italian, Portuguese
  "sin",
  "nunca",
  "ningún",
  "ninguna",
  "senza",
  "mai",
  "não",
  "sem",
  "nenhum",
  "nenhuma",
  // Dutch
  "niet",
  "geen",
  "zonder",
  "nooit",
  // Hindi
  "नहीं",
  "बिना",
  "न",
  // Hindi and Urdu in Latin letters, as people write them (OWN240)
  "nahi",
  "nahin",
  "bina",
  // Swedish, Danish, Norwegian (OWN240)
  "inte",
  "ingen",
  "ikke",
  "uden",
  "utan",
  "uten",
  // Words that turn or cut what they stand by, held as a negation is (OWN240): "Bills hardly ever
  // included", "Bills included except electricity". Only ever holds a claim back.
  "hardly",
  "barely",
  "scarcely",
  "except",
  "excluding",
  "unless",
]);

/** Heads that negate the word they are joined to by a hyphen: "non-refundable", "no-show". */
const negationHeads: ReadonlySet<string> = new Set(["non", "no"]);

/**
 * Whether two runs of words hold the same negations (OWN215): each one either writes, the other
 * writes too, by form. Where either writes a word of a script other than Latin the other does not,
 * our code cannot tell what it says, so they are held apart and the decision layer reads them.
 */
function negationsHeld(claimed: readonly string[], stated: readonly string[]) {
  const own = negationsOf(claimed);
  const theirs = negationsOf(stated);
  if (own.size !== theirs.size || ![...own].every((each) => theirs.has(each))) {
    return false;
  }
  const ownWords = new Set(claimed);
  const theirWords = new Set(stated);
  return (
    claimed.every((word) => !otherScript(word) || theirWords.has(word)) &&
    stated.every((word) => !otherScript(word) || ownWords.has(word))
  );
}

/**
 * A text's figures with a basis written once at the end of their sentence (fd-close, OWN197, the
 * figures verifier's medium): each earlier figure in that sentence that writes none past its own
 * clause takes the last figure's, so "Pro is $20 a month and Team is $40 a month, billed monthly"
 * says monthly of Pro's $20 too, and never stands on a page where Pro's $20 is billed annually. Only
 * along figures each of which runs to the very next one, so it never reaches another sentence.
 */
function withSentenceBasis(
  tokens: readonly Token[],
  spans: ReadonlyMap<number, ReturnType<typeof spanBeyond>>
): readonly Token[] {
  const placed = tokens
    .flatMap((token) =>
      token.class === "figure" || token.class === "range_end"
        ? [token.figure]
        : []
    )
    .toSorted((a, b) => a.at - b.at);
  const inherited = new Map<number, string>();
  let run: Located[] = [];
  for (const [place, figure] of placed.entries()) {
    run.push(figure);
    const span = spans.get(figure.at);
    const next = placed[place + 1];
    // It runs on to the very next figure: the number its span stopped at starts that figure.
    const runsOn =
      span?.toNumber === true &&
      next !== undefined &&
      next.at <= figure.end + span.numberAt &&
      next.end > figure.end + span.numberAt;
    if (runsOn) continue;
    const basis = span?.toNumber === false ? figure.beyond : undefined;
    if (basis !== undefined) {
      for (const each of run.slice(0, -1)) {
        if (each.beyond === undefined) inherited.set(each.at, basis);
      }
    }
    run = [];
  }
  if (inherited.size === 0) return tokens;
  return tokens.map((token) =>
    (token.class === "figure" || token.class === "range_end") &&
    inherited.has(token.figure.at)
      ? {
          ...token,
          figure: { ...token.figure, beyond: inherited.get(token.figure.at) },
        }
      : token
  );
}

/**
 * Money named in words with no figure beside it (fx-final, the final verifier's medium): a
 * currency's sign or word, in any language this reader knows of ("Euro", "rupees", "रुपये"), with
 * no digit of any script within a word of it, so its amount is written in words the reader may
 * not read ("dreihundert Euro", "पाँच सौ रुपये", "ninety bucks"). Only ever a refusal.
 */
export function moneyInWords(text: string) {
  const plain = text.normalize("NFKC");
  const marks =
    /\p{Sc}|(?<![\p{L}])(?:dollars?|bucks|euros?|pounds?|quid|yen|yuan|francs?|rupees?|rupaye|rs\.?|lakhs?|crores?|रुपये|रुपए|रुपया|रुपयों|लाख|करोड़|हज़ार|हजार)(?![\p{L}])/giu;
  for (const found of plain.matchAll(marks)) {
    const at = found.index;
    const near = plain.slice(Math.max(0, at - 16), at + found[0].length + 16);
    if (!/\p{Nd}/u.test(near)) return true;
  }
  return false;
}

/**
 * A word with a letter of a script other than Latin (Devanagari, Han, Arabic ...): beside an
 * amount, a scale or a unit this reader does not read ("₹1.2 करोड़", "¥5 万"), so no figure
 * (sb-fix-2). Only ever a refusal.
 */
const otherScript = (word: string) =>
  /\p{L}/u.test(word) && !/^[\p{Script=Latin}\p{M}]+$/u.test(word);

/**
 * Whether a text writes a word of a script other than Latin (fx-final): a number in its words is
 * one this reader does not read ("पाँच सौ", "五百"), so a claim with one is asked whole.
 */
export const writesOtherScript = (text: string) =>
  (text.normalize("NFKC").match(/[\p{L}\p{M}]+/gu) ?? []).some(otherScript);

/**
 * Currencies whose markets group thousands with commas and write decimals with a dot, by the mark
 * written before a figure: only beside one is a lone comma group of three ("A$1,200") read as
 * thousands (sb-fix-2). Anything else ("1,659 €", "€1,659") stays unclassed unless the page shows
 * its grouping.
 */
const commaGroupingMarks: ReadonlySet<string> = new Set([
  "AUD",
  "USD",
  "CAD",
  "NZD",
  "SGD",
  "HKD",
  "TWD",
  "MXN",
  "GBP",
  "INR",
  "PKR",
  "LKR",
  "NPR",
  "JPY",
  "CNY",
  "KRW",
  "PHP",
  "THB",
  "NGN",
  "ILS",
  "MYR",
  "AED",
  "SAR",
  "QAR",
  "KWD",
  "$",
  "¥",
  "Rs",
]);

/**
 * Whether a page shows it groups thousands with commas (sb-fix-2): a figure with two comma groups
 * or more, India's grouping, or a decimal written with a dot.
 */
const showsCommaGrouping = (text: string) =>
  /(?<![\d,.])\d{1,3}(?:,\d{3}){2,}(?![\d,])|(?<![\d,])\d{1,2},\d{2},\d{3}(?!\d)|(?<![\d,.])\d+\.\d{1,2}(?![\d.,])/u.test(
    text
  );

/** A single letter after a space that may scale a figure, whose size the reader cannot be sure of. */
const scaleLike = /^\s([kKmMbBtTlL])(?![\p{L}\p{N}-])/u;

/** A mark a range's other end may carry, before its digits. */
const rangeMark = String.raw`(?:(?:[A-Z]{1,3})?[$€£₹¥]|Rs\.?\s?|[A-Z]{3}\s)?`;
/** "to" written between two dashes, as a range joins its ends ("3-to-5 days", figr5). */
const dashedTo = String.raw`[-–]to[-–]`;
const rangeAfter = new RegExp(
  String.raw`^\s?(?:${dashedTo}|[-–~]|to)\s?${rangeMark}-?\d`,
  "u"
);
const rangeBefore = new RegExp(
  String.raw`\d[%\p{L}.]{0,8}\s?(?:${dashedTo}|[-–~]|to)\s?${rangeMark}$`,
  "u"
);
/**
 * A range's far end joined by "-to-" (figr5): "3-to-" before "5" is no id's letters. Its first end
 * is a number of its own (figr5-fix1, FR5-14): "QF1-to-5" is an id's digits, never a range.
 */
const dashedToBefore = new RegExp(
  String.raw`(?<![\p{L}\p{N}])\d[\d.,]*[%\p{L}.]{0,8}${dashedTo}${rangeMark}$`,
  "u"
);
const betweenBefore = new RegExp(String.raw`between\s+${rangeMark}$`, "iu");
const betweenAndBefore = new RegExp(
  String.raw`between\s+\S+\s+and\s+${rangeMark}$`,
  "iu"
);

/**
 * The value of a figure's digits by their grouping: a comma or a no-break space grouping three
 * digits (or India's two then three), a dot before the decimals. A decimal comma, a dot before
 * exactly three digits, or a comma group in a text that writes decimal commas is no reading.
 */
function digitsValue(
  digits: string,
  commaDecimals: boolean,
  /** Whether the page or the figure's own mark shows commas group thousands (sb-fix-2). */
  commaGroups: boolean
): { readonly value: Fraction } | { readonly why: Unclassed } {
  const read = (plain: string) => {
    const value = decimalOf(plain);
    return value === undefined ? { why: "glued" as const } : { value };
  };
  if (/^\d+$/u.test(digits)) return read(digits);
  // A comma after a lone nought is a decimal comma ("0,599"); one group of three alone ("1,659")
  // is thousands only where the page or the mark shows it, never by guess.
  if (/^0,\d+$/u.test(digits)) return { why: "decimal_comma" };
  if (/^\d{1,3},\d{3}$/u.test(digits) && !commaGroups) {
    return { why: "decimal_comma" };
  }
  const western = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u;
  const indian = /^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?$/u;
  const spaced = /^\d{1,3}(?:\uE000\d{3})+(?:\.\d+)?$/u;
  if (western.test(digits) || indian.test(digits)) {
    return commaDecimals
      ? { why: "decimal_comma" }
      : read(digits.replaceAll(",", ""));
  }
  if (spaced.test(digits)) return read(digits.replaceAll(groupSpace, ""));
  if (/^\d+\.\d+$/u.test(digits)) {
    // "1.500" is a thousand and a half on a page that groups by dots: no reading either way.
    return /^[1-9]\d{0,2}\.\d{3}$/u.test(digits)
      ? { why: "dot_thousands" }
      : read(digits);
  }
  if (digits.includes(",") && !(digits.split(",").at(-1) ?? "").includes(".")) {
    return { why: "decimal_comma" };
  }
  return { why: /\.\d+,/u.test(digits) ? "decimal_comma" : "dot_thousands" };
}

/** Whether a text writes a decimal comma anywhere, as some markets do: then no comma groups. */
function writesDecimalCommas(text: string) {
  return /(?<![\d,.])\d{1,3}(?:\.\d{3})+,\d{1,2}(?!\d)|(?<![\d,.])\d+,\d{1,2}(?![\d,])/u.test(
    text
  );
}

/** The step written digits are exact to, after their scale and as a per cent's fraction. */
function stepOf(digits: string, scale: bigint, percent: boolean) {
  const places = decimalsOf(digits);
  const whole = digits.replaceAll(/[^\d.]/gu, "").split(".")[0] ?? "";
  const noughts =
    places === 0 && scale === 1n ? (/0{2,}$/u.exec(whole)?.[0].length ?? 0) : 0;
  const unit = times(
    fraction(scale * 10n ** BigInt(noughts), 10n ** BigInt(places)),
    percent ? fraction(1n, 100n) : fraction(1n)
  );
  return unit;
}

function decimalsOf(digits: string) {
  const part = /\.(\d+)$/u.exec(digits)?.[1];
  return part === undefined ? 0 : part.length;
}

/** Digits, dashes and slashes running on either side of a token: "2026-11-30", "1300-123-456". */
function joinedRun(text: string, at: number, end: number) {
  let start = at;
  while (start > 0 && /[\d/-]/u.test(text[start - 1] ?? "")) start -= 1;
  let stop = end;
  while (stop < text.length && /[\d/-]/u.test(text[stop] ?? "")) stop += 1;
  return text.slice(start, stop).replaceAll(/^[-/]+|[-/]+$/gu, "");
}

/**
 * An id's whole joined run (fd-fix, OWN192): from the start of the word its digits are joined to
 * ("northwind/app#42", "INV-4500", "QF12", "#48213") to the end of what is glued after them
 * ("SKU-12B"), with a mark it opens on that no id writes first (a dash, a slash, a dot) left out.
 */
function idRunOf(text: string, at: number, end: number) {
  let start = at;
  while (start > 0 && /[\p{L}\p{N}_#/.-]/u.test(text[start - 1] ?? "")) {
    start -= 1;
  }
  while (start < at && /[-/._]/u.test(text[start] ?? "")) start += 1;
  let stop = end;
  while (stop < text.length && /[\p{L}\p{N}_]/u.test(text[stop] ?? "")) {
    stop += 1;
  }
  return { written: text.slice(start, stop), at: start, end: stop };
}

/**
 * Whether a claim's id is a source's, as written (fd-fix, OWN192): the very same reference without
 * regard to case, or the source's with its owner left out where it is joined by a slash or a "#"
 * ("app#42" or "#42" of "northwind/app#42"). Never by its digits alone: "web#42" is not
 * "app#42", "ENG-12" not "OPS-12", "F12" not "QF12".
 */
/** An id as two are compared: lower case, no space. */
const idForm = (written: string) =>
  written.toLowerCase().replaceAll(/\s+/gu, "");

function sameId(claimed: string, stated: string) {
  const said = idForm(claimed);
  const written = idForm(stated);
  if (said === written) return true;
  if (said === "" || !written.endsWith(said)) return false;
  // Only the owner is left out: a claim that writes an owner of its own writes it whole
  // (fd-close OWN198: "o/repo#7" is never "org/o/repo#7").
  if (said.includes("/")) return false;
  return (
    said.startsWith("#") || written[written.length - said.length - 1] === "/"
  );
}

/** Why a token joined to digits by dashes or slashes is no figure, or undefined for a range. */
function joinedAs(run: string): NotFigure | "range" | undefined {
  if (!/[-/]/u.test(run)) return undefined;
  if (/\//u.test(run) || /-.*-/u.test(run) || /^\d{4}-\d{1,2}$/u.test(run)) {
    return "date";
  }
  return "range";
}

/**
 * Every number-like token of a text, classed. A figure carries its normal form and where it
 * stands; a range's ends are classed apart, so a read's never stands as a figure alone. A figure is
 * a count only where nothing beside it is a currency or a time sign the reader failed to attach:
 * a mark after it ("300€") is its currency, a minus between a mark and it ("A$-300") its sign, and
 * a sign it does not read ("300 aud", "40 pct", "1730 hrs") leaves it unclassed (sb-fix-1, F1).
 */
export function tokensOf(given: string): readonly Token[] {
  const text = normalised(given);
  const commaDecimals = writesDecimalCommas(text);
  const pageGroups = showsCommaGrouping(text);
  const links = [
    ...text.matchAll(
      /https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+\.[\w.-]+|\+\d[\d ()-]{6,}\d/gu
    ),
  ].map((found) => [found.index, found.index + found[0].length] as const);
  const inLink = (at: number) =>
    links.some(([start, stop]) => at >= start && at < stop);
  const tokens: Token[] = [];
  // Each figure's reading of the rest of its sentence, by where it starts (OWN197).
  const beyondSpans = new Map<number, ReturnType<typeof spanBeyond>>();
  const shown = (words: string) => words.replaceAll(groupSpace, " ");
  // Dates first, each read whole: no piece of one is a figure or a date of its own (sb-fix-2).
  const dates = datesIn(text).filter(({ at }) => !inLink(at));
  for (const date of dates) {
    tokens.push({
      class: "not_figure",
      why: "date",
      written: date.written,
      at: date.at,
      end: date.end,
      date: date.date,
    });
  }
  const dateAt = (at: number) =>
    dates.find((date) => at >= date.at && at < date.end);
  for (const found of text.matchAll(
    /(?<![\p{L}])(noon|midday|midnight)(?![\p{L}])/giu
  )) {
    const word = (found[1] ?? "").toLowerCase();
    tokens.push({
      class: "figure",
      figure: {
        kind: "time",
        value: fraction(word === "midnight" ? 0n : 720n),
        decimals: 0,
        at: found.index,
        end: found.index + found[0].length,
        written: found[0],
      },
    });
  }
  // A clock time in words ("half past five", "five o'clock", "seven pm"): a time the reader does
  // not read, so a claim that says one is unchecked, never passed (sb-fix-1, F1).
  const hourWords = String.raw`one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve`;
  for (const found of text.matchAll(
    new RegExp(
      String.raw`(?<![\p{L}])(?:(?:half|quarter)\s+(?:past|to)\s+(?:${hourWords})|(?:${hourWords})\s*(?:o['’]?\s?clock|[ap]\.?m\.?))(?![\p{L}])`,
      "giu"
    )
  )) {
    tokens.push({
      class: "unclassed",
      why: "loose_mark",
      written: found[0],
      at: found.index,
      end: found.index + found[0].length,
    });
  }
  let next = 0;
  for (const found of text.matchAll(/\d+/gu)) {
    if (found.index < next) continue;
    const at = found.index;
    const inDate = dateAt(at);
    if (inDate !== undefined) {
      next = inDate.end;
      continue;
    }
    const rest = text.slice(at);
    const before = text.slice(Math.max(0, at - 32), at);
    const notFigure = (
      why: NotFigure,
      written: string,
      from: number,
      to: number
    ) => {
      tokens.push({ class: "not_figure", why, written, at: from, end: to });
    };
    const unclassed = (
      why: Unclassed,
      written: string,
      from: number,
      to: number,
      loose?: Fraction
    ) => {
      tokens.push({
        class: "unclassed",
        why,
        written: shown(written),
        at: from,
        end: to,
        loose,
      });
    };
    if (inLink(at)) {
      next = at + found[0].length;
      notFigure("link", found[0], at, next);
      continue;
    }
    // A clock time.
    const time = clock.exec(rest);
    // Never a piece of a longer number ("12:30:45", "1.9:30") or an amount ("$5:00"); a label's
    // colon and a space before it ("Openingstijden: 7:00") are no part of it (sb-fix-3).
    if (time !== null && !/(?:[\d.,:]|[$€£₹¥]\s?)$/u.test(before)) {
      const groups = time.groups ?? {};
      const hour = Number(groups.hour ?? groups.hour24);
      const minute = Number(groups.minute ?? groups.minute24 ?? "0");
      const half = groups.half?.toLowerCase().replaceAll(".", "");
      next = at + time[0].length;
      const valid =
        minute < 60 &&
        (half === undefined ? hour < 24 : hour >= 1 && hour <= 12);
      if (!valid) {
        unclassed("glued", time[0], at, next);
        continue;
      }
      const hours =
        half === undefined ? hour : (hour % 12) + (half === "pm" ? 12 : 0);
      tokens.push({
        class: "figure",
        figure: {
          kind: "time",
          value: fraction(BigInt(hours * 60 + minute)),
          decimals: 0,
          at,
          end: next,
          written: time[0],
        },
      });
      continue;
    }
    // Digits grouped by a mark no market here reads one way: "CHF 1'234.50", "1_000".
    const grouped = /^\d+(?:[,.'’_\uE000⁄]\d+)*/u.exec(rest)?.[0] ?? found[0];
    if (/['’_]/u.test(grouped)) {
      next = at + grouped.length;
      unclassed("group_mark", grouped, at, next);
      continue;
    }
    // A fraction as one sign, which NFKC writes with a fraction slash ("1½" is "11⁄2"): no
    // reading of its digits is one figure (sb-fix-3).
    if (grouped.includes("⁄")) {
      next = at + grouped.length;
      unclassed("glued", grouped, at, next);
      continue;
    }
    const digits = coreDigits.exec(rest)?.[0] ?? found[0];
    let end = at + digits.length;
    next = end;
    // Its currency mark, written before it, and a minus between the two.
    const mark = markBefore.exec(before);
    const markGroups = mark?.groups ?? {};
    const raw =
      markGroups.letters !== undefined
        ? `${markGroups.letters}$`
        : markGroups.rs !== undefined
          ? markGroups.rs.replace(/\.$/u, "")
          : (markGroups.symbol ?? markGroups.code);
    let currency: Currency | undefined;
    if (raw !== undefined) {
      currency =
        ownMarks.get(raw) ??
        (sharedMarks.has(raw) ||
        (markGroups.code !== undefined && codes.has(raw))
          ? raw
          : undefined);
      if (currency === undefined && markGroups.code === undefined) {
        unclassed(
          "unknown_mark",
          `${mark?.[0] ?? ""}${digits}`,
          at - (mark?.[0].length ?? 0),
          end
        );
        continue;
      }
    }
    // A currency sign or a short code in capitals right before it that this reader does not know
    // ("৳500", "R 500", "RM 500"), or brackets between a mark and it ("A$(5,000)"): its currency
    // goes unread, so it is no count (sb-fix-2).
    const percentNext = /^\d*(?:[,.]\d+)*\s?(?:%|per\s?cent|percent)/iu.test(
      text.slice(at)
    );
    if (
      mark === null ||
      (markGroups.code !== undefined && currency === undefined && !percentNext)
    ) {
      const sign = mark === null && /\p{Sc}\s?$/u.test(before);
      const letters = /(?<![\p{L}\p{N}])([A-Z]{1,3})\s$/u.exec(before)?.[1];
      if (
        sign ||
        (letters !== undefined && !codes.has(letters) && !percentNext)
      ) {
        next = end;
        unclassed(
          "unknown_mark",
          `${sign ? "" : (letters ?? "")}${digits}`,
          at,
          end
        );
        continue;
      }
      if (
        mark === null &&
        /(?:\p{Sc}|(?<![\p{L}])[A-Z]{3})\s?\($/u.test(before)
      ) {
        next = end;
        unclassed("sign", digits, at, end);
        continue;
      }
    }
    const markText = currency === undefined ? "" : (mark?.[0] ?? "");
    const signed = currency !== undefined && markGroups.sign !== undefined;
    const markShown = signed
      ? markText
          .slice(0, markText.length - (markGroups.sign ?? "").length)
          .trimEnd()
      : markText;
    const start = at - markText.length;
    const beforeMark = text.slice(Math.max(0, start - 32), start);
    let written = `${markShown}${digits}`;
    // A version: dots between three groups or more, "17.2.1". Behind a currency mark it is money
    // grouped by dots, "€1.234.567", which no reading here takes one way.
    if (/^\d+(?:\.\d+){2,}$/u.test(digits)) {
      if (currency === undefined) notFigure("version", digits, at, end);
      else unclassed("dot_thousands", written, start, end);
      continue;
    }
    // Joined before it to letters or a "#": an id ("INV-4500", "COVID-19", "A1", "#48213") or a
    // version ("v2.5"); to digits by dashes or slashes, a date, or a range's end.
    const joined = joinedAs(joinedRun(text, at, end));
    if (joined === "date") {
      notFigure("date", written, start, end);
      next = at + digits.length;
      continue;
    }
    if (
      /[\p{L}\p{N}_]$|\p{L}[-#]$|#$/u.test(beforeMark) &&
      joined !== "range" &&
      !dashedToBefore.test(beforeMark)
    ) {
      const why: NotFigure = /(?<![\p{L}])[vV]$/u.test(beforeMark)
        ? "version"
        : "id";
      if (why === "id") {
        // An id is its whole joined run as written (fd-fix, OWN192, the figures verifier's
        // medium): the letters, hyphen and "owner/repo" before its digits and what is glued after
        // them, so "northwind/web#42" is never "northwind/app#42", "ENG-12" never "OPS-12" and
        // "QF12" never "VA1234" (`sameId`).
        const run = idRunOf(text, start, end);
        notFigure("id", shown(run.written), run.at, run.end);
        next = run.end;
        continue;
      }
      notFigure(why, written, start, end);
      continue;
    }
    const reading = digitsValue(
      digits,
      commaDecimals,
      pageGroups || (currency !== undefined && commaGroupingMarks.has(currency))
    );
    if ("why" in reading) {
      // The values its digits could have, for taking out a refused figure the safe way.
      const either = [
        decimalOf(digits.replaceAll(",", "")),
        decimalOf(digits.replaceAll(".", "").replace(",", ".")),
      ].filter((value): value is Fraction => value !== undefined);
      const following = text.slice(end);
      const code = /^\s?([A-Z]{3})(?![\p{L}])/u.exec(following)?.[1];
      tokens.push({
        class: "unclassed",
        why: reading.why,
        written: shown(written),
        at: start,
        end,
        either:
          reading.why === "decimal_comma" || reading.why === "dot_thousands"
            ? either
            : undefined,
        marked:
          currency !== undefined ||
          markAfter.test(following) ||
          (code !== undefined && codes.has(code)),
        percentish: /^\s?(?:%|per\s?cent|percent|pc|pct)(?![\p{L}])/iu.test(
          following
        ),
      });
      continue;
    }
    const { value } = reading;
    let after = text.slice(end);
    let scale = 1n;
    let scaled = false;
    let unsure = false;
    // A scale glued to it, or a scale word after it.
    const glued = /^[\p{L}\p{M}]+/u.exec(after)?.[0];
    if (glued !== undefined) {
      const lower = glued.toLowerCase();
      const letter = scaleLetters.get(lower);
      const word = scaleWords.get(lower);
      if (/^(?:st|nd|rd|th)$/u.test(lower)) {
        notFigure("ordinal", `${written}${glued}`, start, end + glued.length);
        next = end + glued.length;
        continue;
      }
      if (word !== undefined) scale = word;
      else if (
        letter !== undefined &&
        (currency !== undefined || lower === "k")
      ) {
        scale = letter;
      } else if (codes.has(glued) && currency === undefined) {
        currency = glued;
      } else {
        unclassed("glued", `${written}${glued}`, start, end + glued.length);
        next = end + glued.length;
        continue;
      }
      scaled = scale !== 1n;
      written = `${written}${glued}`;
      end += glued.length;
      after = text.slice(end);
    } else {
      const word = /^\s([\p{L}\p{M}]+)/u.exec(after)?.[1] ?? "";
      const lower = word.toLowerCase();
      const known = scaleWords.get(lower);
      if (known !== undefined) {
        scale = known;
        scaled = true;
        written = `${written} ${word}`;
        end += 1 + word.length;
        after = text.slice(end);
      } else if (
        unsureScales.has(lower) ||
        scaleLike.test(after) ||
        otherScript(word)
      ) {
        unsure = true;
        written = `${written} ${word}`;
        end += 1 + word.length;
      }
    }
    // Scales after a scale multiply ("lakh crore", "hundred thousand"); a word after one that may
    // be a scale of a size this reader cannot be sure of leaves no figure (sb-fix-1, F6).
    for (
      let more = scaled ? spacedWord(after) : undefined;
      more !== undefined;
      more = spacedWord(after)
    ) {
      const known = scaleWords.get(more.toLowerCase());
      if (known !== undefined) {
        scale *= known;
        written = `${written} ${more}`;
        end += 1 + more.length;
        after = text.slice(end);
        continue;
      }
      if (
        unsureScales.has(more.toLowerCase()) ||
        scaleLike.test(after) ||
        otherScript(more)
      ) {
        unsure = true;
        written = `${written} ${more}`;
        end += 1 + more.length;
      }
      break;
    }
    if (unsure) {
      unclassed("unsure_scale", written, start, end);
      next = end;
      continue;
    }
    // A per cent.
    let percent = false;
    const percentAfter =
      /^\s?(?:%|per\s?cent(?![\p{L}])|percent(?![\p{L}]))/iu.exec(after);
    if (percentAfter !== null && currency === undefined) {
      percent = true;
      written = `${written}${percentAfter[0]}`;
      end += percentAfter[0].length;
      after = text.slice(end);
    }
    // A code, a currency's words or a currency mark after it.
    if (!percent && currency === undefined) {
      const code = /^\s?([A-Z]{3})(?![\p{L}])/u.exec(after);
      const space = /^\s/u.exec(after)?.[0] ?? "";
      const named = currencyWords
        .map(({ words, code: its }) => ({
          its,
          words: words.exec(after.slice(space.length))?.[0],
        }))
        .find(({ words }) => words !== undefined);
      const symbol = markAfter.exec(after);
      const symbolRaw = symbol?.groups?.mark?.replace(/\.$/u, "");
      if (code !== null && codes.has(code[1] ?? "")) {
        currency = code[1];
        written = `${written}${code[0]}`;
        end += code[0].length;
      } else if (named?.words !== undefined && space !== "") {
        currency = named.its;
        written = `${written}${space}${named.words}`;
        end += space.length + named.words.length;
      } else if (symbol !== null && symbolRaw !== undefined) {
        currency =
          ownMarks.get(symbolRaw) ??
          (sharedMarks.has(symbolRaw) ? symbolRaw : undefined);
        written = `${written}${symbol[0]}`;
        end += symbol[0].length;
      }
      after = text.slice(end);
    }
    // A sign beside it this reader does not attach: no count, no figure (sb-fix-1, F1).
    if (!percent && currency === undefined) {
      const word = looseWord.exec(after);
      const code = looseCode.exec(after);
      const loose =
        word ??
        (code !== null && codes.has((code[1] ?? "").toUpperCase())
          ? code
          : null);
      if (loose !== null) {
        next = end + loose[0].length;
        unclassed(
          "loose_mark",
          `${written}${loose[0]}`,
          start,
          next,
          times(value, fraction(scale))
        );
        continue;
      }
    }
    // A shared mark settled by a code attached to that very figure ("$20 (SGD)", "AUD $20").
    let settled: Currency | undefined = currency;
    const family =
      currency === undefined ? undefined : sharedMarks.get(currency);
    if (family !== undefined && !percent) {
      const codeAfter = /^\s?\(?([A-Z]{3})\)?(?![\p{L}])/u.exec(after);
      const codeBefore = /(?<![\p{L}])([A-Z]{3})\s?$/u.exec(beforeMark);
      const attached = [codeAfter?.[1], codeBefore?.[1]].filter(
        (each): each is string => each !== undefined && family.has(each)
      );
      if (attached.length === 1) {
        [settled] = attached;
        if (codeAfter !== null && codeAfter[1] === settled) {
          written = `${written}${codeAfter[0]}`;
          end += codeAfter[0].length;
          after = text.slice(end);
        }
      }
    }
    next = end;
    // Numbers run together by plain spaces: a phone number, a list, "A$29 120 GB".
    if (/^ \d/u.test(after) || /\d $/u.test(beforeMark)) {
      unclassed("run", written, start, end);
      continue;
    }
    // A piece of a date: a month's name beside it, or a year after a month and a day.
    if (
      currency === undefined &&
      !percent &&
      (monthBefore.test(beforeMark) ||
        monthAfter.test(after) ||
        new RegExp(
          String.raw`${monthName.source}\s+\d{1,2}(?:st|nd|rd|th)?,?\s*$`,
          "iu"
        ).test(beforeMark))
    ) {
      notFigure("date", written, start, end);
      continue;
    }
    // Either end of a range: joined by a dash, "~" or "to" to another figure, or "between".
    const endOfRange =
      joined === "range" ||
      rangeAfter.test(after) ||
      rangeBefore.test(beforeMark) ||
      betweenAndBefore.test(beforeMark) ||
      (betweenBefore.test(beforeMark) && /^\s?and\s/u.test(after));
    // A sign: a minus standing alone before it or between its mark and it, or brackets round an
    // amount.
    // A sign the reader cannot read one way only: an en dash standing before a lone amount
    // ("–A$5,000", a dash or a minus), brackets round an amount right after another figure ("A$20
    // (US$13)", a conversion, not a debit), or a minus after it ("5,000-"). Never picked (sb-fix-2).
    if (
      (!endOfRange && /(?:^|[\s(:=])–\s?$/u.test(beforeMark)) ||
      (currency !== undefined &&
        beforeMark.endsWith("(") &&
        after.startsWith(")") &&
        /[\d\p{Sc}][\p{L}%.]*\s*\($/u.test(beforeMark)) ||
      /^-(?=\s|$|[.,;:)])/u.test(after)
    ) {
      unclassed("sign", written, start, end);
      continue;
    }
    const negative =
      signed ||
      (!endOfRange &&
        (/(?:^|[\s(:=])-\s?$/u.test(beforeMark) ||
          (currency !== undefined &&
            beforeMark.endsWith("(") &&
            after.startsWith(")"))));
    const scaledValue = times(value, fraction(scale));
    // A per cent's period is read as money's is (sc-fix): "1.5% a month" is never "1.5% a year".
    const period = periodAfter(after);
    const valued = percent
      ? times(scaledValue, fraction(1n, 100n))
      : scaledValue;
    const decimals = decimalsOf(digits);
    const kind: FigureKind = percent
      ? "percent"
      : currency === undefined
        ? "count"
        : "money";
    // What the rest of its sentence writes past its own clause (OWN191, OWN197).
    const span = spanBeyond(after);
    const figure: Located = {
      kind,
      value: negative ? fraction(-valued.top, valued.bottom) : valued,
      currency,
      decimals:
        scale === 1n
          ? decimals
          : Math.max(0, decimals - (scale.toString().length - 1)),
      at: start,
      end,
      written: shown(negative ? `-${written}` : written),
      settled,
      per: period !== undefined && "per" in period ? period.per : undefined,
      perUnread: period !== undefined && "unread" in period ? true : undefined,
      after:
        period === undefined
          ? wordAfterOf(after)
          : "unread" in period
            ? period.phrase
            : undefined,
      ahead: unitsAhead(after),
      beyond: span.units,
      beyondWords: span.words.length === 0 ? undefined : span.words,
      beyondLater: span.later.length === 0 ? undefined : span.later,
      beyondSentences: span.sentences.length === 0 ? undefined : span.sentences,
      step: stepOf(digits, scale, percent),
    };
    beyondSpans.set(start, span);
    tokens.push(
      endOfRange ? { class: "range_end", figure } : { class: "figure", figure }
    );
  }
  // Numbers in words, and scale words standing alone, outside every token read: unclassed, so a
  // claim that says one ("three thousand dollars", "a dozen invoices", "half of the second") is a
  // figure nobody checked (sb-fix-2).
  const spans = tokens.map((token) => placeOf(token));
  for (const found of text.matchAll(numberWords())) {
    const at = found.index;
    const end = at + found[0].length;
    if (inLink(at) || spans.some((span) => at < span.end && end > span.at)) {
      continue;
    }
    tokens.push({
      class: "unclassed",
      why: "number_word",
      written: found[0],
      at,
      end,
    });
  }
  // A number sign of no digit (a numeral of a script NFKC leaves as it is, "፲", "〇") and Han
  // numerals ("三百", "五千"), outside every token read (sc-fix): numbers this reader does not read,
  // so a claim that writes one is a figure nobody checked. Only ever a refusal.
  const read = tokens.map((token) => placeOf(token));
  for (const found of text.matchAll(
    /[^\P{N}0-9]+|[〇零一二三四五六七八九十百千万萬亿億兩两]+/gu
  )) {
    const at = found.index;
    const end = at + found[0].length;
    if (inLink(at) || read.some((span) => at < span.end && end > span.at)) {
      continue;
    }
    tokens.push({
      class: "unclassed",
      why: /\p{N}/u.test(found[0]) ? "glued" : "number_word",
      written: found[0],
      at,
      end,
    });
  }
  return withRates(
    text,
    withRangeMarks(text, withSentenceBasis(tokens, beyondSpans))
  );
}

/**
 * A range's end written bare beside an end with its mark takes that mark (JDG9):
 * "1–4%" is 1% to 4%, as a page's "1% - 4%" writes it, and "₹2,500–3,000" is ₹2,500 to ₹3,000.
 * Only two ends joined by a dash, a tilde or "to" alone, the bare one a count and the other money
 * or a per cent; its digits, decimals and the words after it stay its own.
 */
function withRangeMarks(
  text: string,
  tokens: readonly Token[]
): readonly Token[] {
  const ends = tokens
    .flatMap((token) => (token.class === "range_end" ? [token.figure] : []))
    .toSorted((a, b) => a.at - b.at);
  const marked = new Map<number, Located>();
  for (const [place, one] of ends.entries()) {
    const other = ends[place + 1];
    if (
      other === undefined ||
      !/^\s?(?:[-–~]|to)\s?$/u.test(text.slice(one.end, other.at))
    ) {
      continue;
    }
    for (const [bare, mark] of [
      [one, other],
      [other, one],
    ] as const) {
      if (
        bare.kind !== "count" ||
        bare.currency !== undefined ||
        (mark.kind !== "money" && mark.kind !== "percent")
      ) {
        continue;
      }
      const share = mark.kind === "percent" ? fraction(1n, 100n) : fraction(1n);
      marked.set(bare.at, {
        ...bare,
        kind: mark.kind,
        currency: mark.currency,
        settled: mark.settled,
        value: times(bare.value, share),
        step: bare.step === undefined ? undefined : times(bare.step, share),
      });
    }
  }
  if (marked.size === 0) return tokens;
  return tokens.map((token) => {
    if (token.class !== "range_end") return token;
    const figure = marked.get(token.figure.at);
    return figure === undefined ? token : { class: "range_end", figure };
  });
}

/**
 * Two amounts in two currencies a text states as one rate, side by side across "=" ("US$1 =
 * A$1.52", "1 USD = 1.52 AUD"), each marked as that rate's (sb-fix-1, F10). Nothing else is a rate.
 */
function withRates(text: string, tokens: readonly Token[]): readonly Token[] {
  const placed = tokens
    .flatMap((token) => (token.class === "figure" ? [token.figure] : []))
    .toSorted((a, b) => a.at - b.at);
  const rates = new Map<number, string>();
  for (const [place, one] of placed.entries()) {
    const other = placed[place + 1];
    if (
      other !== undefined &&
      one.kind === "money" &&
      other.kind === "money" &&
      heldCurrency(one) !== heldCurrency(other) &&
      /^\s?=\s?$/u.test(text.slice(one.end, other.at))
    ) {
      rates.set(one.at, `rate@${String(one.at)}`);
      rates.set(other.at, `rate@${String(one.at)}`);
    }
  }
  if (rates.size === 0) return tokens;
  return tokens.map((token) =>
    token.class === "figure" && rates.has(token.figure.at)
      ? {
          class: "figure",
          figure: { ...token.figure, rate: rates.get(token.figure.at) },
        }
      : token
  );
}

/** The figures a text writes, each as a figure of its own: never a range's end. */
export function figuresIn(texts: readonly string[]): readonly Located[] {
  return texts.flatMap((text) =>
    tokensOf(text).flatMap((token) =>
      token.class === "figure" ? [token.figure] : []
    )
  );
}

/**
 * One figure written alone, as a tool's input names one: undefined unless the whole of it reads as
 * exactly one figure.
 */
export function readFigure(given: string): Located | undefined {
  const text = normalised(given.trim());
  const tokens = tokensOf(text);
  if (tokens.length !== 1) return undefined;
  const [only] = tokens;
  if (only?.class !== "figure") return undefined;
  const { figure } = only;
  const outside = `${text.slice(0, figure.at)}${text.slice(figure.end)}`;
  return outside.trim() === "" ? figure : undefined;
}

/** The currency a figure is held to: as its sentence settles it, else as written. */
export const heldCurrency = (figure: Pick<Located, "currency" | "settled">) =>
  figure.settled ?? figure.currency;

/**
 * The same figure in the normal form: the same kind, value and sign, and money in the same
 * currency as each is held to (a shared mark the same only as itself). "A$15", "AUD 15" and "15
 * Australian dollars" are one figure; "$15" is another unless its sentence names AUD.
 */
export function sameFigure(
  a: Pick<Located, "kind" | "value" | "currency" | "settled">,
  b: Pick<Located, "kind" | "value" | "currency" | "settled">
) {
  return (
    a.kind === b.kind &&
    sameValue(a.value, b.value) &&
    heldCurrency(a) === heldCurrency(b)
  );
}

/**
 * Whether a figure a read writes is the one an input names: the same kind, value and sign, and a
 * currency written the same ("$20" for a read's "$20 (SGD)") or held the same ("AUD 15" for
 * "A$15"). A bare "$12.50" is never a read's "A$12.50".
 */
export function namesFigure(
  given: Pick<Located, "kind" | "value" | "currency" | "settled">,
  stated: Pick<Located, "kind" | "value" | "currency" | "settled">
) {
  if (given.kind !== stated.kind || !sameValue(given.value, stated.value)) {
    return false;
  }
  const held = heldCurrency(given);
  return (
    given.currency === stated.currency ||
    (held !== undefined && held === heldCurrency(stated))
  );
}

/**
 * Whether a figure could be this one, for what is taken out (the safe way): the same kind and
 * value, and money in a currency either could be ("$15" could be A$15).
 */
export function couldBeFigure(
  a: Pick<Located, "kind" | "value" | "currency" | "settled">,
  b: Pick<Located, "kind" | "value" | "currency" | "settled">
) {
  if (a.kind !== b.kind || !sameValue(a.value, b.value)) return false;
  const left = heldCurrency(a);
  const right = heldCurrency(b);
  if (left === undefined || right === undefined) return left === right;
  return couldBeSameCurrency(left, right);
}

/** Whether the figure is a shared mark no sentence settled, so it holds only to its own read. */
export const sharedUnsettled = (
  figure: Pick<Located, "currency" | "settled">
) => {
  const held = heldCurrency(figure);
  return held !== undefined && isShared(held);
};

/** The value written to its kind: "A$3,750", "18.4%", "1,250", "11:55 pm". */
export function figureWritten(
  figure: Pick<Figure, "kind" | "value" | "currency">,
  decimals: number,
  mark?: string
) {
  if (figure.kind === "percent") {
    return `${groupedOf(times(figure.value, fraction(100n)), decimals)}%`;
  }
  if (figure.kind === "time") {
    const minutes = Number(rounded(figure.value, 0).top);
    const hour = Math.floor(minutes / 60) % 24;
    const minute = minutes % 60;
    return `${String(hour % 12 === 0 ? 12 : hour % 12)}:${String(minute).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
  }
  const said = groupedOf(figure.value, decimals);
  if (figure.kind !== "money" || figure.currency === undefined) return said;
  const shownMark = mark ?? figure.currency;
  const spaced = /\p{L}$/u.test(shownMark) ? `${shownMark} ` : shownMark;
  return said.startsWith("-")
    ? `-${spaced}${said.slice(1)}`
    : `${spaced}${said}`;
}

/** The mark a figure was written with, to say a result in: "A$", "Rs", "AUD". */
export function markOf(figure: Pick<Located, "written" | "currency">) {
  if (figure.currency === undefined) return undefined;
  const lead =
    /^-?((?:[A-Z]{1,3})?[$€£₹¥₩₦₱฿₫₪₺₽₴]|Rs\.?|kr\.?|[A-Z]{3})/u.exec(
      figure.written
    )?.[1];
  return lead ?? figure.currency;
}

/**
 * The words of a text around a figure, at most `most` characters, cut at words: what the decision
 * layer is handed to read what the figure is (`meaning.ts`).
 */
export function passageOf(
  given: string,
  figure: Pick<Located, "at" | "end">,
  most: number
) {
  const text = normalised(given).replaceAll(groupSpace, " ");
  const room = Math.max(0, most - (figure.end - figure.at));
  let start = Math.max(0, figure.at - Math.floor(room / 2));
  const stop = Math.min(text.length, start + most);
  start = Math.max(0, stop - most);
  const cut = text.slice(start, stop);
  const lead = start > 0 ? cut.replace(/^\S*\s/u, "") : cut;
  return stop < text.length ? lead.replace(/\s\S*$/u, "") : lead;
}

/** A token's place and words, whatever its class: where a passage around it is cut. */
export function placeOf(token: Token) {
  return token.class === "figure" || token.class === "range_end"
    ? {
        at: token.figure.at,
        end: token.figure.end,
        written: token.figure.written,
      }
    : { at: token.at, end: token.end, written: token.written };
}

/** A token's words for comparing as written: lower case, letters and digits alone. */
const plain = (written: string) =>
  written.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

/**
 * Whether a source's token states what a claim's token says, whatever its class (sb-fix-1, F1): a
 * figure or a range's end the same figure in the normal form, counts included; a date, an id, a
 * version, an ordinal or a link the same as written, a date whole by its pieces. A token the
 * reader could not class is the same as none, on either side.
 */
export function sameStated(claimed: Token, stated: Token) {
  if (claimed.class === "unclassed") return unclassedStated(claimed, stated);
  if (stated.class === "unclassed") return false;
  if (claimed.class === "figure" || claimed.class === "range_end") {
    // A period the claim writes beside it is the read's own, never one the claim adds ("A$1,800
    // a year" for a read's "A$1,800", sb-fix-2).
    return (
      (stated.class === "figure" || stated.class === "range_end") &&
      sameFigure(claimed.figure, stated.figure) &&
      (claimed.figure.per === undefined ||
        claimed.figure.per === stated.figure.per)
    );
  }
  if (stated.class !== "not_figure" || stated.why !== claimed.why) return false;
  // A date whole, by its pieces (sb-fix-2): never by its digits alone, so "12 January 2026" is
  // never "12 December 2026".
  if (claimed.why === "date") {
    return sameDate(claimed.date, stated.date, claimed.written, stated.written);
  }
  // An id whole, as written (fd-fix, OWN192): never by its digits alone.
  if (claimed.why === "id") return sameId(claimed.written, stated.written);
  return plain(claimed.written) === plain(stated.written);
}

/**
 * Whether a source writes a token the reader could not class as the claim writes it (JDG10): the
 * very same characters ("Table 6A" of a page's "Table 6A", "twelve" of its
 * "twelve"), or, for a number in words of one word under a hundred, a count of that value in
 * digits ("two witnesses" of "2 witnesses", by `numberPhrasesIn`, the one reader of number words).
 * Never a value of a scale word ("thousand"), and never by form for a number in words
 * (`statedByFormAlone`): it only finds the place the decision layer reads it at.
 */
function unclassedStated(
  claimed: Extract<Token, { readonly class: "unclassed" }>,
  stated: Token
) {
  if (stated.class === "unclassed") {
    return (
      stated.why === claimed.why &&
      plain(stated.written) !== "" &&
      plain(stated.written) === plain(claimed.written)
    );
  }
  if (claimed.why !== "number_word" || stated.class !== "figure") return false;
  const [phrase] = numberPhrasesIn(claimed.written);
  const value = phrase?.value;
  return (
    value?.bottom === 1n &&
    value.top < 100n &&
    stated.figure.kind === "count" &&
    stated.figure.currency === undefined &&
    sameValue(value, stated.figure.value)
  );
}

/**
 * The source tokens that state a claim's token (`sameStated`), with an id that leaves its owner out
 * standing only where exactly one reference among them ends so (fd-close OWN198, the figures verifier's
 * low): "Merged #42" never stands where the job read both "northwind/app#42" and
 * "northwind/web#42", since nothing says which. Where a source writes it exactly, only those.
 */
export function statedAmong<T>(
  claimed: Token,
  stated: readonly T[],
  tokenOf: (each: T) => Token
): readonly T[] {
  const found = stated.filter((each) => sameStated(claimed, tokenOf(each)));
  if (claimed.class !== "not_figure" || claimed.why !== "id") return found;
  const formOf = (each: T) => {
    const token = tokenOf(each);
    return token.class === "not_figure" ? idForm(token.written) : "";
  };
  const said = idForm(claimed.written);
  const exact = found.filter((each) => formOf(each) === said);
  if (exact.length > 0) return exact;
  return new Set(found.map(formOf)).size === 1 ? found : [];
}

const magnitude = (value: Fraction) =>
  value.top < 0n ? fraction(-value.top, value.bottom) : value;

/**
 * Whether a claim's token could be a figure our code refused, for taking it out the safe way
 * (sb-fix-1, F8): a figure or a range's end of the same kind and size, its sign aside ("A$ -15"),
 * in a currency either could be; or a token the reader left unclassed only for a sign beside it it
 * does not attach ("15 aud") of that size, where the refused figure is money.
 */
export function couldBeRefused(claimed: Token, refused: Located) {
  if (claimed.class === "figure" || claimed.class === "range_end") {
    const figure = claimed.figure;
    if (
      couldBeFigure(
        { ...figure, value: magnitude(figure.value) },
        { ...refused, value: magnitude(refused.value) }
      )
    ) {
      return true;
    }
    // A rounded form of it (sb-fix-2): "about A$3.8k" or "roughly A$3,700" for a refused
    // A$3,750, the refused value within half the step the claim's digits are exact to.
    const { step } = figure;
    if (step === undefined || figure.kind !== refused.kind) return false;
    const gap = magnitude(
      minus(magnitude(figure.value), magnitude(refused.value))
    );
    return (
      couldBeFigure(
        { ...figure, value: fraction(0n) },
        { ...refused, value: fraction(0n) }
      ) && !lessThan(times(step, fraction(1n, 2n)), gap)
    );
  }
  if (claimed.class !== "unclassed") return false;
  // Every reading its digits could have, where their grouping, a sign or a mark beside them went
  // unread ("€12,50" or "12,50 €" for a refused €12.50, "18,4 %" for a refused 18.4%), money and
  // per cents alike (sb-fix-3, the fifth check's medium), where a sign of the refused figure's
  // kind stands beside it: a currency's for money, a per cent's for a per cent. Only ever a
  // refusal.
  const signed =
    claimed.loose !== undefined ||
    (refused.kind === "money"
      ? claimed.marked === true || /\p{Sc}|[A-Z]{3}/u.test(claimed.written)
      : refused.kind === "percent" &&
        (claimed.percentish === true || /%/u.test(claimed.written)));
  return (
    signed &&
    digitReadingsOf(claimed).some((value) => sizeMatches(value, refused))
  );
}

/** Whether a value the digits of an unclassed token could have is a refused figure's size. */
function sizeMatches(value: Fraction, refused: Located) {
  const size = magnitude(refused.value);
  if (sameValue(magnitude(value), size)) return true;
  // A per cent's digits are its hundredths: "18,4" is 18.4 per cent.
  return (
    refused.kind === "percent" &&
    sameValue(magnitude(times(value, fraction(1n, 100n))), size)
  );
}

/** The values an unclassed token's digits could have, each grouping and its pieces read whole. */
function digitReadingsOf(
  token: Extract<Token, { readonly class: "unclassed" }>
): readonly Fraction[] {
  const digits = /\d[\d,.'’_\s⁄]*\d|\d/u.exec(token.written)?.[0] ?? "";
  const joined = digits.replaceAll(/[^\d,.]/gu, "");
  const readings = [
    ...(token.loose === undefined ? [] : [token.loose]),
    ...(token.either ?? []),
    decimalOf(digits.replaceAll(/\D/gu, "")),
    decimalOf(joined.replaceAll(",", "")),
    decimalOf(joined.replaceAll(".", "").replace(",", ".")),
  ];
  return readings.filter((value): value is Fraction => value !== undefined);
}

/**
 * Whether a figure with a word after it the reader did not read could be a refused figure, that
 * word a scale of it (sb-fix-3): the same currency family or kind, and the refused size the
 * figure's times a power of ten of a thousand or more, or a lakh's ("₹1.5 karod" for a refused
 * ₹15,000,000). Only ever a refusal.
 */
export function couldBeScaledRefused(claimed: Token, refused: Located) {
  if (claimed.class !== "figure" && claimed.class !== "range_end") return false;
  const { figure } = claimed;
  if (figure.after === undefined || figure.value.top === 0n) return false;
  if (
    !couldBeFigure(
      { ...figure, value: fraction(0n) },
      { ...refused, value: fraction(0n) }
    )
  ) {
    return false;
  }
  const ratio = over(magnitude(refused.value), magnitude(figure.value));
  if (ratio === undefined || ratio.bottom !== 1n) return false;
  for (let power = 100n; power <= 10n ** 15n; power *= 10n) {
    if (ratio.top === power) return true;
  }
  return false;
}

/**
 * What an unclassed token's digits are as written, with the sign beside them read as a currency's
 * code or a per cent's (sb-fix-3): "9,90|EUR" of both "9,90 €" and "€9,90", "25.000|EUR" of
 * "25.000 Euro", "21,400|" of "21,400 providers". Two tokens with the same key write the same
 * digits under the same sign, whatever the reader could not value of them: a copy of what its
 * source says, never a value. Undefined for a number in words, or any other class.
 */
export function unvaluedKey(
  given: string,
  token: Token,
  /**
   * `form`: the word right after it too (fx-final), where nothing reads the words after code:
   * "₹5L CTC" never stands on "₹5L in hand".
   */
  by?: "form"
): string | undefined {
  if (token.class !== "unclassed" || token.why === "number_word") {
    return undefined;
  }
  const text = normalised(given);
  const written = normalised(token.written);
  const found = /\d(?:[\d.,'’_⁄\s\uE000]*\d)?/u.exec(written);
  if (found === null) return undefined;
  const digits = found[0].replaceAll(/[\s\uE000]/gu, "");
  const lead = written.slice(0, found.index);
  const own = written.slice(found.index + found[0].length);
  const tail = `${own}${text.slice(token.end)}`;
  const before = markBefore.exec(lead)?.groups ?? {};
  const raw =
    before.letters !== undefined
      ? `${before.letters}$`
      : (before.rs?.replace(/\.$/u, "") ?? before.symbol ?? before.code);
  const after = markAfter.exec(tail)?.groups?.mark?.replace(/\.$/u, "");
  const code = /^\s?\(?([A-Za-z]{3})(?![\p{L}])/u
    .exec(tail)?.[1]
    ?.toUpperCase();
  const named = currencyWords.find(({ words }) =>
    words.test(tail.replace(/^\s+/u, ""))
  )?.code;
  const percent = /^\s?(?:%|per\s?cent|percent|pc|pct)(?![\p{L}])/iu.test(tail);
  const mark = raw ?? after;
  const sign =
    mark !== undefined
      ? (ownMarks.get(mark) ?? mark)
      : code !== undefined && codes.has(code)
        ? code
        : (named ?? (percent ? "%" : ""));
  // What the token writes after its digits, whole, lower case (sc-fix): "₹5L" and "₹5Cr", "100TB"
  // and "100GB", "10mg" and "10g" are never one by their digits. Where it writes only the sign the
  // key already holds ("300 aud"), it adds nothing.
  const ownSign =
    /^\s?(?:[A-Za-z]{3}|%|pc|pct|per\s?cent|percent|\p{Sc}|rs\.?|kr\.?)$/iu.test(
      own
    ) && sign !== "";
  const unit = ownSign ? "" : own.toLowerCase().replaceAll(/\s+/gu, "");
  // A mark the reader does not know is kept as written (fd-close OWN197, the verifier's probe): "QF 12"
  // and "VA 12" are two flights, never one by their digits.
  const unknown =
    sign === "" && token.why === "unknown_mark"
      ? (/[\p{L}]+/u.exec(lead)?.[0]?.toUpperCase() ?? "")
      : "";
  // The units and periods its clause writes after it (fx-final): "9,90 € a month" never stands
  // on "9,90 € a year", nor "₹5L per annum" on "₹5L per month".
  const following = text.slice(token.end);
  const ahead = unitsAhead(following) ?? "";
  const word =
    by === "form"
      ? wordAfterForm(wordAfterOf(following.replace(/^\s?\p{Sc}+/u, "")))
      : "";
  // And what the rest of its sentence writes past its clause (fd-fix, OWN191): "9,90 €, billed
  // monthly" never stands on "9,90 €, billed yearly".
  const beyond = unitsBeyond(following) ?? "";
  return `${digits}|${unit}|${sign === "" ? unknown : sign}|${ahead}|${word}|${beyond}`;
}

/**
 * The words the rest of an unclassed token's sentence writes past its own clause, and those of the
 * sentences after it with no number (`spanBeyond`, fd-close OWN197), lower case: for holding it by
 * form as a valued figure is held (`beyondWordsHeld`).
 */
export function unvaluedWordsBeyond(
  given: string,
  token: Token
): Pick<Located, "beyondWords" | "beyondLater" | "beyondSentences"> {
  if (token.class !== "unclassed") return {};
  const span = spanBeyond(normalised(given).slice(token.end));
  return {
    beyondWords: span.words,
    beyondLater: span.later,
    beyondSentences: span.sentences,
  };
}

/**
 * Whether a text writes a refused figure in a form the reader leaves unread (sb-fix-3, the fifth
 * check's medium): digits run together by spaces or marks no market reads one way ("A$3 750",
 * "A$3’750", "A$3,7 50"), read whole and with their last group as decimals; or number words whose
 * phrase comes to its size ("three thousand seven hundred and fifty dollars", "eighteen point four
 * per cent"), or that read as no one value. For taking out the safe way, never for saying one.
 */
export function writesRefusedLoosely(given: string, refused: Located) {
  const text = normalised(given);
  // Only digits or words with the refused figure's own kind of sign beside them: money's mark,
  // code or words, a per cent's sign. "Up to 4,000 users" is never a refused A$4,000.
  const signed = (at: number, end: number) => {
    const before = text.slice(Math.max(0, at - 12), at);
    const after = text.slice(end);
    if (refused.kind === "percent") {
      return /^\s?(?:%|per\s?cent|percent|pc|pct|percentage)(?![\p{L}])/iu.test(
        after
      );
    }
    if (refused.kind !== "money") return false;
    const code = /^\s?\(?([A-Za-z]{3})(?![\p{L}])/u.exec(after)?.[1];
    return (
      markBefore.test(before) ||
      /\p{Sc}\s?$/u.test(before) ||
      markAfter.test(after) ||
      /^\s?\p{Sc}/u.test(after) ||
      (code !== undefined && codes.has(code.toUpperCase())) ||
      currencyWords.some(({ words }) => words.test(after.replace(/^\s+/u, "")))
    );
  };
  const read = tokensOf(given);
  const unclassedAt = (at: number, end: number) =>
    read.some((token) => {
      const place = placeOf(token);
      return token.class === "unclassed" && place.at < end && place.end > at;
    });
  for (const found of text.matchAll(/\d+(?:(?:[\s'’,._⁄]|\uE000)+\d+)+/gu)) {
    if (
      !unclassedAt(found.index, found.index + found[0].length) ||
      !signed(found.index, found.index + found[0].length)
    ) {
      continue;
    }
    const pieces = found[0].split(/(?:[\s'’,._⁄]|\uE000)+/u);
    const whole = decimalOf(pieces.join(""));
    const last = pieces.at(-1) ?? "";
    const decimal = decimalOf(`${pieces.slice(0, -1).join("")}.${last}`);
    if (
      [whole, decimal].some(
        (value) => value !== undefined && sizeMatches(value, refused)
      )
    ) {
      return true;
    }
  }
  return numberPhrasesIn(given).some(
    ({ at, end, value }) =>
      signed(at, end) && (value === undefined || sizeMatches(value, refused))
  );
}

/** A number word without its plural's "s": "thousands" is "thousand". */
const singularOf = (raw: string) => raw.replace(/s$/u, "");

/**
 * The values number words in a text state, phrase by phrase ("three thousand seven hundred and
 * fifty" is 3,750, "eighteen point four" 18.4), each with where it stands: for taking out a
 * refused figure the safe way, never for saying one (sb-fix-3). A phrase it cannot read as one
 * value is given as undefined, so a caller can leave it out where a refusal stands.
 */
export function numberPhrasesIn(given: string): readonly {
  readonly at: number;
  readonly end: number;
  readonly value: Fraction | undefined;
}[] {
  const text = normalised(given).toLowerCase();
  const units: ReadonlyMap<string, bigint> = new Map(
    [
      "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen",
      "fifteen sixteen seventeen eighteen nineteen",
    ]
      .join(" ")
      .split(" ")
      .map((word, at) => [word, BigInt(at)])
  );
  const tens: ReadonlyMap<string, bigint> = new Map(
    "twenty thirty forty fifty sixty seventy eighty ninety"
      .split(" ")
      .map((word, at) => [word, BigInt((at + 2) * 10)])
  );
  const big: ReadonlyMap<string, bigint> = new Map([
    ["thousand", 1_000n],
    ["million", 1_000_000n],
    ["billion", 1_000_000_000n],
    ["trillion", 1_000_000_000_000n],
    ["lakh", 100_000n],
    ["crore", 10_000_000n],
  ]);
  const isNumberWord = (raw: string) => {
    const word = singularOf(raw);
    return (
      units.has(raw) ||
      tens.has(raw) ||
      big.has(word) ||
      word === "hundred" ||
      raw === "point"
    );
  };
  const phrases: {
    readonly at: number;
    readonly end: number;
    readonly value: Fraction | undefined;
  }[] = [];
  const words = [...text.matchAll(/\p{L}+/gu)];
  let at = 0;
  while (at < words.length) {
    const first = words[at];
    if (
      first === undefined ||
      !isNumberWord(first[0]) ||
      first[0] === "point"
    ) {
      at += 1;
      continue;
    }
    // A phrase runs on over number words, joined by spaces, hyphens or "and".
    let stop = at;
    while (stop + 1 < words.length) {
      const here = words[stop];
      const following = words[stop + 1];
      if (here === undefined || following === undefined) break;
      const between = text.slice(here.index + here[0].length, following.index);
      if (isNumberWord(following[0]) && /^[\s-]+$/u.test(between)) {
        stop += 1;
        continue;
      }
      const after = words[stop + 2];
      if (
        following[0] === "and" &&
        after !== undefined &&
        isNumberWord(after[0]) &&
        /^\s+$/u.test(between)
      ) {
        stop += 2;
        continue;
      }
      break;
    }
    const run = words.slice(at, stop + 1).map((found) => found[0]);
    const last = words[stop];
    phrases.push({
      at: first.index,
      end: (last?.index ?? first.index) + (last?.[0].length ?? 0),
      value: phraseValue(run, units, tens, big),
    });
    at = stop + 1;
  }
  return phrases;
}

/** One phrase of number words as its value, or undefined where it reads as none or several. */
function phraseValue(
  run: readonly string[],
  units: ReadonlyMap<string, bigint>,
  tens: ReadonlyMap<string, bigint>,
  big: ReadonlyMap<string, bigint>
): Fraction | undefined {
  let total = 0n;
  let current = 0n;
  let any = false;
  let place = -1;
  let decimals = "";
  for (const raw of run) {
    if (raw === "and") continue;
    if (raw === "point") {
      if (place >= 0) return undefined;
      place = 0;
      continue;
    }
    if (place >= 0) {
      const digit = units.get(raw);
      if (digit === undefined || digit > 9n) return undefined;
      decimals += digit.toString();
      continue;
    }
    const word = raw.replace(/s$/u, "");
    const unit = units.get(raw) ?? tens.get(raw);
    if (unit !== undefined) {
      current += unit;
      any = true;
    } else if (word === "hundred") {
      current = (current === 0n ? 1n : current) * 100n;
      any = true;
    } else {
      const scale = big.get(word);
      if (scale === undefined) return undefined;
      total += (current === 0n ? 1n : current) * scale;
      current = 0n;
      any = true;
    }
  }
  if (!any) return undefined;
  const whole = total + current;
  if (decimals === "") return fraction(whole);
  return plus(
    fraction(whole),
    fraction(BigInt(decimals), 10n ** BigInt(decimals.length))
  );
}

/** Whether one fraction is below another. */
const lessThan = (a: Fraction, b: Fraction) =>
  a.top * b.bottom < b.top * a.bottom;

/** A fraction in plain digits, exactly: a decimal where it ends, else the fraction itself. */
function plainDigits(value: Fraction) {
  let rest = value.bottom;
  let twos = 0;
  let fives = 0;
  while (rest % 2n === 0n) {
    rest /= 2n;
    twos += 1;
  }
  while (rest % 5n === 0n) {
    rest /= 5n;
    fives += 1;
  }
  if (rest !== 1n) return `${value.top.toString()}/${value.bottom.toString()}`;
  const places = Math.max(twos, fives);
  const scaled = (value.top * 10n ** BigInt(places)) / value.bottom;
  const negative = scaled < 0n;
  const digits = (negative ? -scaled : scaled)
    .toString()
    .padStart(places + 1, "0");
  const whole = places === 0 ? digits : digits.slice(0, -places);
  const part = places === 0 ? "" : `.${digits.slice(-places)}`;
  return `${negative ? "-" : ""}${whole}${part}`;
}

/**
 * A figure as our code holds it, in full plain digits with its currency as code holds it, for the
 * decision layer (sb-fix-2): "exactly 1.2 INR", "exactly 1659 EUR", "exactly 20 $, which dollar
 * not settled", "exactly 12.5 per cent". What the reader made of a scale or a grouping it read
 * wrong, or a mark several currencies write, is then in front of the reader that checks it.
 */
export function exactlyOf(
  figure: Pick<Located, "kind" | "value" | "currency" | "settled"> &
    Partial<Pick<Located, "after" | "perUnread">>
) {
  return `${heldExactly(figure)}${
    figure.after === undefined
      ? ""
      : `; the word after it, "${figure.after}", is not read by our code`
  }${figure.perUnread === true ? "; the period after it is not read by our code" : ""}`;
}

function heldExactly(
  figure: Pick<Located, "kind" | "value" | "currency" | "settled">
) {
  if (figure.kind === "percent") {
    return `exactly ${plainDigits(times(figure.value, fraction(100n)))} per cent`;
  }
  if (figure.kind === "time") {
    return `exactly ${figureWritten(figure, 0)}`;
  }
  const digits = plainDigits(figure.value);
  if (figure.kind !== "money") return `exactly ${digits}, no currency`;
  const held = heldCurrency(figure);
  if (held === undefined) return `exactly ${digits}`;
  return isShared(held)
    ? `exactly ${digits} ${held}, which currency not settled (the mark stands for several)`
    : `exactly ${digits} ${held}`;
}

/**
 * Whether two figures carry the same word after them that the reader did not read, or neither
 * carries one (sb-fix-3): "₹10 hazaar" and "₹10" may be ten thousand rupees and ten, and code
 * cannot know a word's size, so only the decision layer may hold such a pair the same.
 */
const sameAfter = (
  claimed: Pick<Located, "after" | "ahead" | "beyond">,
  stated: Pick<Located, "after" | "ahead" | "beyond">
) =>
  wordAfterForm(claimed.after) === wordAfterForm(stated.after) &&
  // Units the claim writes are the source's own; a claim that writes none leaves them out, as a
  // period may be left out (fx-final). And what the rest of its sentence writes past its clause
  // (fd-fix, OWN191): "$20/user/month (billed monthly)" never stands on "(billed annually)", nor
  // "$20/mo on the monthly plan" on "the annual plan". Or the very same units in the very same
  // order, in its clause or past it (fd-close, the verifier's low): "$20 a month billed annually" of
  // "$20 a month, billed annually".
  (((claimed.ahead === undefined || claimed.ahead === stated.ahead) &&
    (claimed.beyond === undefined || claimed.beyond === stated.beyond)) ||
    unitsAlong(claimed) === unitsAlong(stated));

/**
 * Whether the basis a claim's figure writes past its own clause is its source's there (nx-figures,
 * OWN216, the figures verifier's low): none, the very same, or the same units along its clause and
 * past it. For value mode where it decides alone (a grid's or a table's cell): "$20 a month, billed
 * monthly" never stands on "$20 a month, billed annually", as by form it never did.
 */
export const sameBasisBeyond = (
  claimed: Pick<Located, "ahead" | "beyond">,
  stated: Pick<Located, "ahead" | "beyond">
) =>
  claimed.beyond === undefined ||
  claimed.beyond === stated.beyond ||
  unitsAlong(claimed) === unitsAlong(stated);

/** A figure's units in its clause and past it, in order, as one run; "" where it writes none. */
const unitsAlong = (figure: Pick<Located, "ahead" | "beyond">) =>
  [figure.ahead, figure.beyond].filter((each) => each !== undefined).join(" ");

/**
 * Whether a source's token states a claim's by form alone, with nothing about it left to read
 * (sb-fix-3): `sameStated`, and a figure with the same unread word after it on both sides, or none.
 * A pair that is the same only past such a word is the decision layer's to read, never code's.
 */
export function statedByFormAlone(claimed: Token, stated: Token) {
  if (!sameStated(claimed, stated)) return false;
  // A token the reader could not class, a number in words among them, is found by code and read
  // only on the decision layer at the place it is found (JDG10, JDG14): "11,50 €" or "Annexure 6A"
  // written the same in the neighbouring row of a page's table is no proof the claim's row says it.
  if (claimed.class === "unclassed") return false;
  return (claimed.class !== "figure" && claimed.class !== "range_end") ||
    stated.class === "not_figure" ||
    stated.class === "unclassed"
    ? true
    : sameAfter(claimed.figure, stated.figure) &&
        // A period phrase the reader does not read stands only on the very same phrase (sc-fix).
        (claimed.figure.perUnread === true) ===
          (stated.figure.perUnread === true);
}

/**
 * The words a text writes ahead of a token in its own sentence, back to that sentence's start or
 * to the number-like token before it, lower case, letters and the bound marks (FR5-16), joined by a space (figr5, R5; the
 * cold check's CF47-2 and F4): "up to" of "Up to $500", "monthly fee" of "Monthly fee: A$20",
 * "check out at" of "Check-in at 3 pm, check-out at 11 am". Given a text and its tokens
 * (`tokensOf`), it reads them once and gives the words ahead of any place `at`, a token's start in
 * the reader's own form of the text (`normalised`), as `tokensOf` places it. A stop ends a sentence
 * unless it is an abbreviation's by the composer's own rule (a short capitalised word or single
 * letters, "U.S.", "Apr."), as `sentencesOf` cuts a composed answer. Where a decision-layer
 * reading follows code, a figure is said plainly only where these are its source's very same words
 * (`wordsAheadDiffer`), and is read otherwise: a label, a subject or a bound ahead of a figure is
 * part of what it says, and a bound written as a mark ("<", "≥", "~", "±") is a word of its own
 * (FR5-16, the cold check's FR5-C2-5 and CC2-2). Read by form, never by meaning, and no list of
 * words: any that differs sends the sentence to the reading.
 */
export function wordsAheadOf(given: string, tokens: readonly Token[]) {
  const text = normalised(given);
  const ends = tokens
    .map((token) => placeOf(token).end)
    .toSorted((a, b) => a - b);
  const stops: number[] = [];
  for (const found of text.matchAll(/[.!?।。！？](?=\s)|\n/gu)) {
    const end = found.index + found[0].length;
    const word =
      /\S*$/u.exec(text.slice(Math.max(0, end - 40), end))?.[0] ?? "";
    if (/^(?:\p{Lu}\p{Ll}{0,2}|(?:\p{L}\.)+\p{L})\.$/u.test(word)) continue;
    stops.push(end);
  }
  /** The last of a sorted list at or before a place, or 0. */
  const lastUpTo = (sorted: readonly number[], at: number) => {
    let found = 0;
    for (const each of sorted) {
      if (each > at) break;
      found = each;
    }
    return found;
  };
  return (at: number) => {
    const from = Math.max(lastUpTo(ends, at), lastUpTo(stops, at));
    return (
      text
        .slice(from, at)
        .toLowerCase()
        .match(/[\p{L}\p{M}]+|[<>≤≥≈~±]/gu) ?? []
    ).join(" ");
  };
}
