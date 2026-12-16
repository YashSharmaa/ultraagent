/**
 * The numbers a code job's claim states, read by a closed grammar in code (CH-NUMERAL-CITED,
 * coding-harness area 2 as amended). Each number a claim writes must equal a figure our own code
 * confirmed (`core/compute/figures.ts`), so this reads every token that could be a number and says
 * what it reads as, and how exactly it is stated: "45k" is 45,000 to the nearest thousand, "$4,050"
 * is 4,050 to the unit, "40.50" is 40.50 to the cent.
 *
 * What it leaves out, by shape and never by a word: a date, a time, a year, an id (a token whose
 * letters sit before or among its digits, such as `INV-2024-0042` or a GSTIN, or one written
 * `#48213`), and a whole number from 0 to 31 written plainly, so a day and an ordinary count read
 * naturally. A number beside a currency mark, code or word is an amount whatever its size, and is
 * never left out. A token it cannot place is a number that can match nothing, so it fails closed.
 * Words only ever add a number (a currency word, "lakh", "forty-five thousand"), never take one
 * away: the founders' rule that a list may add a hold and never clear one.
 *
 * Pure. Every value is held at 10^6, as the recompute's own decimals are.
 */

/** Every value here is a magnitude times 10^6, so 4,050.37 is 4,050,370,000. */
const unit = 1_000_000n;

/** One way a number reads: its magnitude and the step it is stated to, both times 10^6. */
export interface NumberReading {
  readonly scaled: bigint;
  readonly step: bigint;
}

/**
 * A number a claim states. Most read one way; a token such as "4.050" reads two ways (four and
 * five hundredths, or four thousand and fifty), and it stands only if both do. A token the grammar
 * cannot place has no reading at all, so nothing can stand behind it.
 */
export interface StatedNumber {
  /** The token as written, for a test to read and nothing else. */
  readonly written: string;
  readonly readings: readonly NumberReading[];
  /**
   * Whether it reads as an amount of money where a sentence states money (OG5): a currency marks
   * it, or it is written in words, where no mark can be told apart from it.
   */
  readonly asAmount: boolean;
}

// Normalising --------------------------------------------------------------------------------------

/** The zero of each script whose digits a claim may carry, beside the ASCII ones. */
const digitZeros: readonly number[] = [
  0x0660, // Arabic-Indic
  0x06f0, // Extended Arabic-Indic
  0x0966, // Devanagari
  0x09e6, // Bengali
  0x0a66, // Gurmukhi
  0x0ae6, // Gujarati
  0x0b66, // Oriya
  0x0be6, // Tamil
  0x0c66, // Telugu
  0x0ce6, // Kannada
  0x0d66, // Malayalam
];

/** Digits of any script this knows as ASCII, other spaces as one, and every minus as "-". */
function normalised(text: string) {
  let out = "";
  for (const char of text.normalize("NFKC")) {
    const point = char.codePointAt(0) ?? 0;
    const zero = digitZeros.find(
      (start) => point >= start && point <= start + 9
    );
    if (zero !== undefined) {
      out += String(point - zero);
    } else if (/[−‒–—‐‑]/u.test(char)) {
      out += "-";
    } else if (/[    ]/u.test(char)) {
      out += " ";
    } else {
      out += char;
    }
  }
  return out;
}

// Currency -----------------------------------------------------------------------------------------

const currencySymbols = "$€£¥₹₩₦₱฿₫₪₴₸₺₽";
/** Codes and words that mark an amount. Each only ever makes a number an amount. */
const currencyCodes: ReadonlySet<string> = new Set([
  "aed",
  "aud",
  "brl",
  "cad",
  "chf",
  "cny",
  "dkk",
  "eur",
  "gbp",
  "hkd",
  "idr",
  "ils",
  "inr",
  "jpy",
  "krw",
  "kwd",
  "lkr",
  "mxn",
  "myr",
  "ngn",
  "nok",
  "npr",
  "nzd",
  "php",
  "pkr",
  "pln",
  "qar",
  "rub",
  "sar",
  "sek",
  "sgd",
  "thb",
  "try",
  "twd",
  "usd",
  "vnd",
  "zar",
  "rs",
  "rs.",
  "₹",
  "rupee",
  "rupees",
  "dollar",
  "dollars",
  "euro",
  "euros",
  "pound",
  "pounds",
  "bucks",
  "yen",
  "franc",
  "francs",
  "paise",
  "cents",
]);
const symbolOnly = new RegExp(`^[${currencySymbols}]+$`, "u");
/** The three-letter codes above, as a number carries them written onto it: `INR1200`, `4500USD`. */
export const codesOnNumbers =
  "AED|AUD|BRL|CAD|CHF|CNY|DKK|EUR|GBP|HKD|IDR|ILS|INR|JPY|KRW|KWD|LKR|MXN|MYR|NGN|NOK|NPR|NZD|PHP|PKR|PLN|QAR|RUB|SAR|SEK|SGD|THB|TRY|TWD|USD|VND|ZAR";
