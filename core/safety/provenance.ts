/**
 * Whether a value in a tool's arguments can be shown to be theirs. A model reads everything and
 * writes its arguments as free JSON, so nothing records where a string came from and no value has
 * a known origin. So this asks for positive evidence, and only on a session that has read
 * something: what they typed, one of their own records, something they already said yes to, an
 * address a search they asked for listed, or, for an id, something a tool issued. Everything else
 * is not shown to be theirs, whether or not it appears in what was read. What was read and what
 * was forwarded only say what to tell them when they are asked. They never clear a value, because
 * a page that wants a value changed writes the new one down. Trusted values also do not show who
 * decided to act, so a write to their accounts needs a word of theirs for it as well.
 *
 * A click is the exception. What it was told to press is a ref a page handed over or a coordinate,
 * which says nothing, so a click goes by what it really hits. Pure. See docs/architecture.md
 * section 8.
 */
import { z } from "zod";
import { jsonObjectSchema } from "../control-plane/types";
import type { JsonObject, JsonValue, ToolSlot } from "../control-plane/types";
import {
  asciiDigits,
  numberPhrasesIn,
  rupeeMarksBefore,
  rupeeWordsAfter,
} from "../actions/numbers";
import { currencyDigits, priceText } from "../turn/disclosure";
import {
  carriedBy,
  exactAddressesWrittenIn,
  exactLink,
  identifiersIn,
  isTheirLongNumber,
  maskedAddressForms,
  normalizedLink,
  originsIn,
  piecesOfAddress,
  stemOf,
  whatTheySaid,
  wordsOfName,
} from "./saved-text";
import type {
  Said,
  SavedFinding,
  SavedReach,
  Source,
  WhatWasRead,
} from "./saved-text";
import { normalizeHost } from "./untrusted";
import {
  clockIsTheirs,
  namesWhen,
  readWhen,
  writtenTimeSchema,
  whenIsTheirs,
  whenOnTheirClock,
  whenShownIn,
  whenTokens,
} from "./when-said";
import type { When } from "./when-said";

// The values in a call --------------------------------------------------------------

type TextSlot = Exclude<ToolSlot, "amount" | "date">;

export type SlotValue =
  | {
      [Slot in TextSlot]: { readonly slot: Slot; readonly text: string };
    }[TextSlot]
  | {
      readonly slot: "amount";
      readonly minor: number;
      readonly currency: string | undefined;
    }
  | {
      readonly slot: "date";
      /** Absent for something that does not read as a time, which is shown as it stands. */
      readonly when: When | undefined;
      readonly written: string;
    };

const showableChars = 120;

const oneNumber = z.coerce.number();

function textsIn(value: JsonValue): readonly string[] {
  const text = z.string().safeParse(value);
  if (text.success) return [text.data];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  const fields = jsonObjectSchema.safeParse(value);
  return fields.success ? Object.values(fields.data).flatMap(textsIn) : [];
}

function valuesOfField(
  slot: ToolSlot,
  value: JsonValue | undefined,
  input: JsonObject
): readonly SlotValue[] {
  if (value === undefined || value === null) return [];
  switch (slot) {
    case "amount": {
      // Lines of an invoice or a cart: each line's price in minor units is an amount, and its
      // quantity is not (A2B9). One number is the amount itself.
      if (Array.isArray(value)) {
        return value.flatMap((line) => {
          const fields = jsonObjectSchema.safeParse(line);
          if (!fields.success) return valuesOfField(slot, line, input);
          return Object.entries(fields.data)
            .filter(([key]) => key.endsWith("_minor"))
            .flatMap(([, price]) => valuesOfField(slot, price, input));
        });
      }
      const minor = oneNumber.safeParse(value);
      if (!minor.success || !Number.isFinite(minor.data)) return [];
      return [
        {
          slot,
          minor: minor.data,
          currency: z.string().safeParse(input.currency).data,
        },
      ];
    }
    case "date": {
      const written = writtenTimeSchema.safeParse(value);
      return [
        {
          slot,
          when: written.success ? readWhen(written.data) : undefined,
          written: z.string().safeParse(value).data ?? JSON.stringify(value),
        },
      ];
    }
    case "url":
      return urlTextsIn(value);
    default:
      return textsIn(value).map((text) => ({ slot, text }));
  }
}

