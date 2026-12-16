/**
 * One reading of numbers in every script (MM-NUMBERS-DAYS; multimodal review, area 5). A person in
 * India writes an amount as "2000 रुपये", "₹२०००", "Rs २,५००", "दो हज़ार रुपए", "do hazaar rupaye",
 * "2 hazar rupay", "dhai hazaar rupaye" or "डेढ़ लाख रुपये", and a transcriber under India's hints
 * writes Hinglish in Devanagari, so every one of those has to come to the same value. This reads a
 * phrase of digits or number words, with its scale words (sau, hazaar, lakh, crore, and English's
 * hundred, thousand, million) and the fractions people say (aadha, dedh, dhai, saade, sava, paune),
 * to a value in exact parts of a paisa. It reads; it never decides that a number is money: that
 * takes a currency word beside it, which `amountsIn` (`values.ts`) and provenance's `amountSaid`
 * look for.
 *
 * The digits of any script become ASCII through the card guard's own reading (`digitValue`), so
 * the guard and this read "२०००" alike. The guard's `asItReads` is not used: it drops Devanagari's
 * vowel signs ("रुपये" would read "रपय"). Pure.
 */
import { digitValue } from "../safety/card-guard";

/** A text with every digit in ASCII, and where each of its characters came from. */
export interface AsciiDigits {
  readonly text: string;
  /** `from[index]` is the position in the original; one more entry than the text, for the end. */
  readonly from: readonly number[];
}

/** Digits of any script as ASCII; every other character as it was. */
export function asciiDigits(text: string): AsciiDigits {
  let out = "";
  const from: number[] = [];
  let position = 0;
  for (const character of text) {
    const digit = /\p{Nd}/u.test(character) ? digitValue(character) : undefined;
    const shown = digit ?? character;
    out += shown;
    from.push(...Array.from({ length: shown.length }, () => position));
    position += character.length;
  }
  from.push(position);
  return { text: out, from };
}

// Words ------------------------------------------------------------------------------

/**
 * Devanagari as one spelling: a nukta dropped (ज़ is ज, ढ़ is ढ), a chandrabindu read as an
 * anusvara (पाँच is पांच). Latin letters as one spelling of the many a Hindi word is typed in:
 * long vowels single, "chh" as "ch", "z" as "j", "w" as "v".
 */
function spelling(word: string) {
  const lower = word.normalize("NFC").toLowerCase();
  if (/\p{Script=Devanagari}/u.test(lower)) {
    return lower.replaceAll("़", "").replaceAll("ँ", "ं");
  }
  return lower
    .replaceAll(/aa+/gu, "a")
    .replaceAll(/ee+|ii+/gu, "i")
    .replaceAll(/oo+/gu, "u")
    .replaceAll("chh", "ch")
    .replaceAll("z", "j")
    .replaceAll("w", "v");
}

/**
 * One to ninety-nine in Hindi, each in Devanagari and the Latin spellings people type. A closed
 * table: a word not here is not a number, whatever it looks like.
 */
