/**
 * Their details known by their value (decision BW55). The share gate (BW6, BW42) reads a field's
 * words and a value's shape, so their name typed into a box a look-alike labels "Reference" was no
 * name to it. This keeps, for each browser, the details of theirs the run already knows with the
 * kind each is: the vault's own (a name, the first name alone, an email, a phone, an address line,
 * the same values the browser seals as hashes, BW53) and every value a fill was read as one of
 * their details by its field. A later fill whose text is one of them, whole or as words of its own
 * inside a longer note, is gated as that detail whatever the field says: it goes only to a site
 * it was shared for (`mayShare`).
 *
 * Only keyed hashes are kept, under a key made for this process and never written anywhere, and
 * only in this process's memory: never the value, never on the run's state, never in a log. A
 * process that starts again knows none, and the gate reads the field's words as before.
 */
import { createHmac, randomBytes } from "node:crypto";
import type { PersonalKind } from "@core/browser/steps";

/** The key the hashes are made under: this process's own, never kept. */
const key = randomBytes(32);

/** The most details kept for one browser, and the longest, in words, matched inside a note. */
const mostKept = 200;
const mostWords = 12;

interface Known {
  /** Each detail's keyed hash, with the kinds it was read as. */
  readonly kinds: Map<string, Set<PersonalKind>>;
  /** How many words long each one is, so a note is read in windows of those lengths. */
  readonly sizes: Set<number>;
  /** Each phone number's keyed hash by its digits alone, its country code and trunk 0 set aside. */
  readonly phones: Set<string>;
}

/** The fewest digits a phone number is known by, its country code and trunk 0 set aside. */
const fewestPhoneDigits = 7;

/** Calling codes one or two digits long; every other is three (ITU-T E.164 assignments). */
const oneDigitCodes = new Set(["1", "7"]);
const twoDigitCodes = new Set([
  "20",
  "27",
  "30",
  "31",
  "32",
  "33",
  "34",
  "36",
  "39",
  "40",
  "41",
  "43",
  "44",
  "45",
  "46",
  "47",
  "48",
  "49",
  "51",
  "52",
  "53",
  "54",
  "55",
  "56",
  "57",
  "58",
  "60",
  "61",
  "62",
  "63",
  "64",
  "65",
  "66",
  "81",
  "82",
  "84",
  "86",
  "90",
  "91",
  "92",
  "93",
  "94",
  "95",
  "98",
]);

/**
 * A phone number as it is compared inside a note (BW55, the round's item 4): its digits alone,
 * spaces, dashes, dots and brackets set aside; a leading country code (after "+" or "00") and a
 * trunk 0 set aside too, so "+61 412 345 678", "0412 345 678" and "412-345-678" are one number.
 * Undefined where fewer than `fewestPhoneDigits` digits are left.
 */
function phoneDigitsOf(text: string) {
  const international = /^\s*(?:\+|00)/u.test(text);
  let digits = text.replace(/\D+/gu, "");
  if (international) {
    if (text.trim().startsWith("00")) digits = digits.slice(2);
    const code = oneDigitCodes.has(digits.slice(0, 1))
      ? 1
      : twoDigitCodes.has(digits.slice(0, 2))
        ? 2
        : 3;
    digits = digits.slice(code);
  }
  digits = digits.replace(/^0/u, "");
  return digits.length >= fewestPhoneDigits ? digits : undefined;
}

/** A run of a note that reads as a phone number: digits with spaces, dashes, dots or brackets. */
const phoneRuns = () => /(?:\+|\b00)?\(?\d[\d\s().-]{5,}\d/gu;

const known = new Map<string, Known>();

/** A value as it is compared: its form, case, runs of space and the marks at its ends set aside. */
function plainly(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^[^\p{L}\p{N}+]+|[^\p{L}\p{N}]+$/gu, "");
}

function hashOf(plain: string) {
  return createHmac("sha256", key).update(plain).digest("base64url");
}

/**
 * Keeps a detail of theirs for this browser, as the kind it is (BW55). Under three characters, or
 * past the cap, nothing is kept: a value that short is no detail anyone could be told by.
 */
export function knowDetail(
  sessionId: string,
  value: string,
  kind: PersonalKind
) {
  const plain = plainly(value);
  if (plain.length < 3) return;
  const words = plain.split(" ").length;
  if (words > mostWords) return;
  let held = known.get(sessionId);
  if (held === undefined) {
    held = { kinds: new Map(), sizes: new Set(), phones: new Set() };
    known.set(sessionId, held);
  }
  if (kind === "phone" && held.phones.size < mostKept) {
    const digits = phoneDigitsOf(value);
    if (digits !== undefined) held.phones.add(hashOf(`phone:${digits}`));
  }
  const hash = hashOf(plain);
  const kinds = held.kinds.get(hash);
  if (kinds !== undefined) {
    kinds.add(kind);
    return;
  }
  if (held.kinds.size >= mostKept) return;
  held.kinds.set(hash, new Set([kind]));
  held.sizes.add(words);
}

/**
 * The kinds of their details a text is (`whole`), or holds as words of their own (`inside`): what a
 * fill of it is gated as, whatever its field says (BW55). Empty where it is none of them.
 */
export function detailKindsIn(sessionId: string, text: string) {
  const whole = new Set<PersonalKind>();
  const inside = new Set<PersonalKind>();
  const held = known.get(sessionId);
  const plain = plainly(text);
  if (held === undefined || plain === "") {
    return { whole: [...whole], inside: [...inside] };
  }
  for (const kind of held.kinds.get(hashOf(plain)) ?? []) whole.add(kind);
  const words = plain.split(" ");
  for (const size of held.sizes) {
    if (size >= words.length) continue;
    for (let start = 0; start + size <= words.length; start += 1) {
      const window = plainly(words.slice(start, start + size).join(" "));
      for (const kind of held.kinds.get(hashOf(window)) ?? []) {
        inside.add(kind);
      }
    }
  }
  // A phone number of theirs inside a note in another form than the one kept: by its digits.
  if (held.phones.size > 0) {
    for (const run of text.match(phoneRuns()) ?? []) {
      const digits = phoneDigitsOf(run);
      if (digits === undefined || !held.phones.has(hashOf(`phone:${digits}`))) {
        continue;
      }
      if (run.trim() === text.trim()) whole.add("phone");
      else inside.add("phone");
    }
  }
  return { whole: [...whole], inside: [...inside] };
}

/** A browser's run is over, or starts afresh: what it knew of their details goes. */
export function forgetDetails(sessionId: string) {
  known.delete(sessionId);
}