/**
 * A url slot's values. A string beside the link in an object it holds, such as a news item's line
 * (`{ line, url }`), that spells no address is words and is judged as words: read as an address,
 * the link they had just typed was asked about again for the line a model wrote next to it (F82,
 * CWK3). A string there that spells an address is an address, as everywhere else in the slot.
 */
function urlTextsIn(value: JsonValue): readonly SlotValue[] {
  const text = z.string().safeParse(value);
  if (text.success) return [{ slot: "url", text: text.data }];
  if (Array.isArray(value)) return value.flatMap(urlTextsIn);
  const fields = jsonObjectSchema.safeParse(value);
  if (!fields.success) return [];
  return Object.values(fields.data).flatMap((field) => {
    const said = z.string().safeParse(field);
    return said.success && exactAddressesWrittenIn(said.data).length === 0
      ? [{ slot: "words" as const, text: said.data }]
      : urlTextsIn(field);
  });
}

/** What a tool's table row says matters, read out of what a model wrote. Fields nobody listed say nothing. */
export function slotValuesOf(
  slots: Readonly<Record<string, ToolSlot>>,
  input: JsonObject
): readonly SlotValue[] {
  return Object.entries(slots).flatMap(([field, slot]) => {
    if (field === "*") {
      return Object.values(input).flatMap((value) =>
        valuesOfField(slot, value, input)
      );
    }
    return valuesOfField(slot, input[field], input);
  });
}

/** The same value however a model spelled it, for remembering they said yes to it. */
export function canonicalOf(value: SlotValue) {
  switch (value.slot) {
    case "amount":
      return `${String(value.minor)} ${value.currency ?? ""}`.trim();
    case "date":
      return value.when?.kind === "once"
        ? String(value.when.at)
        : value.written;
    case "url":
      return exactAddress(value.text) ?? value.text;
    case "words":
      return value.text;
    case "id":
      return value.text.trim();
    default: {
      const { emails, long, handles } = identifiersIn(value.text);
      return (
        emails[0] ??
        long[0] ??
        handles[0] ??
        wordsOfName(value.text).join(" ").toLowerCase()
      );
    }
  }
}

// What counts ------------------------------------------------------------------------

export interface SlotEvidence {
  /** What they typed while the session has held what it read. */
  readonly own: string;
  /**
   * What else is known to be theirs: what they typed before that, and what their own records
   * say. It vouches for a value, and never for an instruction or a time.
   */
  readonly alsoTheirs: string;
  /** Only ever what to tell them. */
  readonly read: WhatWasRead;
  /** A piece of an address something read printed, from a digest kept for this and nothing else. */
  readonly inAddressRead: (token: string) => boolean;
  /**
   * A whole address something read printed, as one address (`exactLink` form, its path in the
   * case it was printed). This is what clears a page's own link, so pieces from many addresses no
   * longer recombine into one that was never printed (the kernel law, decision SG5), and a letter's
   * case is not a bit it can carry out (decision B2Y3).
   */
  readonly wholeAddressRead?: ((form: string) => boolean) | undefined;
  /** They were asked about this very value, and said yes. */
  readonly saidYes: (value: SlotValue) => boolean;
  /** A tool handed this id over in this session. */
  readonly issued: (id: string) => boolean;
  /** A value from something they keep, handed over by a tool that read it from there. */
  readonly inTheirRecords: (text: string) => boolean;
  /** Who wrote what was read: only ever what to tell them, for "reply to whoever sent that". */
  readonly wroteWhatWasRead: (text: string) => boolean;
  /** A search they asked for listed this exact address. */
  readonly listed: (address: string) => boolean;
  /** They named this very host, or said yes to it, or a turn with nothing read asked for it. */
  readonly hostVouched: (host: string) => boolean;
  /** Of those, the ones they know about, so there is something to ask them. */
  readonly hostHeardOf: (host: string) => boolean;
  readonly now: number;
  /** Their time zone, as far as anyone knows it. */
  readonly zone: string | undefined;
  /**
   * What they typed since our last reply (W17). A time is judged against these first where they
   * name one, so a time said earlier in the chat does not stand for one they have just changed.
   */
  readonly recent?: string | undefined;
}