const hindiNumbers: readonly (readonly [number, string, ...string[]])[] = [
  [1, "एक", "ek"],
  [2, "दो", "do"],
  [3, "तीन", "teen", "tin"],
  [4, "चार", "char"],
  [5, "पांच", "panch", "paanch"],
  [6, "छह", "छः", "छे", "chhah", "chhe", "chah", "cheh", "che"],
  [7, "सात", "saat", "sat"],
  [8, "आठ", "aath", "ath"],
  [9, "नौ", "nau"],
  [10, "दस", "das"],
  [11, "ग्यारह", "gyarah"],
  [12, "बारह", "barah"],
  [13, "तेरह", "terah"],
  [14, "चौदह", "chaudah", "chodah"],
  [15, "पंद्रह", "पन्द्रह", "pandrah"],
  [16, "सोलह", "solah"],
  [17, "सत्रह", "satrah"],
  [18, "अठारह", "atharah"],
  [19, "उन्नीस", "unnis"],
  [20, "बीस", "bis"],
  [21, "इक्कीस", "ikkis"],
  [22, "बाईस", "bais"],
  [23, "तेईस", "teis", "teyis"],
  [24, "चौबीस", "chaubis"],
  [25, "पच्चीस", "pachchis", "pachis"],
  [26, "छब्बीस", "chabbis"],
  [27, "सत्ताईस", "sattais"],
  [28, "अट्ठाईस", "अठाईस", "atthais", "athais"],
  [29, "उनतीस", "untis"],
  [30, "तीस", "tis"],
  [31, "इकतीस", "iktis", "ikattis"],
  [32, "बत्तीस", "battis"],
  [33, "तैंतीस", "taintis"],
  [34, "चौंतीस", "chauntis", "chontis"],
  [35, "पैंतीस", "paintis"],
  [36, "छत्तीस", "chattis"],
  [37, "सैंतीस", "saintis"],
  [38, "अड़तीस", "adtis", "artis"],
  [39, "उनतालीस", "untalis"],
  [40, "चालीस", "chalis"],
  [41, "इकतालीस", "iktalis"],
  [42, "बयालीस", "bayalis"],
  [43, "तैंतालीस", "taintalis"],
  [44, "चवालीस", "chavalis"],
  [45, "पैंतालीस", "paintalis"],
  [46, "छियालीस", "chiyalis"],
  [47, "सैंतालीस", "saintalis"],
  [48, "अड़तालीस", "adtalis", "artalis"],
  [49, "उनचास", "unchas"],
  [50, "पचास", "pachas"],
  [51, "इक्यावन", "ikyavan"],
  [52, "बावन", "bavan"],
  [53, "तिरपन", "tirpan"],
  [54, "चौवन", "chauvan"],
  [55, "पचपन", "pachpan"],
  [56, "छप्पन", "chappan"],
  [57, "सत्तावन", "sattavan"],
  [58, "अट्ठावन", "atthavan", "athavan"],
  [59, "उनसठ", "unsath"],
  [60, "साठ", "sath"],
  [61, "इकसठ", "iksath"],
  [62, "बासठ", "basath"],
  [63, "तिरसठ", "tirsath"],
  [64, "चौंसठ", "chaunsath"],
  [65, "पैंसठ", "painsath"],
  [66, "छियासठ", "chiyasath"],
  [67, "सड़सठ", "sadsath"],
  [68, "अड़सठ", "adsath"],
  [69, "उनहत्तर", "unhattar"],
  [70, "सत्तर", "sattar"],
  [71, "इकहत्तर", "ikhattar"],
  [72, "बहत्तर", "bahattar"],
  [73, "तिहत्तर", "tihattar"],
  [74, "चौहत्तर", "chauhattar"],
  [75, "पचहत्तर", "pachhattar", "pachattar"],
  [76, "छिहत्तर", "chihattar"],
  [77, "सतहत्तर", "sathattar"],
  [78, "अठहत्तर", "athhattar", "athattar"],
  [79, "उन्यासी", "unyasi", "unasi"],
  [80, "अस्सी", "assi"],
  [81, "इक्यासी", "ikyasi"],
  [82, "बयासी", "bayasi"],
  [83, "तिरासी", "tirasi"],
  [84, "चौरासी", "chaurasi"],
  [85, "पचासी", "pachasi"],
  [86, "छियासी", "chiyasi"],
  [87, "सत्तासी", "sattasi"],
  [88, "अट्ठासी", "atthasi", "athasi"],
  [89, "नवासी", "navasi"],
  [90, "नब्बे", "nabbe"],
  [91, "इक्यानवे", "ikyanve"],
  [92, "बानवे", "banve"],
  [93, "तिरानवे", "tiranve"],
  [94, "चौरानवे", "chauranve"],
  [95, "पंचानवे", "panchanve", "pachanve"],
  [96, "छियानवे", "chiyanve"],
  [97, "सत्तानवे", "sattanve"],
  [98, "अट्ठानवे", "atthanve", "athanve"],
  [99, "निन्यानवे", "ninyanve"],
];

const englishUnits = [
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
] as const;
const englishTens = [
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
] as const;

/**
 * Values are kept in parts of 1/400 of a unit, so paise (4 parts) and the quarter fractions
 * people say (100 parts) are both whole numbers, and every sum is exact.
 */
const part = 400;

/** A count, in parts, by its one spelling. */
const counts: ReadonlyMap<string, number> = new Map([
  ...hindiNumbers.flatMap(([value, ...forms]) =>
    forms.map((form) => [spelling(form), value * part] as const)
  ),
  ...englishUnits.map((word, at) => [spelling(word), (at + 1) * part] as const),
  ...englishTens.map(
    (word, at) => [spelling(word), (at + 2) * 10 * part] as const
  ),
  // The fractions that stand for a count: half, one and a half, two and a half.
  ...["आधा", "aadha", "adha"].map(
    (form) => [spelling(form), part / 2] as const
  ),
  ...["डेढ़", "dedh", "derh"].map(
    (form) => [spelling(form), (3 * part) / 2] as const
  ),
  ...["ढाई", "dhai", "dhaai", "adhai"].map(
    (form) => [spelling(form), (5 * part) / 2] as const
  ),
]);

/** What a word does to the count after it, in parts: "saade teen" is 3½, "paune do" 1¾. */
const modifiers: ReadonlyMap<string, number> = new Map([
  ...["साढ़े", "saade", "sadhe", "saadhe"].map(
    (form) => [spelling(form), part / 2] as const
  ),
  ...["सवा", "sava", "savaa"].map(
    (form) => [spelling(form), part / 4] as const
  ),
  ...["पौने", "paune", "pone", "poune"].map(
    (form) => [spelling(form), -part / 4] as const
  ),
]);

