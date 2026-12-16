/**
 * Card details do not belong in this product. PCI rules forbid keeping a security code
 * for later use, even encrypted and even with consent, so a card that reaches a store, a
 * model or a log is already a problem. Pure, so it can stand in front of all of them.
 *
 * It reads a text the way a person would, whatever it is written in: any script's digits,
 * digits spelled out in English words, and nothing that is invisible. Then it looks for a
 * Luhn-valid run of 13 to 19 digits, and a 3 or 4 digit code beside a word that means one.
 * A Luhn-valid number from a known network, at a length that network really issues, is a
 * card whatever words are around it and whatever letter touches it. The one thing that
 * clears one is that it reads as a phone number, because people send those all day. A
 * missed card is worse than an order number getting a second look, though most long
 * numbers in a chat are not cards and Luhn alone passes one in ten, so anything less
 * card-like has to earn it. Telling someone we deleted their order number would be its own
 * failure, and `tests/card-corpus.test.ts` measures how often that happens.
 */
import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { z } from "zod";
import type { ControlPlane, JsonValue } from "../control-plane/types";

type CardFinding = "card_number" | "security_code";

export interface CardScan {
  readonly verdict: "clean" | "card";
  readonly findings: readonly CardFinding[];
  /** The text with the details taken out. The same text when there were none. */
  readonly scrubbed: string;
}

const removedNumber = "[card number removed]";
const removedCode = "[security code removed]";

/** What a transcript holds in place of a message that had a card in it. */
export const deletedCardMessage = "[Message deleted: it held card details.]";

// Reading -------------------------------------------------------------------

/**
 * A text as it reads, and where each of its characters came from, so that what is found in
 * the one can be taken out of the other. `from[index]` is the original position, and it has
 * one more entry than the text, for the end.
 */
interface Reading {
  readonly text: string;
  readonly from?: readonly number[];
}