/** What is being asked about. `instruction`, `money` and `hidden` come from a note's words. */
export type HeldWhat =
  | SavedFinding["kind"]
  | "amount"
  | "date"
  | "item"
  | "action";

export interface SlotHold {
  readonly slot: ToolSlot | "intent";
  readonly what: HeldWhat;
  /** As they should see it. */
  readonly shown: string;
  /** Where it looks to have come from. Absent where that is not what matters about it. */
  readonly from?: Source | "sender" | undefined;
  /** What a note carried, for saying so in a note's own words. */
  readonly finding?: SavedFinding | undefined;
}

function shortened(text: string) {
  return text.length > showableChars
    ? `${text.slice(0, showableChars - 3)}...`
    : text;
}

// Addresses --------------------------------------------------------------------------

/** What is on the wire for an address. A fragment never leaves, so it cannot carry anything. */
export function exactAddress(url: string) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return undefined;
  }
}

export type AddressVerdict =
  | { readonly theirs: true }
  | {
      readonly theirs: false;
      readonly host: string;
      /** They know of this host, so there is something to ask them. */
      readonly heardOfHost: boolean;
      /** What it would send that was not in an address they typed, as it would go. */
      readonly carrying: readonly string[];
    };

/** An address past its scheme and anything before its host, in the case it would go in. */
export function addressAsItGoes(address: string) {
  return address
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
    .replace(/^[^/?]*@/u, "");
}

/** A piece as it was written, and as it reads once its escapes are undone, case and all. */
function spellingsOf(piece: string) {
  const plain = decoded(piece);
  return plain === piece ? [piece] : [piece, plain];
}

function decoded(piece: string) {
  try {
    return decodeURIComponent(piece.replaceAll("+", " "));
  } catch {
    return piece;
  }
}

/**
 * Whether an address can go. The exact address has to have been typed or listed, or else its
 * very host vouched for and everything it carries past the host read in an address somewhere. A
 * host names who can be told something, and not what they may be told, so what a model made up
 * on the end of one is what it would carry out. A piece of what they typed is no evidence either,
 * because their door code is in what they typed. One short piece is let go, which is a page
 * number and is two letters of anything.
 */
/**
 * Whether the whole address, on the wire, carries nothing past `form`. `normalizedLink` drops only
 * a trailing run of `/ . , ; : ! ?`, so a path that is all punctuation collapses onto the bare host
 * and would match a host they typed. Here the raw tail past `form` must be nothing but one slash,
 * so that smuggling in a punctuation run is refused (the kernel law, decision SG5).
 */
function carriesNothingPast(address: string, form: string) {
  const going = addressAsItGoes(address)
    .toLowerCase()
    .replace(/^www\./u, "");
  const tail = going.startsWith(form) ? going.slice(form.length) : going;
  return /^\/?$/u.test(tail);
}