/** A currency written onto the front of a number: `$`, `₹`, `Rs.`, `US$`, `A$`, `R$`, `INR1200`. */
const currencyPrefix = new RegExp(
  `^(?:(?:US|A|C|NZ|S|HK|R|NT)?[${currencySymbols}]|Rs\\.?(?=\\d)|(?:${codesOnNumbers})(?=\\d))`,
  "u"
);
/** A currency written onto the end of a number: `300€`, `4500USD`. */
const currencySuffix = new RegExp(
  `(?:[${currencySymbols}]|${codesOnNumbers})$`,
  "u"
);

function isCurrencyWord(word: string | undefined) {
  if (word === undefined) return false;
  const bare = word.replace(/^[("'“‘[]+|[)"'”’\].,;:!?]+$/gu, "");
  return (
    symbolOnly.test(bare) ||
    currencyCodes.has(bare.toLowerCase()) ||
    /^(?:US|A|C|NZ|S|HK|R)\$$/u.test(bare)
  );
}

/**
 * A statement's debit or credit mark after a number, "18,402.11 Dr" or "85,000.00 Cr": it makes
 * the number an amount, as a currency does. "Cr" is never read as crore here, which a person writes
 * as the word or onto the number ("3cr"); so "2.5 cr" is 2.5, a number nothing backs, and is held.
 */
function isLedgerMark(word: string | undefined) {
  return (
    word !== undefined &&
    /^(?:dr|cr)\.?$/iu.test(word.replace(/[)"'”’\],;:!?]+$/u, ""))
  );
}

// Multipliers --------------------------------------------------------------------------------------

/** A word after a number that scales it. Each only ever makes a number larger, never removes one. */
const multiplierWords: ReadonlyMap<string, bigint> = new Map([
  ["thousand", 1_000n],
  ["thousands", 1_000n],
  ["k", 1_000n],
  ["tsd", 1_000n],
  ["tsd.", 1_000n],
  ["lakh", 100_000n],
  ["lakhs", 100_000n],
  ["lac", 100_000n],
  ["lacs", 100_000n],
  ["crore", 10_000_000n],
  ["crores", 10_000_000n],
  ["million", 1_000_000n],
  ["millions", 1_000_000n],
  ["mn", 1_000_000n],
  ["billion", 1_000_000_000n],
  ["billions", 1_000_000_000n],
  ["bn", 1_000_000_000n],
]);
/** The same, written onto the number: `45k`, `2.5L`, `3cr`, `1.2m`, `4bn`. */
const multiplierSuffixes: ReadonlyMap<string, bigint> = new Map([
  ["k", 1_000n],
  ["l", 100_000n],
  ["lakh", 100_000n],
  ["lac", 100_000n],
  ["cr", 10_000_000n],
  ["crore", 10_000_000n],
  ["m", 1_000_000n],
  ["mn", 1_000_000n],
  ["b", 1_000_000_000n],
  ["bn", 1_000_000_000n],
]);

// Reading a number's digits ------------------------------------------------------------------------

/** Digits with one decimal part, at 10^6: its magnitude, and the step its last place stands for. */
function decimalReading(whole: string, fraction: string): NumberReading {
  const places = Math.min(fraction.length, 6);
  const kept = fraction.slice(0, places);
  return {
    scaled:
      BigInt(whole === "" ? "0" : whole) * unit +
      BigInt(kept.padEnd(6, "0") || "0"),
    step: 10n ** BigInt(6 - places),
  };
}

/**
 * The ways a run of digits and separators reads. A comma before exactly three digits groups, as in
 * every market we serve, so "4,050" is four thousand and fifty; a comma before one or two digits is
 * a decimal comma. A single point before exactly three digits reads two ways. Anything else this
 * does not know reads no way at all.
 */
function digitReadings(body: string): readonly NumberReading[] {
  if (/^\d+$/u.test(body)) return [decimalReading(body, "")];
  // Western or Indian grouping, with an optional decimal point: 1,234,567.89 and 1,23,456.00.
  const grouped =
    /^(\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.(\d+))?$/u.exec(body);
  if (grouped) {
    return [
      decimalReading((grouped[1] ?? "").replaceAll(",", ""), grouped[2] ?? ""),
    ];
  }
  // Swiss grouping: 1'234.50.
  const swiss = /^(\d{1,3}(?:'\d{3})+)(?:\.(\d+))?$/u.exec(body);
  if (swiss)
    return [
      decimalReading((swiss[1] ?? "").replaceAll("'", ""), swiss[2] ?? ""),
    ];
  // Points that group and a comma that is the decimal: 1.234,56 and 1.234.567.
  const european = /^(\d{1,3}(?:\.\d{3})+)(?:,(\d+))?$/u.exec(body);
  if (
    european &&
    (european[2] !== undefined || (body.match(/\./gu) ?? []).length > 1)
  ) {
    return [
      decimalReading(
        (european[1] ?? "").replaceAll(".", ""),
        european[2] ?? ""
      ),
    ];
  }
  // One point: a decimal, and with exactly three digits after it, a grouping point too.
  const pointed = /^(\d+)\.(\d+)$/u.exec(body);
  if (pointed) {
    const whole = pointed[1] ?? "";
    const fraction = pointed[2] ?? "";
    const asDecimal = decimalReading(whole, fraction);
    return fraction.length === 3 && whole.length <= 3 && !whole.startsWith("0")
      ? [asDecimal, decimalReading(`${whole}${fraction}`, "")]
      : [asDecimal];
  }
  // A decimal comma before one or two digits: 4,05 and 12,5.
  const comma = /^(\d+),(\d{1,2})$/u.exec(body);
  if (comma) return [decimalReading(comma[1] ?? "", comma[2] ?? "")];
  // A decimal with no whole part: .5 is 0.5.
  const bare = /^\.(\d+)$/u.exec(body);
  if (bare) return [decimalReading("0", bare[1] ?? "")];
  return [];
}

function scaledBy(readings: readonly NumberReading[], by: bigint) {
  return readings.map((reading) => ({
    scaled: reading.scaled * by,
    step: reading.step * by,
  }));
}

// What is not an amount ----------------------------------------------------------------------

const datePatterns: readonly RegExp[] = [
  /^\d{4}-\d{1,2}(?:-\d{1,2})?(?:t[\d:.]+z?)?$/iu,
  /^\d{1,2}[-/.]\d{1,2}[-/.](?:\d{2}|\d{4})$/u,
  /^\d{1,2}[-/]\d{4}$/u,
  /^\d{1,2}\/\d{1,2}$/u,
];
const timePatterns: readonly RegExp[] = [
  /^\d{1,2}:\d{2}(?::\d{2})?(?:[ap]\.?m\.?)?$/iu,
  /^\d{1,2}(?:\.\d{2})?[ap]\.?m\.?$/iu,
];
const ordinalSuffix = /^(?:st|nd|rd|th)$/iu;

/** A plain whole number from 0 to 31, or a year, written with nothing that makes it an amount. */
function plainAndExempt(body: string) {
  if (!/^\d{1,4}$/u.test(body)) return false;
  const value = Number(body);
  return value <= 31 || (body.length === 4 && value >= 1900 && value <= 2099);
}

// Words for numbers --------------------------------------------------------------------------------

const smallWords: ReadonlyMap<string, bigint> = new Map(
  [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
  ].map((word, index) => [word, BigInt(index)])
);
const tensWords: ReadonlyMap<string, bigint> = new Map(
  [
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
  ].map((word, index) => [word, BigInt((index + 2) * 10)])
);
const scaleWords: ReadonlyMap<string, bigint> = new Map([
  ["thousand", 1_000n],
  ["lakh", 100_000n],
  ["lakhs", 100_000n],
  ["crore", 10_000_000n],
  ["crores", 10_000_000n],
  ["million", 1_000_000n],
  ["billion", 1_000_000_000n],
]);

/**
 * Numbers written in words ("forty-five thousand", "two lakh", "a hundred and twenty"): each run is
 * read to its value, stated to the last scale it names. One of 31 or less is left out, as its digits
 * would be. Only ever adds a number to hold.
 */
function wordNumbers(text: string): StatedNumber[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z]+/u)
    .filter((token) => token !== "");
  const found: StatedNumber[] = [];
  let index = 0;
  while (index < tokens.length) {
    const start = index;
    let total = 0n;
    let current = 0n;
    let any = false;
    let step = 1n;
    let last = "";
    for (; index < tokens.length; index += 1) {
      const word = tokens[index] ?? "";
      const tens = tensWords.get(word);
      const small = smallWords.get(word);
      const lead = any || last === "a" || last === "an";
      if (tens !== undefined && current % 100n === 0n) {
        // "forty", after nothing or after a hundred.
        current += tens;
        any = true;
        step = 1n;
      } else if (
        small !== undefined &&
        current % 10n === 0n &&
        (current % 100n === 0n || small < 10n)
      ) {
        // "five", or "five" after "forty"; never two units in a row.
        current += small;
        any = true;
        step = 1n;
      } else if (word === "hundred" && lead && current % 100n !== 0n) {
        current *= 100n;
        any = true;
        step = 100n;
      } else if (word === "hundred" && !any && lead) {
        current = 100n;
        any = true;
        step = 100n;
      } else if (scaleWords.has(word) && lead) {
        const scale = scaleWords.get(word) ?? 1n;
        total += (current === 0n ? 1n : current) * scale;
        current = 0n;
        any = true;
        step = scale;
      } else if (
        word === "and" &&
        any &&
        (last === "hundred" || scaleWords.has(last))
      ) {
        // "a hundred and twenty", "two thousand and five": the run goes on.
      } else if ((word === "a" || word === "an") && !any) {
        // "a thousand": the next word decides.
      } else {
        break;
      }
      last = word;
    }
    const value = total + current;
    if (any && value > 31n) {
      found.push({
        asAmount: true,
        written: tokens.slice(start, index).filter(Boolean).join(" "),
        readings: [{ scaled: value * unit, step: step * unit }],
      });
    }
    if (index === start) index += 1;
  }
  return found;
}

// The grammar --------------------------------------------------------------------------------------

/** What is stripped around a token before it is read: quotes, brackets and sentence punctuation. */
const leading = /^[("'“‘[<*_]+/u;
const trailing = /[)"'”’\]>*_.,;:!?+]+$/u;

/** Every number a sentence states that must be a confirmed figure, with how each reads. */
export function statedNumbers(text: string): StatedNumber[] {
  const words = normalised(text)
    .replaceAll(/(?<=\d)\s*[×x]\s*(?=\d)|×/gu, " ")
    .split(/\s+/u)
    .filter((word) => word !== "");
  const found: StatedNumber[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const raw = words[index] ?? "";
    if (!/\d/u.test(raw)) continue;
    const word = raw.replace(leading, "").replace(trailing, "");
    const next = words[index + 1];
    const nextBare = next?.replace(trailing, "").toLowerCase();
    const besideCurrency =
      isCurrencyWord(words[index - 1]) ||
      isCurrencyWord(next) ||
      isLedgerMark(next);
    const multiplier =
      nextBare === undefined ? undefined : multiplierWords.get(nextBare);
    for (const part of splitParts(word)) {
      const read = readToken(part, { besideCurrency, multiplier });
      if (read !== undefined) {
        found.push({
          written: part,
          readings: read.readings,
          asAmount: read.amount,
        });
      }
    }
  }
  return [...found, ...wordNumbers(normalised(text))];
}

/** A token joined by a dash or a slash that is not a date: "100-150" and "45/100" are two numbers. */
function splitParts(word: string): readonly string[] {
  if (datePatterns.some((pattern) => pattern.test(word))) return [word];
  if (/^[-+]?[\d.,']+(?:[-/][\d.,']+)+%?$/u.test(word)) {
    const sign = /^[-+]/u.test(word) ? word.slice(0, 1) : "";
    return word
      .slice(sign.length)
      .split(/[-/]/u)
      .map((part, at) => (at === 0 ? `${sign}${part}` : part));
  }
  return [word];
}

/**
 * One token's readings, or undefined when it is not a number to check: a date, a time, an id, a year
 * or a plain small number. An empty list is a number nothing can match.
 */
function readToken(
  token: string,
  context: {
    readonly besideCurrency: boolean;
    readonly multiplier: bigint | undefined;
  }
):
  | { readonly readings: readonly NumberReading[]; readonly amount: boolean }
  | undefined {
  let rest = token.replace(/^[-+(]+/u, "").replace(/[)]+$/u, "");
  let amount = context.besideCurrency;
  // A currency on the front or the back is an amount's, read off before the shape.
  const prefix = currencyPrefix.exec(rest);
  if (prefix) {
    amount = true;
    rest = rest.slice(prefix[0].length).replace(/^[-+]+/u, "");
  }
  // India's "/-" after an amount ("Rs. 4,500/-") marks it as money, as a currency does.
  if (/\d\/-$/u.test(rest)) {
    amount = true;
    rest = rest.slice(0, -2);
  }
  const suffix = /\d/u.test(rest) ? currencySuffix.exec(rest) : null;
  if (suffix && /\d$/u.test(rest.slice(0, suffix.index))) {
    amount = true;
    rest = rest.slice(0, suffix.index);
  }
  // A rate or a compound ("45/month", "30-day") is the number, read as one with a unit.
  rest = rest.replace(/(?<=\d)(?:\/|-)[\p{L}][\p{L}-]*\.?$/u, "");
  if (rest.startsWith("#") && /^#\d+$/u.test(rest)) return undefined;
  if (!amount) {
    if (datePatterns.some((pattern) => pattern.test(rest))) return undefined;
    if (timePatterns.some((pattern) => pattern.test(rest))) return undefined;
  }
  // Scientific notation is no shape a person's figure takes: a number nothing can match.
  if (/^\d+(?:\.\d+)?e[-+]?\d+$/iu.test(rest)) return { readings: [], amount };
  // An id: letters before or among its digits, or joined to them by "_".
  if (/^[\p{L}]/u.test(rest) || /\p{L}\d/u.test(rest) || rest.includes("_")) {
    return undefined;
  }
  const number = /^([\d.,']*\d)(%|[\p{L}]+\.?)?$/u.exec(rest);
  if (!number) return { readings: [], amount };
  const body = number[1] ?? "";
  const ending = (number[2] ?? "").toLowerCase().replace(/\.$/u, "");
  if (/^[ap]m$/u.test(ending) && /^\d{1,2}$/u.test(body)) return undefined;
  const scale =
    (ending === "" || ending === "%"
      ? undefined
      : multiplierSuffixes.get(ending)) ??
    (ending === "" ? context.multiplier : undefined);
  if (
    scale === undefined &&
    !amount &&
    (ending === "" ||
      ending === "%" ||
      ordinalSuffix.test(ending) ||
      /^\p{L}+$/u.test(ending)) &&
    plainAndExempt(body)
  ) {
    return undefined;
  }
  const readings = digitReadings(body);
  return {
    readings: scale === undefined ? readings : scaledBy(readings, scale),
    amount,
  };
}

/**
 * Whether one reading equals a figure's value at the claim's own precision: the figure rounded to
 * the step the claim is stated to, half away from zero, is the claim's number. A claim stated more
 * finely than the figure was confirmed stands on nothing, so it does not equal it. Magnitudes are
 * compared, since a debit is written as a plain amount as often as with its sign.
 */
export function readingEquals(
  reading: NumberReading,
  figure: { readonly scaled: bigint; readonly step: bigint }
) {
  if (reading.step < figure.step) return false;
  const magnitude = figure.scaled < 0n ? -figure.scaled : figure.scaled;
  const rounded =
    ((magnitude + reading.step / 2n) / reading.step) * reading.step;
  return rounded === reading.scaled;
}