/**
 * Scale words, with the size of each; a scale after another must be smaller. Never "cr", which a
 * statement prints for a credit, and never "k" or "so": those are the figure reader's in
 * `values.ts`, or English.
 */
const scales: ReadonlyMap<string, number> = new Map([
  ...["सौ", "sau", "hundred"].map((form) => [spelling(form), 100] as const),
  ...["हज़ार", "हजार", "hazaar", "hazar", "hajar", "thousand"].map(
    (form) => [spelling(form), 1000] as const
  ),
  ...["लाख", "lakh", "lakhs", "lac", "lacs", "laakh"].map(
    (form) => [spelling(form), 100_000] as const
  ),
  ...["करोड़", "crore", "crores", "karod", "karor"].map(
    (form) => [spelling(form), 10_000_000] as const
  ),
  ...["million"].map((form) => [spelling(form), 1_000_000] as const),
]);

/**
 * A verb Hindi says "do" after ("de do", "bhej do", "kar do"), so "de do hazaar" is 1,000 given or
 * 2,000. A closed list of light verbs, for a parse that has two readings, never a safety verdict:
 * finding one only means both readings come back.
 */
const takesDo: ReadonlySet<string> = new Set(
  [
    "de",
    "dena",
    "bhej",
    "bhejna",
    "kar",
    "karna",
    "rakh",
    "lauta",
    "chuka",
    "dila",
    "bata",
    "दे",
    "भेज",
    "कर",
    "रख",
    "लौटा",
    "चुका",
    "दिला",
  ].map(spelling)
);

// Phrases ------------------------------------------------------------------------------

interface Token {
  readonly start: number;
  readonly end: number;
  /** The word's one spelling, or a figure as written. */
  readonly word: string;
  /** A figure's value, in parts. */
  readonly figure?: number | undefined;
}

function tokensOf(text: string): readonly Token[] {
  // A figure with its grouping and paise, or a word in any script. Made per call: a global
  // pattern remembers where it stopped.
  const tokenPattern =
    /\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?(?![\d.,]\d)|\d+(?:\.\d{1,2})?(?![\d.,]\d)|[\p{L}\p{M}]+/gu;
  // "and" only joins ("two thousand and fifty"): `joined` reads it between two tokens.
  const words = [...text.matchAll(tokenPattern)].filter(
    (match) => match[0].toLowerCase() !== "and"
  );
  return words.map((match) => {
    const raw = match[0];
    const start = match.index;
    if (!/^\d/u.test(raw)) {
      return { start, end: start + raw.length, word: spelling(raw) };
    }
    const [whole = "0", cents = ""] = raw.replaceAll(",", "").split(".");
    return {
      start,
      end: start + raw.length,
      word: raw,
      figure:
        Number(whole) * part + Number(cents.padEnd(2, "0")) * (part / 100),
    };
  });
}

/** Only spaces, a hyphen or "and" between two words of one phrase. */
function joined(
  text: string,
  left: Token | undefined,
  right: Token | undefined
) {
  if (!left || !right) return false;
  return /^(?:\s+|\s*-\s*|\s+and\s+)$/iu.test(
    text.slice(left.end, right.start)
  );
}

interface Count {
  readonly parts: number;
  /** The token after the count. */
  readonly next: number;
  readonly words: boolean;
}

/** A count at `at`: a figure, a number word or two ("fifty two"), or a modifier and a count. */
function countAt(
  text: string,
  tokens: readonly Token[],
  at: number
): Count | undefined {
  const token = tokens[at];
  if (!token) return undefined;
  if (token.figure !== undefined) {
    return { parts: token.figure, next: at + 1, words: false };
  }
  const modifier = modifiers.get(token.word);
  if (modifier !== undefined) {
    const after = tokens[at + 1];
    if (!joined(text, token, after) || !after) return undefined;
    const counted = countAt(text, tokens, at + 1);
    if (counted && counted.parts >= part) {
      return {
        parts: counted.parts + modifier,
        next: counted.next,
        words: true,
      };
    }
    // "sava lakh", "paune hazaar": a modifier straight before a scale is of one.
    return scales.has(after.word)
      ? { parts: part + modifier, next: at + 1, words: true }
      : undefined;
  }
  const value = counts.get(token.word);
  if (value === undefined) return undefined;
  // English says ninety-nine in two words.
  const tens = englishTens.findIndex((word) => spelling(word) === token.word);
  const after = tokens[at + 1];
  if (tens !== -1 && after && joined(text, token, after)) {
    const unit = englishUnits.findIndex(
      (word) => spelling(word) === after.word
    );
    if (unit !== -1 && unit < 9) {
      return { parts: value + (unit + 1) * part, next: at + 2, words: true };
    }
  }
  return { parts: value, next: at + 1, words: true };
}