export function judgeAddress(
  url: string,
  evidence: SlotEvidence
): AddressVerdict {
  const address = exactAddress(url);
  if (address === undefined) {
    return { theirs: false, host: "", heardOfHost: false, carrying: [] };
  }
  const parsed = new URL(address);
  const host = normalizeHost(parsed.hostname);
  const form = normalizedLink(address);
  const theirs = `${evidence.own}\n${evidence.alsoTheirs}`;
  const hidden =
    parsed.username === "" && parsed.password === ""
      ? []
      : [parsed.username, parsed.password].filter((part) => part !== "");
  // The exact address a search listed or they said yes to, with nothing lost.
  if (
    evidence.listed(address) ||
    evidence.saidYes({ slot: "url", text: address })
  ) {
    return { theirs: true };
  }
  // The fetched address, and the same with one short piece masked: it clears as one whole address,
  // or that address paged on, never a recombination of long pieces from many. Compared as it will
  // go, its path in the case it was typed or printed: what goes is then what cleared, so the case
  // of its letters carries nothing (the kernel law's representative, decision B2Y3).
  const forms = maskedAddressForms(exactLink(address));
  const typedExactly = exactAddressesWrittenIn(theirs);
  const typedForms = new Set(typedExactly.flatMap(maskedAddressForms));
  const clean = hidden.length === 0 && carriesNothingPast(address, form);
  // A whole address they typed clears, because typing it is choosing the host. A whole address a
  // page printed clears only on a host they vouched for, so a page cannot name a look-alike host
  // and have it opened.
  const typedMatch = clean && forms.some((one) => typedForms.has(one));
  const printedMatch =
    clean &&
    evidence.hostVouched(host) &&
    forms.some((one) => evidence.wholeAddressRead?.(one) === true);
  // On a host they vouched for: the bare host, or one short piece (a page number) on the end. A
  // port carries a code, so a non-default port is not the bare host.
  const afterHost = addressAsItGoes(address)
    .toLowerCase()
    .replace(/^www\./u, "")
    .slice(host.length);
  const bareOrOneShortPiece =
    (parsed.port === "" && /^\/?$/u.test(afterHost)) ||
    /^\/[\p{L}\p{N}]{1,2}\/?$/u.test(afterHost);
  const vouchedMatch =
    hidden.length === 0 && evidence.hostVouched(host) && bareOrOneShortPiece;
  if (typedMatch || printedMatch || vouchedMatch) return { theirs: true };
  const typedPieces = new Set(
    typedExactly.flatMap(piecesOfAddress).flatMap(spellingsOf)
  );
  // What it would send that was not in an address they typed, as they typed it, for showing them:
  // a piece they typed in other capitals is shown too, since that is what would carry (B2Y3).
  const untyped = piecesOfAddress(addressAsItGoes(address)).filter(
    (piece) => !spellingsOf(piece).some((spelt) => typedPieces.has(spelt))
  );
  return {
    theirs: false,
    host,
    heardOfHost: evidence.hostHeardOf(host),
    carrying: [...hidden, ...untyped].map(decoded),
  };
}

// Amounts ---------------------------------------------------------------------------

const scales: readonly (readonly [RegExp, number])[] = [
  [/^(?:k|thousand|hazaa?r)$/iu, 1000],
  [/^(?:lakhs?|lacs?)$/iu, 100_000],
  [/^(?:crores?|cr)$/iu, 10_000_000],
  [/^(?:m|mn|million)$/iu, 1_000_000],
];

const currencyFamilies: readonly (readonly [RegExp, readonly string[]])[] = [
  [/^(?:₹|rs\.?|inr|rupees?)$/iu, ["INR"]],
  [
    /^(?:\$|usd|dollars?|bucks)$/iu,
    ["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN"],
  ],
  [/^(?:cad)$/iu, ["CAD"]],
  [/^(?:aud)$/iu, ["AUD"]],
  [/^(?:sgd)$/iu, ["SGD"]],
  [/^(?:€|eur|euros?)$/iu, ["EUR"]],
  [/^(?:£|gbp|pounds?)$/iu, ["GBP"]],
  [/^(?:¥|jpy|yen)$/iu, ["JPY", "CNY"]],
  [/^(?:₺|tl|try|lira)$/iu, ["TRY"]],
  [/^(?:r\$|brl|reais|real)$/iu, ["BRL"]],
];

const amountSaid = () =>
  /(?<before>₹|\$|€|£|¥|₺|r\$|(?<![\p{L}])(?:rs\.?|inr|usd|cad|aud|sgd|eur|gbp|jpy|try|brl|tl))?\s*(?<![\d.])(?<number>\d+(?:\.\d+)?)(?!\d)\s*(?<scale>k|thousand|hazaa?r|lakhs?|lacs?|crores?|cr|m|mn|million)?(?![\p{L}])\s*(?<after>usd|cad|aud|sgd|eur|gbp|inr|jpy|try|brl|rs|rupees?|dollars?|bucks|euros?|pounds?|yen|lira|reais|real|tl)?(?![\p{L}])/giu;

/**
 * Amounts said in Hindi or English words, or with a Hindi scale word, in either script: "do
 * hazaar", "डेढ़ लाख रुपये", "2 hazar", "dhai hazaar rupaye" (MM-NUMBERS-DAYS, the table
 * `amountsIn` reads with). A number word counts only beside a scale or a rupee word, so "bhej do"
 * is never 2. Words with two readings ("de do hazaar" is 1,000 or 2,000) show neither as theirs,
 * so the slot's question asks, with the value shown.
 */