/** Characters that sit in a number without separating anything. A person cannot see them. */
const invisible =
  // oxlint-disable-next-line eslint/no-control-regex -- Control characters are part of what it is for.
  /[\p{Cf}\p{Mn}\p{Me}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
const plainText = /^[\t\n\r\u0020-\u007e]*$/u;

/**
 * A digit in any script. Unicode lays each out as a run starting from zero. Exported for the one
 * reading of numbers in every script (`core/actions/numbers.ts`, MM-NUMBERS-DAYS): the guard itself
 * is unchanged by it.
 */
export function digitValue(character: string) {
  if (character >= "0" && character <= "9") return character;
  if (!/^\p{Nd}$/u.test(character)) return undefined;
  const code = character.codePointAt(0) ?? 0;
  let zero = code;
  while (/^\p{Nd}$/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
  return String((code - zero) % 10);
}

function readCharacters(text: string): Reading {
  if (plainText.test(text)) return { text };
  let read = "";
  const from: number[] = [];
  let position = 0;
  for (const character of text) {
    const digit = digitValue(character);
    // Compatibility forms: full width, circled, bold, and so on, read as what they are.
    const shown = digit ?? character.normalize("NFKC");
    if (digit !== undefined || !invisible.test(character)) {
      for (const unit of shown) {
        const value = digitValue(unit) ?? unit;
        read += value;
        from.push(...Array.from({ length: value.length }, () => position));
      }
    }
    position += character.length;
  }
  from.push(position);
  return { text: read, from };
}

const units = "zero|oh|nought|one|two|three|four|five|six|seven|eight|nine";
const teens =
  "ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen";
const tens = "twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety";

const unitValues: ReadonlyMap<string, string> = new Map([
  ["zero", "0"],
  ["oh", "0"],
  ["nought", "0"],
  ["one", "1"],
  ["two", "2"],
  ["three", "3"],
  ["four", "4"],
  ["five", "5"],
  ["six", "6"],
  ["seven", "7"],
  ["eight", "8"],
  ["nine", "9"],
]);
const teenValues: ReadonlyMap<string, string> = new Map(
  teens.split("|").map((word, index) => [word, String(10 + index)])
);
const tensValues: ReadonlyMap<string, string> = new Map([
  ["twenty", "2"],
  ["thirty", "3"],
  ["forty", "4"],
  ["fourty", "4"],
  ["fifty", "5"],
  ["sixty", "6"],
  ["seventy", "7"],
  ["eighty", "8"],
  ["ninety", "9"],
]);

/** One to ninety nine, as words. */
const belowHundred = `(?:${tens})(?:[\\s-]+(?:${units}))?|${teens}|${units}`;

/** Each compiled per scan, because a global pattern remembers where it stopped. */
const numberWordSource = `\\b(?:(?<thousands>${belowHundred})\\s+thousand(?:[\\s,]+(?:and\\s+)?(?<hundreds>${units})\\s+hundred)?(?:[\\s,]+(?:and\\s+)?(?<rest>${belowHundred}))?|(?<onlyHundreds>${units})\\s+hundred(?:[\\s,]+(?:and\\s+)?(?<restOfHundreds>${belowHundred}))?|(?<tens>${tens})(?:[\\s-]*(?<tensUnit>${units}))?|(?<teen>${teens})|(?:(?<times>double|triple)[\\s-]+)?(?<unit>${units}))\\b`;

/** What a word or a pair of them says, below a hundred. */
function valueBelowHundred(words: string | undefined) {
  const parts = (words ?? "").toLowerCase().split(/[\s-]+/u);
  const [first = "", second = ""] = parts;
  const teen = teenValues.get(first);
  if (teen !== undefined) return teen;
  const unit = unitValues.get(first);
  if (unit !== undefined) return unit;
  const ten = tensValues.get(first);
  return ten === undefined ? "" : `${ten}${unitValues.get(second) ?? "0"}`;
}

/** Digits read out in words, which is what a transcriber writes when it hears them. */
function numberFromWords(groups: Readonly<Record<string, string | undefined>>) {
  const word = (name: string) => groups[name]?.toLowerCase() ?? "";
  if (groups.thousands) {
    const rest = valueBelowHundred(groups.rest).padStart(2, "0");
    const hundreds = unitValues.get(word("hundreds")) ?? "0";
    return `${valueBelowHundred(groups.thousands)}${hundreds}${rest}`;
  }
  if (groups.onlyHundreds) {
    const rest = valueBelowHundred(groups.restOfHundreds).padStart(2, "0");
    return `${unitValues.get(word("onlyHundreds")) ?? ""}${rest}`;
  }
  if (groups.tens)
    return valueBelowHundred(`${word("tens")} ${word("tensUnit")}`);
  if (groups.teen) return teenValues.get(word("teen")) ?? "";
  const unit = unitValues.get(word("unit")) ?? "";
  if (groups.times) return unit.repeat(word("times") === "triple" ? 3 : 2);
  return unit;
}

function readNumberWords(reading: Reading): Reading {
  const { text, from } = reading;
  const pattern = new RegExp(numberWordSource, "giu");
  let read = "";
  const map: number[] = [];
  const copy = (start: number, end: number) => {
    read += text.slice(start, end);
    for (let index = start; index < end; index += 1) {
      map.push(from?.[index] ?? index);
    }
  };
  let position = 0;
  for (const match of text.matchAll(pattern)) {
    copy(position, match.index);
    const number = numberFromWords(match.groups ?? {});
    read += number;
    map.push(
      ...Array.from(
        { length: number.length },
        () => from?.[match.index] ?? match.index
      )
    );
    position = match.index + match[0].length;
  }
  if (position === 0) return reading;
  copy(position, text.length);
  map.push(from?.[text.length] ?? text.length);
  return { text: read, from: map };
}

function readingOf(text: string) {
  return readNumberWords(readCharacters(text));
}

/** The words as a person would read them, with every number in plain digits. */
export function asItReads(text: string) {
  return readingOf(text).text;
}

// Digits ---------------------------------------------------------------------

/** What people put between the groups of a card number, and little else does. */
function isTightSeparator(code: number) {
  return (
    code === 0x20 ||
    code === 0x2d ||
    code === 0x2e ||
    code === 0xa0 ||
    code === 0x202f ||
    code === 0x2007 ||
    code === 0x2009 ||
    code === 0x2212 ||
    (code >= 0x2010 && code <= 0x2015)
  );
}

interface DigitGroup {
  readonly digits: string;
  readonly start: number;
  readonly end: number;
  /** How it is joined to the group before it. */
  readonly gap: "tight" | "wide" | "table" | "filler";
}

function isDigitCode(code: number) {
  return code >= 48 && code <= 57;
}

function gapBetween(separator: string): DigitGroup["gap"] {
  if (separator.length === 1 && isTightSeparator(separator.charCodeAt(0))) {
    return "tight";
  }
  // What a table or a file of values is made of, where a row of numbers is not a card. An empty
  // cell between two (",,") is as much a table's as one delimiter (MD1, edit A).
  return /^[\t,;|]+$/u.test(separator) ? "table" : "wide";
}

/** How far groups can be apart, in characters that are neither a letter nor a digit. */
const maxGapChars = 3;

/**
 * What someone says between the groups of a number they are reading out, and a transcriber
 * writes down. A short list, because a word that could join anything would make one number
 * out of every four figures in a report.
 */
const fillerWords =
  "then|and|next|plus|also|dash|hyphen|space|comma|dot|period|point|slash|followed\\s+by|after\\s+that|again|okay|ok|uh|um|erm|er|ah";
/** A few of those, with the punctuation around them, up to the digit that comes next. */
const fillerGap = new RegExp(
  `^[^\\p{L}\\p{N}]{0,3}(?:${fillerWords})(?:[^\\p{L}\\p{N}]{1,3}(?:${fillerWords})){0,2}[^\\p{L}\\p{N}]{1,3}(?=[0-9])`,
  "iu"
);
const maxFillerChars = 48;

/**
 * A wide run of spaces or tabs on one line, as a PDF's or a scan's words set out a page's columns
 * or a number printed in spaced boxes. Past `maxGapChars` the groups were read as apart, so
 * "5555     5555     5555     4444" in a file reached the model whole (F3Y2). Such a gap is read
 * as a table's, so a card word and a real network's number make it a card, and a row of figures
 * with words on its line in a long text is still a row (`isWrittenAcrossGaps`).
 */
const maxColumnChars = 16;
const columnGap = new RegExp(
  `^[ \\t\\u00a0]{4,${String(maxColumnChars)}}(?=[0-9])`,
  "u"
);

/** One stretch of groups joined by short gaps. */
function digitRuns(text: string): readonly (readonly DigitGroup[])[] {
  const runs: DigitGroup[][] = [];
  let current: DigitGroup[] = [];
  let gap: DigitGroup["gap"] = "tight";
  let index = 0;
  while (index < text.length) {
    const start = index;
    while (index < text.length && isDigitCode(text.charCodeAt(index))) {
      index += 1;
    }
    if (index === start) {
      index += 1;
      continue;
    }
    current.push({ digits: text.slice(start, index), start, end: index, gap });
    let after = index;
    while (
      after < text.length &&
      after - index <= maxGapChars &&
      !/[\p{L}\p{N}]/u.test(text.charAt(after))
    ) {
      after += 1;
    }
    const joined =
      after > index &&
      after - index <= maxGapChars &&
      isDigitCode(text.charCodeAt(after));
    const column = joined
      ? undefined
      : columnGap.exec(text.slice(index, index + maxColumnChars + 1));
    const filler =
      joined || column
        ? undefined
        : fillerGap.exec(text.slice(index, index + maxFillerChars));
    if (joined) {
      gap = gapBetween(text.slice(index, after));
      index = after;
    } else if (column) {
      // A page's columns, or a number set out in spaced boxes: read as a table's cells (F3Y2).
      gap = "table";
      index += column[0].length;
    } else if (filler) {
      gap = "filler";
      index += filler[0].length;
    } else {
      runs.push(current);
      current = [];
      gap = "tight";
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

function passesLuhn(digits: string) {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let value = digits.charCodeAt(index) - 48;
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

// Networks -------------------------------------------------------------------

/** A network's family, as the carded-reference count names it (`card.reference`, MM-CARD-GUARD). */
export type CardFamily =
  | "visa"
  | "mastercard"
  | "amex"
  | "rupay"
  | "maestro"
  | "discover"
  | "diners"
  | "jcb"
  | "unionpay"
  | "other";

interface Network {
  readonly family: CardFamily;
  readonly lengths: readonly number[];
  readonly prefixes: readonly (readonly [number, number])[];
}

const sixteenUp = [16, 17, 18, 19] as const;

/**
 * Issuer ranges, as `[from, to]` on the leading digits. A range's digit count is how
 * many leading digits it reads. Wider than any one network's rules, on purpose: a card
 * that slips through is worse than an order number that gets a second look.
 */
const networks: readonly Network[] = [
  { family: "visa", lengths: [13, 16, 19], prefixes: [[4, 4]] }, // Visa
  {
    family: "mastercard",
    lengths: [16],
    prefixes: [
      [51, 55],
      [2221, 2720],
    ],
  }, // Mastercard
  {
    family: "amex",
    lengths: [15],
    prefixes: [
      [34, 34],
      [37, 37],
    ],
  }, // American Express
  {
    family: "discover",
    lengths: [16, 19],
    prefixes: [
      [6011, 6011],
      [644, 649],
      [65, 65],
    ],
  }, // Discover
  {
    family: "diners",
    lengths: [14, 16, 19],
    prefixes: [
      [300, 305],
      [309, 309],
      [36, 36],
      [38, 39],
    ],
  }, // Diners
  { family: "jcb", lengths: sixteenUp, prefixes: [[3528, 3589]] }, // JCB
  { family: "unionpay", lengths: sixteenUp, prefixes: [[62, 62]] }, // UnionPay
  { family: "other", lengths: sixteenUp, prefixes: [[2200, 2204]] }, // Mir
  {
    family: "maestro",
    lengths: [13, 14, 15, 16, 17, 18, 19],
    prefixes: [
      [50, 50],
      [56, 58],
      [63, 63],
      [67, 67],
    ],
  }, // Maestro and Verve
  {
    family: "rupay",
    lengths: [16],
    prefixes: [
      [60, 60],
      [81, 82],
      [508, 508],
      [353, 353],
      [356, 356],
    ],
  }, // RuPay
];

function networkOf(digits: string) {
  return networks.find(
    ({ lengths, prefixes }) =>
      lengths.includes(digits.length) &&
      prefixes.some(([from, to]) => {
        const width = String(from).length;
        const leading = Number(digits.slice(0, width));
        return leading >= from && leading <= to;
      })
  );
}

function fromKnownNetwork(digits: string) {
  return networkOf(digits) !== undefined;
}

/** The way a card number is written: no dates, no 3-7-7 order numbers, no phone groups. */
function groupedLikeACard(groups: readonly DigitGroup[]) {
  if (groups.length === 1) return true;
  if (groups.length > 5) return false;
  return groups.every((group, index) => {
    if (index === 0) return group.digits.length >= 4;
    return index === groups.length - 1 || group.digits.length >= 3;
  });
}

function isFourByFour(groups: readonly DigitGroup[]) {
  return (
    groups.length === 4 && groups.every((group) => group.digits.length === 4)
  );
}

/** Read out a digit or a pair at a time. A list of small numbers looks the same, so a list stops it. */
function isReadOut(groups: readonly DigitGroup[]) {
  const size = groups[0]?.digits.length;
  return (
    (size === 1 || size === 2) &&
    groups.length >= 7 &&
    groups.every((group) => group.digits.length === size)
  );
}

/**
 * How many digits were said together. Small pieces with nothing between them count as one,
 * so "4242 42 42" is two fours, and so is "4,242" read as a figure, which a transcriber
 * will write when it hears a thousand.
 */
function chunkSizes(groups: readonly DigitGroup[]) {
  const sizes: number[] = [];
  let previous: DigitGroup | undefined;
  for (const group of groups) {
    const size = group.digits.length;
    const small = (previous?.digits.length ?? 9) <= 3 && size <= 3;
    const together = group.gap === "tight" || group.gap === "table";
    const last = sizes.length - 1;
    if (previous && together && small && (sizes[last] ?? 9) + size <= 4) {
      sizes[last] = (sizes[last] ?? 0) + size;
    } else {
      sizes.push(size);
    }
    previous = group;
  }
  return sizes;
}

/** Fours with whatever is left at the end, the way any network's number gets read out. */
function isInFours(sizes: readonly number[]) {
  const last = sizes.at(-1) ?? 0;
  return (
    sizes.length >= 4 &&
    sizes.length <= 5 &&
    sizes.slice(0, -1).every((size) => size === 4) &&
    last >= 1 &&
    last <= 4
  );
}

/** Any of the ways a card number really gets written or said. A phone's groups are not. */
function writtenLikeACard(groups: readonly DigitGroup[]) {
  const sizes = chunkSizes(groups);
  const layout = sizes.join("-");
  return (
    isReadOut(groups) ||
    isInFours(sizes) ||
    layout === "4-6-5" ||
    layout === "4-6-4"
  );
}

// Context --------------------------------------------------------------------

const contextReach = 40;

const cardWords =
  /\b(?:cards?|credit|debit|ccn?|cvv2?|cvc2?|expir(?:y|es)|exp|visa|mastercard|amex|rupay|maestro)\b|card[0-9]/iu;

/** Words that say a number is for dialling. The only other thing a number gets to be. */
const phoneWords =
  /\b(?:phones?|tel|telephone|call|calling|ring|text|fax|mobile|cell|whatsapp|number is|contact)\b/iu;

/** Whether a text holds one of the guard's card words, for a caller that must fail closed near one. */
function saysCard(text: string) {
  return cardWords.test(text);
}

function nearby(text: string, start: number, end: number) {
  return text.slice(Math.max(0, start - contextReach), end + contextReach);
}

function isLetter(character: string | undefined) {
  return character !== undefined && /\p{L}/u.test(character);
}

/** Past this, a text is a file or a page, where rows of figures are everyday. */
const chatLengthChars = 400;
/** Beside a number written across wide gaps. Any more around it, and it is a list. */
const maxGroupsBeside = 3;

function lineAround(text: string, start: number, end: number) {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const to = text.indexOf("\n", end);
  return text.slice(from, to === -1 ? text.length : to);
}

/**
 * A number someone dials: a plus in front, or a word for it nearby and digits that are a
 * real number somewhere. E.164 stops at 15, so anything longer is not one, whatever it says.
 */
function readsAsPhone(
  text: string,
  start: number,
  digits: string,
  around: string
) {
  if (digits.length > 15) return false;
  if (text[start - 1] === "+") return true;
  return (
    phoneWords.test(around) &&
    parsePhoneNumberFromString(`+${digits}`)?.isValid() === true
  );
}

/** Groups joined by more than a space or a hyphen. It has to look like nothing else. */
function isWrittenAcrossGaps(
  text: string,
  groups: readonly DigitGroup[],
  digits: string,
  runLength: number
) {
  if (runLength - groups.length > maxGroupsBeside) return false;
  const start = groups[0]?.start ?? 0;
  const end = groups.at(-1)?.end ?? 0;
  const carded = cardWords.test(nearby(text, start, end));
  // Across a table's gap, a group that is the whole part of an amount with paise (1299 of
  // "1299.00") or the start of a date (03 of "03/08/2026") is its own cell's figure, never a
  // card's piece, unless the groups are a card's own (MD1, edit B3). A statement's reference
  // joined into the amount after it took that amount and shifted the row a column left.
  const intoAFigure = groups
    .slice(1)
    .some(
      (group) =>
        group.gap === "table" &&
        /^(?:\.\d{2}(?!\d)|[/-]\d)/u.test(text.slice(group.end, group.end + 4))
    );
  if (intoAFigure && !writtenLikeACard(groups)) return false;
  // Said to be a card, a number from a real network is one, in whatever pieces it came.
  if (carded && fromKnownNetwork(digits)) return true;
  if (!writtenLikeACard(groups)) return false;
  if (!carded && !fromKnownNetwork(digits)) return false;
  // A row in a spreadsheet can read like this, one time in fifty.
  return (
    !groups.slice(1).some((group) => group.gap === "table") ||
    carded ||
    text.length <= chatLengthChars ||
    !/\p{L}/u.test(lineAround(text, start, end))
  );
}

/**
 * A date picker's run of days, as its page text gives it: "1 2 3 4 5 6 7 8 9 10 11 12 13", each
 * group a day of a month (one or two digits, 1 to 31) and each the day after the one before, or a
 * 1 after a month's last days. A card is never written or read out so, and a calendar is: Google
 * Hotels' reached the browser worker as "1 [card number removed] 14 15" on the live hotel asks of
 * 2026-11-09, since "2345678910111213" passes Luhn from a Mastercard range (decision FS2). Only a
 * whole stretch of such days is let through; one with anything else in it is read as before.
 */
function isRunOfDays(groups: readonly DigitGroup[]) {
  if (groups.length < 4) return false;
  let before: number | undefined;
  for (const group of groups) {
    if (group.digits.length > 2) return false;
    const day = Number(group.digits);
    if (day < 1 || day > 31) return false;
    if (
      before !== undefined &&
      day !== before + 1 &&
      !(day === 1 && before >= 28)
    ) {
      return false;
    }
    before = day;
  }
  return true;
}

/**
 * Groups that are a written figure's or a date's own: a later group that heads an amount or a
 * date ("1" of "1,299.00", "861" of "861.11", "2026" of "2026-08-04", "07" of "07-Aug-2026"), or a
 * first group that ends a date ("26" of "01/08/26"). In a page's or a file's text a cell stands
 * apart from the next by a space or a line, not only by a table's delimiter, so B3's rule
 * (`isWrittenAcrossGaps`) holds at those gaps too there: such groups are never a card's pieces
 * unless they are written as a card's are (MM-CARD-GUARD's edit E, decision SD9). A chat line,
 * 400 characters or fewer, is read as before.
 */
function piecesOfAFigure(text: string, groups: readonly DigitGroup[]) {
  if (text.length <= chatLengthChars || groups.length < 2) return false;
  if (writtenLikeACard(groups)) return false;
  const first = groups[0];
  const endsADate =
    first !== undefined &&
    /\d[/-]$/u.test(text.slice(Math.max(0, first.start - 2), first.start));
  return (
    endsADate ||
    groups
      .slice(1)
      .some((group) =>
        /^(?:[.,]\d{2,3}(?!\d)|[/-]\d|[\s-](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b)/iu.test(
          text.slice(group.end, group.end + 12)
        )
      )
  );
}

/** Is this stretch of digits a card? Everything that says no has to be earned above. */
function looksLikeACard(
  text: string,
  groups: readonly DigitGroup[],
  digits: string,
  run: { readonly startsIt: boolean; readonly length: number }
) {
  const start = groups[0]?.start ?? 0;
  const end = groups.at(-1)?.end ?? 0;
  if (digits.length < 13 || digits.length > 19) return false;
  if (/^(\d)\1+$/u.test(digits) || !passesLuhn(digits)) return false;
  if (isRunOfDays(groups)) return false;
  if (piecesOfAFigure(text, groups)) return false;
  const network = fromKnownNetwork(digits);
  const fourByFour = isFourByFour(groups);
  const around = nearby(text, start, end);
  const carded = cardWords.test(around);
  // A letter against it makes it part of a code, unless it is a number a card could be.
  const touching = isLetter(text[start - 1]) || isLetter(text[end]);
  if (touching && !carded && !network && !fourByFour) return false;
  if (groups.slice(1).some((group) => group.gap !== "tight")) {
    return isWrittenAcrossGaps(text, groups, digits, run.length);
  }

  // Written as a card is written. No word around it changes what this is. Four groups inside
  // a longer run are a window on something else, such as an IBAN, unless a network says not.
  if (fourByFour && (network || run.length === groups.length)) return true;
  if (carded) return true;
  // The only thing that clears a real network's number, at a length it really issues.
  if (readsAsPhone(text, start, digits, around)) return false;
  if (!network) return false;
  if (writtenLikeACard(groups)) return true;
  // One whole number, unless it is the tail of something joined up, like 12-30569309025904.
  if (groups.length === 1) {
    return run.startsIt || digits.length === 16 || text[start - 1] === " ";
  }
  // The tail of something longer, like 114-1234567-1234567, is that something's tail.
  return run.startsIt && groupedLikeACard(groups);
}

/**
 * An expiry straight after a card number, with or without a word for it. A figure with paise
 * ("1299.00") is never a bare MMYY, and the start of a whole date ("02/08/2026") is never an
 * MM/YY (MD1, edit D).
 */
const followingExpiry =
  /^[\s,;:/-]*(?:(?:(?:exp\w*|valid\s+thru|until)[\s:.-]*(?:0?[1-9]|1[0-2])\s+(?:\d{4}|\d{2}))|(?:(?:exp\w*|valid\s+thru|until)[\s:.-]*)?(?:(?:0?[1-9]|1[0-2])\s*[/-]\s*(?:\d{4}|\d{2})(?![/-]\d)|(?:0[1-9]|1[0-2])\d{2}(?!\.\d{1,2}(?!\d))))(?!\d)/iu;

/**
 * A code straight after a card number or its expiry, with or without a word for it. A figure
 * with paise ("1399.00") is never a bare code (MD1, edit C), nor is the year that starts a date
 * ("2026-08-04" on a statement's next line; decision SD9, as edit D is for an expiry).
 */
const followingCode =
  /^[\s,;:/-]*(?:(?:(?:cvv2?|cvc2?|csc|cid|security\s+code|sec\s+code|code|pin)[\s:.#=-]*\d(?:[ ,-]?\d){2,3})|\d{3,4}(?!\.\d{1,2}(?!\d))(?![/-]\d))(?!\d)/iu;

/** How far past a card number its details reach. Only what is really there counts. */
function detailsEnd(text: string, from: number) {
  let end = from;
  const expiry = followingExpiry.exec(text.slice(end, end + 32));
  if (expiry) end += expiry[0].length;
  const code = followingCode.exec(text.slice(end, end + 32));
  if (code) end += code[0].length;
  return end;
}

interface Removal {
  readonly start: number;
  readonly end: number;
  readonly finding: CardFinding;
  /** For a number: its groups are a card's own (`writtenLikeACard`), as people write or read one. */
  readonly asACard?: boolean;
  /** For a number: an expiry or a code after it went with it. */
  readonly withDetails?: boolean;
  /** For a number: its digits, as read, for the network family a count may carry. */
  readonly digits?: string;
  /** For a number: a card word sat near it. */
  readonly carded?: boolean;
}

function numberRemovals(text: string): readonly Removal[] {
  const removals: Removal[] = [];
  for (const run of digitRuns(text)) {
    let from = 0;
    while (from < run.length) {
      const match = longestMatch(text, run, from);
      if (match === undefined) {
        from += 1;
        continue;
      }
      const groups = run.slice(from, match + 1);
      const numberEnd = run[match]?.end ?? 0;
      const start = run[from]?.start ?? 0;
      const end = detailsEnd(text, numberEnd);
      removals.push({
        start,
        end,
        finding: "card_number",
        asACard: writtenLikeACard(groups),
        withDetails: end > numberEnd,
        digits: groups.map((group) => group.digits).join(""),
        carded: cardWords.test(nearby(text, start, numberEnd)),
      });
      from = match + 1;
      // What the details swallowed cannot start another number.
      while ((run[from]?.start ?? Infinity) < (removals.at(-1)?.end ?? 0)) {
        from += 1;
      }
    }
  }
  return removals;
}

/** The last group of the longest card number starting at this group, if there is one. */
function longestMatch(
  text: string,
  run: readonly DigitGroup[],
  from: number
): number | undefined {
  let digits = "";
  let found: number | undefined;
  for (let to = from; to < run.length; to += 1) {
    digits += run[to]?.digits ?? "";
    if (digits.length > 19) break;
    if (
      looksLikeACard(text, run.slice(from, to + 1), digits, {
        startsIt: from === 0,
        length: run.length,
      })
    ) {
      found = to;
    }
  }
  return found;
}

// Security codes -------------------------------------------------------------

/** Each is compiled per scan, because a global pattern remembers where it stopped. */
const codePatterns = [
  // A word for a code, then the code, which can be read out a digit at a time.
  /\b(?:cvv2?|cvc2?|csc|cvn|security\s+code|sec\s+code|card\s+code|card\s+verification(?:\s+(?:code|value|number))?)\b[^\p{Nd}\n]{0,16}(?<!\p{Nd})(?:\p{Nd}{3,4}|\p{Nd}(?:[ ,-]\p{Nd}){2,3})(?!\p{Nd})/iu,
  // The code, then a word that can only mean it.
  /(?<!\p{Nd})\p{Nd}{3,4}(?!\p{Nd})[^\p{Nd}\n]{0,16}\b(?:cvv2?|cvc2?)\b/iu,
  // A card's own word for a code that is otherwise a word for many things.
  /\b(?:cards?|credit|debit|visa|master\s?card|amex|american\s+express)\b[^\n]{0,40}\b(?:cid|pin)\b[^\p{Nd}\n]{0,16}(?<!\p{Nd})\p{Nd}{3,4}(?!\p{Nd})/iu,
] as const;

/** A building has a security code too, and telling someone off for it would be silly. */
const notACardCode =
  /\b(?:door|gate|alarm|building|apartment|flat|lobby|garage|wi-?fi|locker|entry)\b/iu;

/**
 * A phone or reference number written in groups: 3 to 5 digits each, joined by one space, dot or
 * hyphen, an area code in brackets allowed, 9 to 15 digits in all (a national number's shortest,
 * and E.164's ceiling). Compiled per scan, as `codePatterns` are.
 */
const groupedNumber =
  /(?<![\p{Nd}.,])(?:\(\p{Nd}{3,5}\)[ .-]?|\p{Nd}{3,5}[ .-])(?:\p{Nd}{3,5}[ .-]){0,3}\p{Nd}{3,5}(?!\p{Nd}|[.,]\p{Nd})/u;

/**
 * Whether a code's digits are one group of a longer number written in groups (decision FIO1). A
 * code is 3 or 4 digits standing alone, so the 1860 of a statement's "never share your CVV or PIN.
 * Call 1860 500 1234" is a helpline's first group, never a code, and refusing the whole statement
 * for it turned away every card statement that carries the warning. Only a number of 9 or more
 * digits whose every group is 3 or more clears it, so an expiry after a code ("123 08-2028" or
 * "123 0828") never does, and one in which the guard finds a card never does either.
 */
function inALongerNumber(
  text: string,
  start: number,
  end: number,
  cards: () => readonly Removal[]
) {
  for (const match of text.matchAll(new RegExp(groupedNumber.source, "gu"))) {
    const from = match.index;
    const to = from + match[0].length;
    if (from > start || to < end) continue;
    const digits = match[0].replaceAll(/\D/gu, "").length;
    if (digits < 9 || digits > 15) continue;
    return !cards().some((card) => card.start < to && card.end > from);
  }
  return false;
}

/** Where a code's own digits sit in what its pattern matched: its head for the second, else its tail. */
const codeDigitsAtHead = /^\p{Nd}{3,4}/u;
const codeDigitsAtTail = /\p{Nd}(?:[ ,-]?\p{Nd})*$/u;

function codeRemovals(text: string): readonly Removal[] {
  const found: Removal[] = [];
  let cards: readonly Removal[] | undefined;
  const cardsIn = () => (cards ??= numberRemovals(text));
  for (const [at, pattern] of codePatterns.entries()) {
    for (const match of text.matchAll(new RegExp(pattern.source, "giu"))) {
      const start = match.index;
      const end = start + match[0].length;
      const before = text.slice(Math.max(0, start - 24), start);
      if (!/\bcvv|cvc\b/iu.test(match[0]) && notACardCode.test(before)) {
        continue;
      }
      const digits = (at === 1 ? codeDigitsAtHead : codeDigitsAtTail).exec(
        match[0]
      );
      if (digits !== null) {
        const from = start + digits.index;
        if (inALongerNumber(text, from, from + digits[0].length, cardsIn)) {
          continue;
        }
      }
      found.push({ start, end, finding: "security_code" });
    }
  }
  return found;
}

// The scan -------------------------------------------------------------------

/** Anything that could read as a digit. Nearly every message has none, and stops here. */
const nothingToRead = new RegExp(
  `\\p{N}|\\b(?:${units}|${teens}|${tens})\\b`,
  "iu"
);

/** Whether a text has anything in it that could be part of a number. */
export function holdsDigits(text: string) {
  return nothingToRead.test(text);
}

export function scanForCards(text: string): CardScan {
  if (!nothingToRead.test(text)) {
    return { verdict: "clean", findings: [], scrubbed: text };
  }
  const reading = readingOf(text);
  const removals = [
    ...numberRemovals(reading.text),
    ...codeRemovals(reading.text),
  ].toSorted((left, right) => left.start - right.start);
  if (removals.length === 0) {
    return { verdict: "clean", findings: [], scrubbed: text };
  }
  const original = (index: number) => reading.from?.[index] ?? index;
  let scrubbed = "";
  let position = 0;
  let reached = 0;
  for (const removal of removals) {
    if (removal.start < reached) {
      // Inside what was already removed. It may still reach further.
      reached = Math.max(reached, removal.end);
      position = Math.max(position, original(removal.end));
      continue;
    }
    scrubbed += text.slice(position, original(removal.start));
    scrubbed += removal.finding === "card_number" ? removedNumber : removedCode;
    reached = removal.end;
    position = original(removal.end);
  }
  scrubbed += text.slice(position);
  return {
    verdict: "card",
    findings: [...new Set(removals.map((removal) => removal.finding))],
    scrubbed,
  };
}

// A file's words --------------------------------------------------------------

/**
 * How many of a card's digits a file's words may still show: its last 4, never more (FCG1). PCI's
 * ceiling for a shown number is the first 6 and the last 4, and a non-issuer may keep the last 4
 * under RBI's card-on-file rules, so this is a fixed constant and never a setting.
 */
const shownCardDigits = 4;

/** What a card number in a file's words becomes: "[card ending 4444]". */
function cardEnding(digits: string) {
  return `[card ending ${digits.slice(-shownCardDigits)}]`;
}

/** Why a file's words were refused whole: closed codes, safe for a metric or a span. */
export type FileCardRefusal = "card_code" | "with_details" | "unsure";

export type FileCardMask =
  | { readonly verdict: "clean"; readonly text: string }
  | {
      readonly verdict: "masked";
      /**
       * Every card number as `cardEnding`, or, where a last 4 would join a figure beside it, as
       * `[card number removed]`; every other character as it was.
       */
      readonly text: string;
      readonly cards: number;
    }
  | { readonly verdict: "refuse"; readonly reason: FileCardRefusal };

/**
 * Whether a window of a page's text could still hold a card the guard did not take: a card word
 * in it, and digit groups joined by commas, semicolons, spaces or a line break that come to 13
 * digits or more once its dates and its amounts with paise are set aside. Inside a page, a card
 * split into groups with an amount after it reads to the guard as a list, so this asks the
 * plainer question and refuses on a yes (fail closed; decisions SD9, FCG1).
 */
function mayHoldACard(window: string) {
  if (!saysCard(window)) return false;
  const bare = window
    .replaceAll(/(?<!\d)\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}(?!\d)/gu, " ")
    .replaceAll(
      /(?<!\d)\d{1,2}[\s-](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s,-]+\d{2,4}(?!\d)/giu,
      " "
    )
    .replaceAll(/(?<![\d,.])(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2}(?!\d)/gu, " ");
  return [...bare.matchAll(/\d+(?:[\s,;|./-]{1,3}\d+)+/gu)].some(
    (run) => run[0].replaceAll(/\D/gu, "").length >= 13
  );
}

/** A card's own digits, wherever they sit: a length and an issuer a network uses, and Luhn. */
function isCardDigits(digits: string) {
  return (
    digits.length >= 13 &&
    digits.length <= 19 &&
    !/^(\d)\1+$/u.test(digits) &&
    passesLuhn(digits) &&
    fromKnownNetwork(digits)
  );
}

/** How many digits of a figure can sit against a card's with no space between them. */
const maxFigureDigits = 7;

/**
 * Whether a file's words hold a card number run into a figure beside it, with no space between:
 * "5555555555554444" then "1,230.00" in the next column read as "55555555555544441,230.00" when a
 * PDF's columns touch, and as one group of 20 digits it is no card to the scan (F3Y3). Near a card
 * word, a run with a network's number at its head and a figure's whole part after it, or a figure's
 * paise before it and the number after, is refused, fail closed, since which digits are the card's
 * cannot be known for sure.
 */
function gluedToAFigure(text: string) {
  const read = asItReads(text);
  for (const match of read.matchAll(/(?<!\d)\d{14,}(?!\d)/gu)) {
    const run = match[0];
    const start = match.index;
    const end = start + run.length;
    const intoAFigure = /^[.,]\d/u.test(read.slice(end, end + 2));
    const afterAFigure = /\d[.,]$/u.test(
      read.slice(Math.max(0, start - 2), start)
    );
    if (!intoAFigure && !afterAFigure) continue;
    if (!saysCard(nearby(read, start, end))) continue;
    for (let length = 13; length <= 19 && length < run.length; length += 1) {
      const over = run.length - length;
      if (over > maxFigureDigits) continue;
      if (intoAFigure && isCardDigits(run.slice(0, length))) return true;
      if (afterAFigure && over <= 2 && isCardDigits(run.slice(over)))
        return true;
    }
  }
  return false;
}

/**
 * A file's words with every card number shown by its last 4 digits alone (the founders,
 * 2026-11-16; decision FCG1, amending V29, SD9 and MD1 for the words path). A statement, a bill or
 * a receipt always carries the cardholder's own number, and only our own extracted words go on,
 * so the number can be cut down where the file itself could not. It finds exactly what
 * `scanForCards` finds, and still refuses the whole file, fail closed, for a security code
 * anywhere, an expiry or a code beside a number, a window that may hold a card split into pieces
 * the guard did not take (`mayHoldACard`, SD9's own check, over the words with every number taken
 * out), two findings that overlap, and masked words that do not scan clean a second time. Where a
 * last 4 beside a figure would read as part of a longer number, every number goes whole instead.
 */
export function maskCardsInFile(text: string): FileCardMask {
  const scan = scanForCards(text);
  if (gluedToAFigure(text)) return { verdict: "refuse", reason: "unsure" };
  if (scan.verdict === "clean") return { verdict: "clean", text };
  const reading = readingOf(text);
  const removals = [
    ...numberRemovals(reading.text),
    ...codeRemovals(reading.text),
  ].toSorted((left, right) => left.start - right.start);
  if (removals.some((removal) => removal.finding === "security_code")) {
    return { verdict: "refuse", reason: "card_code" };
  }
  if (removals.some((removal) => removal.withDetails === true)) {
    return { verdict: "refuse", reason: "with_details" };
  }
  const lines = scan.scrubbed.split("\n");
  const splitCard = lines.some(
    (line, at) =>
      mayHoldACard(line) ||
      (at > 0 && mayHoldACard(`${lines[at - 1] ?? ""}\n${line}`))
  );
  if (splitCard) return { verdict: "refuse", reason: "unsure" };
  const original = (index: number) => reading.from?.[index] ?? index;
  let masked = "";
  let position = 0;
  for (const removal of removals) {
    const start = original(removal.start);
    // Two findings over the same digits: which of them is the card is not known.
    if (start < position || removal.digits === undefined) {
      return { verdict: "refuse", reason: "unsure" };
    }
    masked += text.slice(position, start);
    masked += cardEnding(removal.digits);
    position = original(removal.end);
  }
  masked += text.slice(position);
  if (scanForCards(masked).verdict === "clean") {
    return { verdict: "masked", text: masked, cards: removals.length };
  }
  // A last 4 beside a figure can read as the start of a longer number (4 of SD9's 507 statements):
  // then each number goes whole, as SD9 took them out, which shows less, never more.
  if (scanForCards(scan.scrubbed).verdict === "clean") {
    return { verdict: "masked", text: scan.scrubbed, cards: removals.length };
  }
  return { verdict: "refuse", reason: "unsure" };
}

/** Where the scan found each card detail in a text, and how it was written. */
export interface CardPlace {
  /** In the text as given. */
  readonly start: number;
  readonly end: number;
  readonly finding: CardFinding;
  /** A number whose groups are a card's own: in fours, 4-6-5 or 4-6-4, or read out a digit at a time. */
  readonly asACard: boolean;
  /** A number taken with an expiry or a code after it. */
  readonly withDetails: boolean;
  /** A card word sat within reach of it. */
  readonly carded: boolean;
  /** A number's network family, for a count. Never its digits. */
  readonly family: CardFamily | undefined;
}

/**
 * What `scanForCards` takes out, place by place, read the same way, so a caller can ask how each
 * one was written before it decides what to do with a whole file (MM-CARD-GUARD's edit E). It
 * finds exactly what the scan finds: the guard's verdict is the scan's, and nothing here changes it.
 */
export function cardPlaces(text: string): readonly CardPlace[] {
  if (!nothingToRead.test(text)) return [];
  const reading = readingOf(text);
  const original = (index: number) => reading.from?.[index] ?? index;
  return [...numberRemovals(reading.text), ...codeRemovals(reading.text)]
    .toSorted((left, right) => left.start - right.start)
    .map((removal) => ({
      start: original(removal.start),
      end: original(removal.end),
      finding: removal.finding,
      asACard: removal.asACard === true,
      withDetails: removal.withDetails === true,
      carded: removal.carded === true,
      family:
        removal.digits === undefined
          ? undefined
          : (networkOf(removal.digits)?.family ?? "other"),
    }));
}

/** A value on its own, with its field's name to say what it is. */
function scrubbedAs(field: string | undefined, text: string) {
  const scan = scanForCards(text);
  if (scan.verdict === "card" || field === undefined) return scan.scrubbed;
  const labelled = `${field}: `;
  const asLabelled = scanForCards(`${labelled}${text}`).scrubbed;
  return asLabelled.startsWith(labelled)
    ? asLabelled.slice(labelled.length)
    : removedNumber;
}

/**
 * The same scan over a tool's input or result, which a model reads as JSON. Each value is
 * read on its own, however deep, because a card is never spread across fields and the
 * punctuation between them would read as the gaps between groups.
 */
export function scrubCardsInJson(value: JsonValue, field?: string): JsonValue {
  if (Array.isArray(value)) {
    const items = value.map((item) => scrubCardsInJson(item, field));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (!(value instanceof Object)) {
    // `null` and a boolean read as words here, and neither one is ever a card.
    const scrubbed = scrubbedAs(field, String(value));
    return scrubbed === String(value) ? value : scrubbed;
  }
  const entries = Object.entries(value).map(
    ([key, item]) =>
      [scanForCards(key).scrubbed, scrubCardsInJson(item, key)] as const
  );
  const changed = entries.some(
    ([key, item]) => !Object.hasOwn(value, key) || item !== value[key]
  );
  return changed ? Object.fromEntries(entries) : value;
}

/** A field that carries a picture's bytes, which are not words a card could be read from. */
const pictureBytesField = /Base64$/u;

const wordsOrFigure = z.union([z.string(), z.number()]);
const list = z.array(z.unknown());
/** An object a tool built itself, not bytes, a date or anything else with a class of its own. */
const plainObject = z.record(z.string(), z.unknown()).refine((value) => {
  const prototype: unknown = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
});

/**
 * The same scan over what a tool returns before anything keeps it (F27, decision KE1): a tool's
 * result is stored in its run's rows the moment it returns, so it has to be clean then, not only
 * on its way to a vendor. Unlike `scrubCardsInJson` it takes anything a tool may return: bytes, a
 * date and an absent field stay as they were, and so does a picture's base64, which is no text.
 * The same value comes back when there was nothing to take out, and a figure that was a card
 * comes back as the words that say it was taken out, as `scrubCardsInJson` does.
 */
export function scrubCardsInResult<TValue>(
  value: TValue,
  field?: string
): TValue {
  return scrubbedResult(value, field);
}

function scrubbedResult<TValue>(
  value: TValue,
  field: string | undefined
): TValue {
  const plain = wordsOrFigure.safeParse(value);
  if (plain.success) {
    const written = String(plain.data);
    if (!holdsDigits(written)) return value;
    const scrubbed = scrubbedAs(field, written);
    // SAFETY: a card in a string or a figure becomes the words that say it was removed, the one
    // change of shape `scrubCardsInJson` makes too; anything else comes back as it was.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one replacement, as above.
    return scrubbed === written ? value : (scrubbed as TValue);
  }
  const items = list.safeParse(value);
  if (items.success) {
    const scrubbed = items.data.map((item) => scrubbedResult(item, field));
    if (scrubbed.every((item, index) => item === items.data[index]))
      return value;
    // SAFETY: the same array, item by item, each item scrubbed in its own shape.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A copy of the caller's own array.
    return scrubbed as TValue;
  }
  const object = plainObject.safeParse(value);
  if (!object.success) return value;
  const entries = Object.entries(object.data).map(
    ([key, item]) =>
      [
        scanForCards(key).scrubbed,
        pictureBytesField.test(key) ? item : scrubbedResult(item, key),
      ] as const
  );
  const changed = entries.some(
    ([key, item]) =>
      !Object.hasOwn(object.data, key) || item !== object.data[key]
  );
  // SAFETY: the same object, field by field, each value scrubbed in its own shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A copy of the caller's own object.
  return changed ? (Object.fromEntries(entries) as TValue) : value;
}

export function cardRefusalText(plane: Pick<ControlPlane, "copy" | "product">) {
  return plane.copy.cardRefusal.replaceAll("{{name}}", plane.product.name);
}

/** Said to someone whose file was refused unread for its card details (FCG2). */
export function cardFileRefusalText(
  plane: Pick<ControlPlane, "copy" | "product">
) {
  return plane.copy.cardFileRefusal.replaceAll("{{name}}", plane.product.name);
}

export type InboundTextVerdict =
  | { readonly outcome: "pass"; readonly text: string }
  | {
      readonly outcome: "refuse";
      /** What goes in the transcript instead. Nothing of the message survives in it. */
      readonly storedBody: string;
      /** Said to the person. The turn ends there, and no model hears about it. */
      readonly reply: string;
      readonly findings: readonly CardFinding[];
    };

/**
 * What a channel calls on the raw text of an inbound message, before any store or model.
 * A card anywhere in it means the whole message goes: "I deleted that" has to be true,
 * and the words around a card are as much a person's business as the card.
 */
export function guardInboundText(
  text: string,
  plane: Pick<ControlPlane, "copy" | "product">
): InboundTextVerdict {
  const scan = scanForCards(text);
  if (scan.verdict === "clean") return { outcome: "pass", text };
  return {
    outcome: "refuse",
    storedBody: deletedCardMessage,
    reply: cardRefusalText(plane),
    findings: scan.findings,
  };
}