interface Phrase {
  readonly start: number;
  readonly end: number;
  readonly parts: number;
  readonly words: boolean;
  readonly scaled: boolean;
  /** The token after it. */
  readonly next: number;
}

/**
 * The phrase starting at `at`: groups of a count and a scale, each scale smaller than the one
 * before ("do lakh pachaas hazaar"), then a count smaller than the last scale ("ek hazaar paanch
 * sau bees"). A scale alone is one of it ("hazaar rupaye"). Nothing when no number starts there.
 */
function phraseAt(
  text: string,
  tokens: readonly Token[],
  at: number
): Phrase | undefined {
  let parts = 0;
  let index = at;
  let lastScale = Number.POSITIVE_INFINITY;
  let words = false;
  let scaled = false;
  for (;;) {
    const token = tokens[index];
    if (!token) break;
    if (index > at && !joined(text, tokens[index - 1], token)) break;
    const counted = countAt(text, tokens, index);
    const scaleAt = counted ? counted.next : index;
    const scaleToken = tokens[scaleAt];
    const scale =
      scaleToken &&
      (scaleAt === index || joined(text, tokens[scaleAt - 1], scaleToken))
        ? scales.get(scaleToken.word)
        : undefined;
    if (scale !== undefined && scale < lastScale) {
      parts += (counted?.parts ?? part) * scale;
      words ||= counted === undefined || counted.words;
      scaled = true;
      lastScale = scale;
      index = scaleAt + 1;
      continue;
    }
    if (counted && counted.parts < lastScale * part) {
      parts += counted.parts;
      words ||= counted.words;
      index = counted.next;
    }
    break;
  }
  const first = tokens[at];
  const last = tokens[index - 1];
  if (index === at || !first || !last) return undefined;
  return {
    start: first.start,
    end: last.end,
    parts,
    words,
    scaled,
    next: index,
  };
}

export interface NumberPhrase {
  /** In the text that was read. */
  readonly start: number;
  readonly end: number;
  /** In the unit's smallest part, paise or cents: "dhai hazaar" is 2,50,000. */
  readonly minor: number;
  /** The other reading, where "do" could be a verb's helper ("de do hazaar" is 1,000 or 2,000). */
  readonly orMinor?: number | undefined;
  /** A word stood for a number ("do", "five", "डेढ़", "hazaar"), not only digits. */
  readonly words: boolean;
  /** A scale word was in it ("hazaar", "lakh", "thousand"). */
  readonly scaled: boolean;
}

const minorOfParts = (parts: number) => Math.round(parts / (part / 100));

/**
 * Every number phrase in a text, longest at each place, in the order written. A text is read as
 * given: call `asciiDigits` first for other scripts' digits.
 */
export function numberPhrasesIn(text: string): readonly NumberPhrase[] {
  const tokens = tokensOf(text);
  const found: NumberPhrase[] = [];
  let at = 0;
  while (at < tokens.length) {
    const phrase = phraseAt(text, tokens, at);
    if (!phrase) {
      at += 1;
      continue;
    }
    const first = tokens[at];
    const before = tokens[at - 1];
    // "de do hazaar": "do" may be the verb's, and the number "hazaar" alone.
    const other =
      first?.figure === undefined &&
      counts.get(first?.word ?? "") === 2 * part &&
      phrase.scaled &&
      before !== undefined &&
      takesDo.has(before.word) &&
      joined(text, before, first)
        ? phraseAt(text, tokens, at + 1)
        : undefined;
    found.push({
      start: phrase.start,
      end: phrase.end,
      minor: minorOfParts(phrase.parts),
      orMinor:
        other !== undefined && other.end === phrase.end
          ? minorOfParts(other.parts)
          : undefined,
      words: phrase.words,
      scaled: phrase.scaled,
    });
    at = phrase.next;
  }
  return found;
}

// Currency words -------------------------------------------------------------------------

/** Rupees, written after a number in either script or typed in Latin letters. */
export const rupeeWordsAfter =
  /^\s?(?:rupees?|rupaye|rupay|rupaya|rupiya|rupaiya|rupaiye|rupiye|rupaye|rs\.?|inr|\/-|रुपये|रुपए|रुपया|रुपयों|रुपैया|रु\.?)(?![\p{L}\p{M}])/iu;

/** Rupees, written before a number. */
export const rupeeMarksBefore =
  /(?:₹|(?<![\p{L}\p{M}])(?:rs\.?|inr|रु\.?))\s?$/iu;