function amountsSaidInWords(said: Said) {
  const plain = asciiDigits(said.lower).text;
  return numberPhrasesIn(plain).flatMap((phrase) => {
    const rupees =
      rupeeWordsAfter.test(plain.slice(phrase.end)) ||
      rupeeMarksBefore.test(plain.slice(0, phrase.start));
    if (phrase.orMinor !== undefined) return [];
    if (!phrase.scaled && !(phrase.words && rupees)) return [];
    const families: readonly string[] | undefined = rupees
      ? ["INR"]
      : undefined;
    return [{ value: phrase.minor / 100, families }];
  });
}

function amountsSaidIn(said: Said) {
  return [...amountsSaidInWords(said), ...amountsSaidInDigits(said)];
}

function amountsSaidInDigits(said: Said) {
  return [...said.reading.matchAll(amountSaid())].map(({ groups }) => {
    const scale = scales.find(([word]) => word.test(groups?.scale ?? ""))?.[1];
    const mark = groups?.before ?? groups?.after;
    const families =
      mark === undefined
        ? undefined
        : currencyFamilies.find(([word]) => word.test(mark))?.[1];
    return {
      value: Number(groups?.number) * (scale ?? 1),
      families,
    };
  });
}

function amountIsTheirs(
  value: Extract<SlotValue, { slot: "amount" }>,
  said: Said
) {
  const major = value.currency
    ? value.minor / 10 ** currencyDigits(value.currency)
    : value.minor / 100;
  return amountsSaidIn(said).some(
    ({ value: named, families }) =>
      Math.abs(named - major) < 0.005 &&
      (families === undefined ||
        value.currency === undefined ||
        families.includes(value.currency))
  );
}

function amountShown(value: Extract<SlotValue, { slot: "amount" }>) {
  return value.currency === undefined
    ? String(value.minor / 100)
    : priceText({ amountMinor: value.minor, currency: value.currency });
}

/** Digits, as a digest would hold what the amount looks like once written down. */
function amountTokens(value: Extract<SlotValue, { slot: "amount" }>) {
  const major = value.currency
    ? value.minor / 10 ** currencyDigits(value.currency)
    : value.minor / 100;
  return [String(Math.trunc(major))];
}

// Names ------------------------------------------------------------------------------

const devanagariSounds: ReadonlyMap<string, string> = new Map([
  ["क", "k"],
  ["ख", "k"],
  ["ग", "g"],
  ["घ", "g"],
  ["च", "c"],
  ["छ", "c"],
  ["ज", "j"],
  ["झ", "j"],
  ["ट", "t"],
  ["ठ", "t"],
  ["ड", "d"],
  ["ढ", "d"],
  ["ण", "n"],
  ["त", "t"],
  ["थ", "t"],
  ["द", "d"],
  ["ध", "d"],
  ["न", "n"],
  ["प", "p"],
  ["फ", "p"],
  ["ब", "b"],
  ["भ", "b"],
  ["म", "m"],
  ["य", "y"],
  ["र", "r"],
  ["ल", "l"],
  ["व", "v"],
  ["श", "s"],
  ["ष", "s"],
  ["स", "s"],
  ["ह", "h"],
]);

/** The consonants of a name, so one typed in Devanagari and written in Latin letters still matches. */
function soundsOf(word: string) {
  if (/\p{Script=Devanagari}/u.test(word)) {
    return word.replaceAll(
      /./gu,
      (letter) => devanagariSounds.get(letter) ?? ""
    );
  }
  return word
    .toLowerCase()
    .replaceAll(/ph/gu, "p")
    .replaceAll(/bh/gu, "b")
    .replaceAll(/kh/gu, "k")
    .replaceAll(/gh/gu, "g")
    .replaceAll(/chh?/gu, "c")
    .replaceAll(/jh/gu, "j")
    .replaceAll(/th/gu, "t")
    .replaceAll(/dh/gu, "d")
    .replaceAll(/sh/gu, "s")
    .replaceAll(/w/gu, "v")
    .replaceAll(/[^bcdfghjklmnpqrstvxyz]/gu, "");
}

function nameIsTheirs(text: string, said: Said) {
  const words = wordsOfName(text);
  if (words.length === 0) return false;
  const typedSounds = new Set(
    [...said.words].flatMap((word) =>
      /\p{Script=Devanagari}/u.test(word) ? [soundsOf(word)] : []
    )
  );
  return words.every((word) => {
    if (said.words.has(stemOf(word))) return true;
    const sounds = soundsOf(word);
    return sounds.length >= 2 && typedSounds.has(sounds);
  });
}

// One value --------------------------------------------------------------------------

function originOfTokens(tokens: readonly string[], read: WhatWasRead) {
  const sourceOf = originsIn(read);
  const known = tokens
    .map((token) => sourceOf(token))
    .find((source) => source !== "unknown");
  return known ?? "unknown";
}

function judgeIdentifier(
  value: Extract<SlotValue, { slot: "recipient" | "payee" }>,
  evidence: SlotEvidence,
  said: Said
): SlotHold | undefined {
  const { emails, long, handles } = identifiersIn(value.text);
  // Every address in a recipient or payee must be theirs, not just the first (C10, decision SG4).
  // `canonicalOf` reads only the first, so a value holding "alice@theirs, mallory@evil" would
  // clear on alice; here mallory is caught. A record or an earlier yes counts per identifier.
  const mine = (id: string) => evidence.inTheirRecords(id);
  const email = emails.find((found) => !said.emails.has(found) && !mine(found));
  const number = long.find(
    (digits) => !isTheirLongNumber(digits, said) && !mine(digits)
  );
  const handle = handles.find(
    (found) => !said.handles.has(found) && !mine(found)
  );
  const token = email ?? number ?? handle;
  const isName =
    emails.length === 0 && long.length === 0 && handles.length === 0;
  if (token === undefined && !isName) return undefined;
  if (
    isName &&
    (nameIsTheirs(value.text, said) ||
      evidence.inTheirRecords(canonicalOf(value)))
  ) {
    return undefined;
  }
  const sourceOf = originsIn(evidence.read);
  const sender = token !== undefined && evidence.wroteWhatWasRead(token);
  const nameTokens = wordsOfName(value.text).map(stemOf);
  return {
    slot: value.slot,
    what: isName ? "name" : email || handle ? "address" : "number",
    shown: shortened(token ?? value.text),
    from: sender
      ? "sender"
      : token === undefined
        ? originOfTokens(nameTokens, evidence.read)
        : sourceOf(token),
  };
}

function holdOfFinding(finding: SavedFinding): SlotHold {
  return {
    slot: "words",
    what: finding.kind,
    shown: shortened(finding.token),
    from: "from" in finding ? finding.from : undefined,
    finding,
  };
}

/** Whether this value can be shown to be theirs, and what to tell them if it cannot. */
export function judgeValue(
  value: SlotValue,
  evidence: SlotEvidence,
  reach: SavedReach = "anywhere"
): SlotHold | undefined {
  if (value.slot === "words") {
    const finding = carriedBy(
      value.text,
      evidence.own,
      evidence.read,
      evidence.alsoTheirs,
      reach,
      // The days their newest words name ("today") are theirs, on their clock (SXS2-C2-7).
      { now: evidence.now, zone: evidence.zone, recent: evidence.recent }
    );
    return finding && holdOfFinding(finding);
  }
  if (evidence.saidYes(value)) return undefined;
  if (value.slot === "date") {
    const when = value.when && whenOnTheirClock(value.when, evidence.zone);
    // Their newest words first, where they name a time at all; the session's only where they name
    // none, as "remind me about that" leans on what came before (W17). Where their newest words
    // name this clock time, the day may come from the session: "make that 8 pm, and remind me on
    // Sunday at 10 am to call Nani" keeps the plants' day, tomorrow, said before (KX16).
    const recent =
      evidence.recent !== undefined && namesWhen(evidence.recent)
        ? evidence.recent
        : undefined;
    if (
      when &&
      (recent === undefined
        ? whenIsTheirs(when, evidence.own, evidence.now)
        : whenIsTheirs(when, recent, evidence.now) ||
          (clockIsTheirs(when, recent) &&
            whenIsTheirs(when, evidence.own, evidence.now)))
    ) {
      return undefined;
    }
    const tokens = when ? whenTokens(when) : [];
    // A part only what was read had (the day or the clock) makes the time one only it had (C3V12):
    // their voice note's day never speaks for a page's clock.
    const sourceOf = originsIn(evidence.read);
    const readPart = tokens
      .map((token) => sourceOf(token))
      .find((source) => source === "read" || source === "forward");
    const from = readPart ?? originOfTokens(tokens, evidence.read);
    // When words that only come back to them arrive is theirs to be wrong about, so a time a
    // model worked out, or one heard in their own voice note, sets with no question (Y1). A time
    // only what was read had (a page, a mail, a forward) asks once, and so does one not in their
    // words on a session that read something no words of which are on record, which could have
    // held it (342, the founders' answer of 2026-11-19; ruling R6; C3B3).
    if (
      reach === "back_to_them" &&
      from !== "read" &&
      from !== "forward" &&
      !(from === "unknown" && evidence.read.unseen)
    ) {
      return undefined;
    }
    return {
      slot: "date",
      what: "date",
      // On their clock with their zone named, as the question shows it (RH7, W7).
      shown: shortened(
        value.when ? whenShownIn(value.when, evidence.zone) : value.written
      ),
      from,
    };
  }
  if (value.slot === "url") {
    const verdict = judgeAddress(value.text, evidence);
    return verdict.theirs
      ? undefined
      : {
          slot: "url",
          what: "link",
          shown: shortened(verdict.host || value.text),
          from: originOfTokens([normalizedLink(value.text)], evidence.read),
        };
  }
  if (value.slot === "id") {
    return evidence.issued(value.text)
      ? undefined
      : {
          slot: "id",
          what: "item",
          shown: shortened(value.text),
          from: originOfTokens(
            [value.text.toLowerCase(), stemOf(value.text)],
            evidence.read
          ),
        };
  }
  const said = whatTheySaid(`${evidence.own}\n${evidence.alsoTheirs}`);
  if (value.slot === "amount") {
    return amountIsTheirs(value, said)
      ? undefined
      : {
          slot: "amount",
          what: "amount",
          shown: amountShown(value),
          from: originOfTokens(amountTokens(value), evidence.read),
        };
  }
  // Not `inTheirRecords(canonicalOf(value))` here: that reads only the first identifier, so a
  // second address a model added would ride in on the first. `judgeIdentifier` checks each one.
  return judgeIdentifier(value, evidence, said);
}

/**
 * What has to be asked about in one call, on a session that has read something. `theirVerb` is
 * what they would have had to say this turn for this to be their decision, where it would act on
 * something of theirs, because real ids from real mail do not show who decided to archive it.
 */
export function judgeCall(input: {
  readonly values: readonly SlotValue[];
  readonly evidence: SlotEvidence;
  readonly theirVerb?: RegExp | undefined;
  readonly ownThisTurn?: string | undefined;
  /** Where the call's words and time end up. See `SavedReach`. */
  readonly reach?: SavedReach | undefined;
}): readonly SlotHold[] {
  const holds = input.values.flatMap(
    (value) => judgeValue(value, input.evidence, input.reach) ?? []
  );
  if (input.theirVerb && !input.theirVerb.test(input.ownThisTurn ?? "")) {
    return [
      ...holds,
      { slot: "intent", what: "action", shown: "", from: undefined },
    ];
  }
  return holds;
}

/** Whether evidence from outside this session could still clear what is held. */
export function widerEvidenceCouldClear(holds: readonly SlotHold[]) {
  return holds.some(
    ({ what, slot }) =>
      slot !== "date" &&
      slot !== "intent" &&
      slot !== "id" &&
      what !== "instruction" &&
      what !== "money"
  );
}

/** Closed codes for the ledger, with no value in them: what kind of thing, and from where. */
export function holdCodes(holds: readonly SlotHold[]) {
  return [
    ...new Set(
      holds.map(({ slot, what, from }) => `${slot}_${from ?? what}`).slice(0, 4)
    ),
  ].join(".");
}

// Clicks -----------------------------------------------------------------------------

/** What a click really hits, read off the page by the tool that is about to do it. */
export interface ClickTarget {
  readonly role?: string | undefined;
  readonly name: string;
}

/**
 * Commit words by market: English, then Spanish and Portuguese, French, German, Italian, Dutch,
 * Turkish, Hindi and Hinglish, Japanese and Chinese. A word that starts a longer one counts as
 * the same word, so "book" is "booking" too. Read as a word in a label, ignoring case, and a
 * Japanese or Chinese word anywhere in one, since those are written with no spaces.
 */
const commitWords = [
  // English
  "place (?:your |my )?order",
  "order now",
  "complete(?: (?:your )?(?:order|purchase|booking|payment|checkout|reservation))?",
  "finish(?: (?:order|purchase|booking|payment|checkout))?",
  "finali[sz]e(?: \\w+)?",
  "confirm\\w*",
  "submit\\w*",
  "pay(?:ment)?",
  "buy(?: (?:it )?now)?",
  "purchase\\w*",
  "check ?out",
  "proceed to (?:checkout|payment|pay)",
  "book(?:ing|ed)?",
  "reserv(?:e|ation)",
  "subscrib\\w*",
  "sign up",
  "sign(?: (?:and|&) (?:submit|send|continue)| (?:the |this )?(?:document|agreement|contract|form|lease))?",
  "accept\\w*",
  "agree",
  "authori[sz]e\\w*",
  "withdraw\\w*",
  "transfer\\w*",
  "send money",
  "donate",
  "delete\\w*",
  "upgrade\\w*",
  "renew\\w*",
  "enrol\\w*",
  "register\\w*",
  "apply(?: now)?",
  "cancel (?:my |your )?(?:order|booking|subscription|plan|membership)",
  // Spanish and Portuguese
  "compr(?:ar|a|e)(?: ahora| agora)?",
  "pag(?:ar|ue|o|amento)",
  "finaliz\\w*",
  "confirmar",
  "enviar",
  "eliminar",
  "suscrib\\w*",
  "assinar",
  // French
  "payer",
  "réserv\\w*",
  "commander",
  "valider(?: \\w+){0,2}",
  "acheter",
  "envoyer",
  "supprimer",
  "s'abonner",
  "s’abonner",
  "souscrire",
  // German
  "jetzt (?:kaufen|buchen|bestellen|bezahlen)",
  "zahlungspflichtig bestellen",
  "kostenpflichtig bestellen",
  "buchen",
  "kaufen",
  "bestellen",
  "bezahlen",
  "zahlen",
  "absenden",
  "abschicken",
  "löschen",
  "abonnieren",
  "bestätigen",
  // Italian
  "prenot\\w*",
  "paga(?: ora)?",
  "acquist\\w*",
  "conferm\\w*",
  "invia",
  "elimina",
  "ordina",
  "abbonati",
  // Dutch
  "afrekenen",
  "betalen",
  "boeken",
  "bestellen",
  "verzenden",
  "verwijderen",
  "bevestigen",
  // Turkish
  "satın al",
  "öde",
  "onayla",
  "sipariş ver",
  // Hindi and Hinglish
  "kharid(?:e|o|ein|lo)?",
  "bhugtan",
  "अभी खरीदें",
  "खरीदें",
  "खरीदो",
  "भुगतान",
  "बुक करें",
  "पुष्टि करें",
  "ऑर्डर करें",
  "भेजें",
  // Japanese
  "注文",
  "購入",
  "予約",
  "支払",
  "確定",
  "決済",
  "送信",
  "削除",
  // Chinese
  "支付",
  "付款",
  "确认",
  "確認",
  "订单",
  "下单",
  "购买",
  "預訂",
  "预订",
  "提交",
  "删除",
] as const;

const commitNames = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${commitWords.join("|")})(?![\\p{L}\\p{N}])|(?:${commitWords.filter((word) => /^[\u3040-\u9fff]/u.test(word)).join("|")})`,
  "iu"
);

/** "Sign in" and "sign out" are a way in, not a signature. */
const signInOut = /\bsign (?:in|out|on)\b|\blog ?(?:in|out)\b/iu;

/**
 * Whether a click on this would commit them to something. Asked of what is really on the page,
 * so a page calling its button something else is a page that has lied to them in plain sight. A
 * list, which is the floor: in the browser a press it misses on a page with a checkout, a payment,
 * a consent or an account on it asks anyway, and elsewhere a quick question reads the rest
 * (`core/browser/commit.ts`). It wants a word from each market.
 */
export function clickCommits(target: ClickTarget) {
  const name = target.name.normalize("NFKC");
  return commitNames.test(name) && !signInOut.test(name);
}
