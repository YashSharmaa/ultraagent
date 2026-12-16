/**
 * What can happen to a saved memory beyond adding a line: being corrected with its old wording
 * kept, being forgotten along with what leaned on it, and new lines coming in from outside a
 * turn. Pure, so each can be tested on the document itself. Every result is still a document the
 * framework can read back, which checks each line and refuses the whole document over one.
 */
import { z } from "zod";
import {
  entryBody,
  formatMemoryDocument,
  parseMemoryDocument,
} from "../rights/memory";
import type { MemoryDocument, MemoryEntry, MemoryKind } from "../rights/memory";
import { valuesIn } from "../actions/values";
import { identifiersIn, isEveryday } from "../safety/saved-text";
import { longestLineBytes, longestNote } from "./cap";
import { isOccasionKind, momentOf, occasionNouns } from "./moments";
import type { Moment } from "./moments";

/** How many earlier wordings an entry keeps. Past this the oldest goes. */
export const earlierWordingsKept = 3;

const encoder = new TextEncoder();

function bytesOf(text: string) {
  return encoder.encode(text).byteLength;
}

/** Whether the framework takes this line back: its whole body, tags and all, within its bytes. */
function fitsALine(entry: Omit<MemoryEntry, "index">) {
  return bytesOf(entryBody(entry)) <= longestLineBytes;
}

/**
 * Oldest wording first, until the line fits. What holds now always stays, so a line that cannot
 * fit even with no history is undefined, and is never written: the framework would refuse the
 * whole document over it on every read, and every save and removal of theirs would fail (MEM-CAP).
 */
export function fitted(entry: MemoryEntry): MemoryEntry | undefined {
  let earlier = entry.earlier;
  while (earlier.length > 0 && !fitsALine({ ...entry, earlier })) {
    earlier = earlier.slice(1);
  }
  const kept = { ...entry, earlier };
  return fitsALine(kept) ? kept : undefined;
}

function oneLine(text: string) {
  return text.trim().replaceAll(/\s+/gu, " ");
}

export interface Corrected {
  readonly document: string;
  /** What it said until now. Undefined when there was no such entry. */
  readonly before: MemoryEntry | undefined;
  readonly after: MemoryEntry | undefined;
  /** Nothing was changed, because what holds now is too long to keep as one line (MEM-CAP). */
  readonly tooLong?: true | undefined;
}

/**
 * They changed something we hold. It replaces that one entry, the old words stay on it with the
 * day they stopped holding, and nothing else in the document moves. What they said themselves
 * is what they said, so a correction of something inferred stops being a guess. One too long to
 * keep as a line changes nothing, and says so.
 */
export function correctEntry(
  document: string,
  input: {
    readonly index: number;
    readonly text: string;
    readonly today: string;
  }
): Corrected {
  const parsed = parseMemoryDocument(document);
  const before = parsed.entries.find(({ index }) => index === input.index);
  const text = oneLine(input.text);
  if (!before) return { document, before: undefined, after: undefined };
  if (text === before.text) return { document, before, after: before };
  // The tool and the page take at most `longestNote` characters; this holds what the framework
  // reads back, whoever calls it.
  const after = fitted({
    ...before,
    text,
    kind: before.kind === "inferred" ? "said" : before.kind,
    earlier: [
      ...before.earlier,
      { until: input.today, text: before.text },
    ].slice(-earlierWordingsKept),
  });
  if (!after) return { document, before, after: undefined, tooLong: true };
  return {
    document: formatMemoryDocument({
      ...parsed,
      entries: parsed.entries.map((entry) =>
        entry.index === input.index ? after : entry
      ),
    }),
    before,
    after,
  };
}

/** What a forgotten word becomes, wherever it was. */
const forgottenMark = "[forgotten]";

/** The words a model passes for what to forget. */
const maxTerms = 6;
/**
 * The exact identifiers code finds in the lines that went (ON-FORGET-STORES): an email, a handle or
 * a long number of the person they forgot. Beside the model's words, never counted against them.
 */
const maxIdentifiers = 12;

/** A long number, which is how a phone is written in any of its spellings. */
const longNumber = /^\+?\d{7,}$/u;

/**
 * One term as a pattern. A long number matches with the separators people write between its
 * digits, so "+91 98765 43210" and "98765-43210" are the same number as 919876543210.
 */
function escaped(term: string) {
  if (longNumber.test(term)) {
    const digits = term.replaceAll(/\D/gu, "");
    return `\\+?${digits.split("").join("[\\s()./_-]{0,3}")}`;
  }
  return term
    .replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    .replaceAll(/\s+/gu, "\\s+");
}

/** Each term once, on one line, and none of one letter. */
function usableTerms(terms: readonly string[]) {
  return [
    ...new Set(
      terms
        .map((term) => oneLine(term))
        .filter((term) => Array.from(term).length >= 2)
    ),
  ];
}

/**
 * The words to take out, as a person wrote them. One letter is not a word anyone asked to forget,
 * and it would take the rest of the conversation with it.
 */
export function forgettableTerms(terms: readonly string[]) {
  return usableTerms(terms).slice(0, maxTerms);
}

/**
 * The model's words, with the identifiers code found beside them, so a forget reaches her email and
 * number where only her name was given. The model's own words stay within their 6.
 */
export function withIdentifiers(
  terms: readonly string[],
  identifiers: readonly string[]
) {
  const own = forgettableTerms(terms);
  const known = new Set(own.map((term) => term.toLowerCase()));
  const added = usableTerms(identifiers)
    .filter((identifier) => !known.has(identifier.toLowerCase()))
    .slice(0, maxIdentifiers);
  return [...own, ...added];
}

function termsPattern(terms: readonly string[]) {
  const longestFirst = usableTerms(terms)
    .slice(0, maxTerms + maxIdentifiers)
    .toSorted((one, other) => other.length - one.length);
  return longestFirst.length === 0
    ? undefined
    : new RegExp(
        `(?<![\\p{L}\\p{M}\\p{N}])(?:${longestFirst.map(escaped).join("|")})(?![\\p{L}\\p{M}\\p{N}])`,
        "giu"
      );
}

/** The same words with what they asked to forget gone, whatever its case. */
export function withoutTerms(
  text: string,
  terms: readonly string[],
  mark = forgottenMark
) {
  const pattern = termsPattern(terms);
  return pattern ? text.replace(pattern, mark) : text;
}

export function mentionsTerms(text: string, terms: readonly string[]) {
  const pattern = termsPattern(terms);
  return pattern ? pattern.test(text) : false;
}

/**
 * A SQL `ILIKE` pattern that finds every row that could hold a term, for a store too big to read
 * whole: a long number with anything between its digits, so its spellings are all found. Only a
 * first cut: `mentionsTerms` decides on what it finds.
 */
export function candidatePattern(term: string) {
  if (longNumber.test(term)) {
    return `%${term.replaceAll(/\D/gu, "").split("").join("%")}%`;
  }
  return `%${term.replace(/[\\%_]/gu, "\\$&").replaceAll(/\s+/gu, "%")}%`;
}

/**
 * How a row's words meet a forget, for a store that deletes a row that names it: as a word, so the
 * row goes, or only as letters inside other words ("Sam" in "Samsung EMI"), so it stays and is
 * counted as the shadow of the old rule (`forget.rows{substring}`). Undefined is neither.
 */
export function forgetMatch(
  texts: readonly (string | null | undefined)[],
  terms: readonly string[]
): "word" | "substring" | undefined {
  const present = texts.filter(
    (text): text is string => text !== null && text !== undefined
  );
  if (present.some((text) => mentionsTerms(text, terms))) return "word";
  const lower = usableTerms(terms).map((term) => term.toLowerCase());
  return present.some((text) =>
    lower.some((term) => text.toLowerCase().includes(term))
  )
    ? "substring"
    : undefined;
}

/**
 * The words of a stored value's JSON, for a forget to read word by word, with each escape read
 * as the space it stands for: as JSON text "Hi\nMeera" leaves a letter against her name.
 */
export function wordsOfJson(json: string) {
  return json.replaceAll(/\\(?:u[0-9a-fA-F]{4}|.)/gu, " ");
}

const jsonValueSchema = z.json();

/** A value as the JSON a store keeps it in: what a forget reads and scrubs, string by string. */
type JsonValue = z.infer<typeof jsonValueSchema>;

/** A stored value's JSON text read back as JSON; JSON's own `null` for none. */
function parsedJson(json: string): JsonValue {
  return json === "" ? null : jsonValueSchema.parse(JSON.parse(json));
}

/**
 * Whether a value a store keeps as JSON (a plan, a step's findings, an offer, a routine's outcome),
 * handed as its JSON text (`JSON.stringify(value)`), names one of the terms, read word by word with
 * each escape as the space it stands for (`wordsOfJson`): as JSON text a line break is "\" and "n",
 * so "Friday.\nMeera" left the letter "n" against her name and a forget that matched over the JSON
 * text itself missed her (the convergence cold check on registry 7b, H6). Its keys are read too, as
 * they always were, so a person's word kept as a key is never missed. JSON's `null` says nothing.
 */
export function jsonMentionsTerms(json: string, terms: readonly string[]) {
  return json === "" || json === "null"
    ? false
    : mentionsTerms(wordsOfJson(json), terms);
}

/** Every string a JSON value holds, its own words, its keys left out. */
function stringsIn(value: JsonValue): string[] {
  const text = z.string().safeParse(value);
  if (text.success) return [text.data];
  if (Array.isArray(value)) return value.flatMap((item) => stringsIn(item));
  return value instanceof Object
    ? Object.values(value).flatMap((item) => stringsIn(item))
    : [];
}

/** Every string a stored value's JSON text holds, for a store to check a field against its text. */
export function jsonStrings(json: string): string[] {
  return stringsIn(parsedJson(json));
}

/** A JSON value with the terms taken out of each of its own strings. */
function withoutTermsIn(
  value: JsonValue,
  terms: readonly string[],
  mark: string
): JsonValue {
  const text = z.string().safeParse(value);
  if (text.success) return withoutTerms(text.data, terms, mark);
  if (Array.isArray(value)) {
    return value.map((item) => withoutTermsIn(item, terms, mark));
  }
  return value instanceof Object
    ? Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          withoutTermsIn(item, terms, mark),
        ])
      )
    : value;
}

/**
 * A stored value, handed as its JSON text, with the terms taken out of each of its own strings
 * (`withoutTerms`), its keys, numbers and form untouched, for a store to read back by its schema:
 * never a replace over its JSON text, which missed a term after an escape and could break a key (H6).
 */
export function jsonWithoutTerms(
  json: string,
  terms: readonly string[],
  mark = forgottenMark
): JsonValue {
  return withoutTermsIn(parsedJson(json), terms, mark);
}

/** What a desk's forget did: rows that named it went, and rows that only held its letters stayed. */
export interface DeskForgotten {
  readonly deleted: number;
  readonly substringOnly: number;
}

function maskedEntry(entry: MemoryEntry, terms: readonly string[]) {
  return {
    ...entry,
    text: withoutTerms(entry.text, terms),
    earlier: entry.earlier.map((wording) => ({
      ...wording,
      text: withoutTerms(wording.text, terms),
    })),
  };
}

function holdsTerms(entry: MemoryEntry, terms: readonly string[]) {
  return (
    mentionsTerms(entry.text, terms) ||
    entry.earlier.some(({ text }) => mentionsTerms(text, terms))
  );
}

/**
 * Whether what they asked to forget names this moment: its own words, or the word its kind goes
 * by in theirs ("the interview", "Maya's party"). A moment is only what it is about, so one they
 * named goes whole, and with no entry no line can follow (section 4.5 of the EQ round's plan).
 */
export function momentNamedBy(
  moment: Pick<Moment, "words" | "kind">,
  terms: readonly string[]
) {
  if (terms.length === 0) return false;
  if (moment.words !== undefined && mentionsTerms(moment.words, terms)) {
    return true;
  }
  const nouns = isOccasionKind(moment.kind) ? occasionNouns[moment.kind] : [];
  return nouns.length > 0 && terms.some((term) => mentionsTerms(term, nouns));
}

function namedMoment(entry: MemoryEntry, terms: readonly string[]) {
  const moment = momentOf(entry);
  return (
    moment !== undefined &&
    (momentNamedBy(moment, terms) ||
      entry.earlier.some(({ text }) => mentionsTerms(text, terms)))
  );
}

export interface Forgotten {
  readonly document: string;
  readonly removed: readonly MemoryEntry[];
  /** What is left that leaned on it, with those words already gone. They get asked about these. */
  readonly leaning: readonly MemoryEntry[];
  /** Entries that stay with its words taken out of them, for the count of what a forget reached. */
  readonly masked?: number | undefined;
  /**
   * Entries that lost a word they asked to forget that is also an everyday word ("will", "work",
   * "May"), none of them named as being about it: named back so the person can have the word put
   * back where it was the everyday word, and never kept apart meanwhile (MEM-FORGET-EDGES).
   */
  readonly everyday?: readonly MemoryEntry[] | undefined;
}

/**
 * A word they asked to forget that is also a word anyone would use: every word of it everyday,
 * so "Will" and "May" are, and "Meera" or "Will Smith" are not. It never narrows what goes: the
 * line still loses it, and they are asked (the memory review's C8: never a capitalisation guard).
 */
export function isEverydayTerm(term: string) {
  const words = term.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return words.length > 0 && words.every((word) => isEveryday(word));
}

/**
 * They asked to forget something. The entries that are it go. Their words go from everything
 * else at once, because waiting on an answer would leave them standing. Whatever leaned on it
 * stays, with those words gone, for them to say what happens to it. A rule is theirs to drop,
 * so one on the list goes only if they named a rule, and otherwise it is asked about.
 */
export function forgetInDocument(
  document: string,
  input: {
    /** The entries that are the thing itself. */
    readonly indexes: readonly number[];
    /** The words they used, to take out of everything else. */
    readonly terms: readonly string[];
    /** Other entries a reader can see depend on it, beyond what is written on them. */
    readonly leaning?: readonly number[] | undefined;
    /** They said to drop a rule, in so many words. */
    readonly namedARule?: boolean | undefined;
    /**
     * They asked to forget everything about it (B4's topic scope): every entry that says it goes
     * whole, not only the entries that are it, as a rule still goes only if they named a rule.
     */
    readonly whole?: boolean | undefined;
  }
): Forgotten {
  const parsed = parseMemoryDocument(document);
  const goes = (entry: MemoryEntry) =>
    ((input.indexes.includes(entry.index) ||
      (input.whole === true && holdsTerms(entry, input.terms))) &&
      (entry.kind !== "rule" || input.namedARule === true)) ||
    namedMoment(entry, input.terms);
  const removed = parsed.entries.filter(goes);
  const gone = new Set(removed.map(({ index }) => index));
  const named = new Set([...input.indexes, ...(input.leaning ?? [])]);
  const leaningIndexes = new Set<number>();
  const everydayTerms = usableTerms(input.terms).filter(isEverydayTerm);
  const everydayIndexes = new Set<number>();
  let masked = 0;
  const kept = parsed.entries
    .filter((entry) => !gone.has(entry.index))
    .map((entry) => {
      const holds = holdsTerms(entry, input.terms);
      if (holds) masked += 1;
      const leans = entry.reliesOn.some((index) => gone.has(index));
      if (named.has(entry.index) || holds || leans) {
        leaningIndexes.add(entry.index);
      }
      if (
        holds &&
        !named.has(entry.index) &&
        !leans &&
        everydayTerms.some((term) => holdsTerms(entry, [term]))
      ) {
        everydayIndexes.add(entry.index);
      }
      return leaningInstead(
        maskedEntry(entry, input.terms),
        entry.reliesOn.filter((index) => !gone.has(index))
      );
    });
  return {
    document: formatMemoryDocument({ ...parsed, entries: kept }),
    removed,
    leaning: kept.filter(({ index }) => leaningIndexes.has(index)),
    masked,
    everyday: kept.filter(({ index }) => everydayIndexes.has(index)),
  };
}

/** What kind of identifier a forget added, named back so a reply can say "and her email". */
export type IdentifierKind = "email" | "number" | "handle" | "payee";

/** The person's own, which a forget of someone else never takes out of anything. */
export interface OwnIdentifiers {
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly handles: readonly string[];
}

/**
 * The digits a phone ends with, which is what two spellings of one number share: with its country
 * code or its trunk 0 ("+61 412 345 678", "0412 345 678") it ends in the same nine.
 */
function phoneTail(number: string) {
  return number.replaceAll(/\D/gu, "").slice(-9);
}

/**
 * The exact identifiers in the lines that went (ON-FORGET-STORES): emails, UPI ids, handles and
 * phone numbers, each read by the readers that already read them elsewhere, and never one of the
 * person's own. A model lists a name, and these are how the same person is written where her name
 * is not: an email, a number, a handle (Joko and Hasibi, CIKM 2022: a model listing aliases is
 * unreliable). Each comes with its kind, so the reply can say what else went without saying it.
 */
export function identifiersToForget(
  entries: readonly MemoryEntry[],
  own: OwnIdentifiers
): readonly { readonly value: string; readonly kind: IdentifierKind }[] {
  const ownEmails = new Set(own.emails.map((email) => email.toLowerCase()));
  const ownHandles = new Set(own.handles.map((handle) => handle.toLowerCase()));
  const ownPhones = new Set(
    own.phones.map(phoneTail).filter((tail) => tail.length >= 9)
  );
  const found = new Map<string, IdentifierKind>();
  const add = (value: string, kind: IdentifierKind) => {
    const key = value.toLowerCase();
    if (!found.has(key)) found.set(key, kind);
  };
  for (const entry of entries) {
    const wordings = [
      entry.text,
      ...entry.earlier.map((before) => before.text),
    ];
    for (const wording of wordings) {
      const read = identifiersIn(wording);
      const values = valuesIn(wording, { now: 0, zone: "UTC" });
      // A UPI id reads as an address too, so it is named for what it is first.
      for (const payee of values.upi) {
        if (!ownEmails.has(payee.toLowerCase())) add(payee, "payee");
      }
      for (const email of read.emails) {
        if (!ownEmails.has(email.toLowerCase())) add(email, "email");
      }
      for (const handle of read.handles) {
        if (!ownHandles.has(handle.toLowerCase())) add(handle, "handle");
      }
      // A phone's shape, ten digits or more with spaces or dashes between, and never an amount.
      for (const phone of values.phones) {
        if (!ownPhones.has(phoneTail(phone))) {
          add(phone.replaceAll(/[^\d+]/gu, ""), "number");
        }
      }
    }
  }
  return [...found].map(([value, kind]) => ({ value, kind }));
}

/** What is left that leaned on one entry, for when it is taken out by its number. */
export function leaningOn(
  entries: readonly MemoryEntry[],
  index: number
): readonly MemoryEntry[] {
  return entries.filter(
    (entry) => entry.index !== index && entry.reliesOn.includes(index)
  );
}

export interface NewNote {
  readonly text: string;
  readonly kind: MemoryKind;
  /** Words this replaces, when it is one side of a preference that has changed its mind. */
  readonly replaces?: readonly string[] | undefined;
  /** It was read as a fact about their health, and the line says so (`[health]`). */
  readonly health?: true | undefined;
}

/** An entry that now leans on these instead, for when what it leaned on moved or went. */
export function leaningInstead(
  entry: MemoryEntry,
  reliesOn: readonly number[]
): MemoryEntry {
  return { ...entry, reliesOn };
}

function appended(parsed: MemoryDocument, note: NewNote): MemoryDocument {
  const text = oneLine(note.text);
  const said: Omit<MemoryEntry, "index"> = {
    text,
    until: undefined,
    kind: note.kind,
    reliesOn: [],
    earlier: [],
  };
  const entry =
    note.health === true ? { ...said, health: true as const } : said;
  // Past the bound, a note is not kept at all: cut, it would say less than was meant, and whole
  // it could make a line the framework refuses the document over (MEM-CAP).
  if (text.length > longestNote || !fitsALine(entry)) return parsed;
  const entries = parsed.entries.filter(
    (kept) => !note.replaces?.includes(kept.text)
  );
  if (text === "" || entries.some((kept) => kept.text === text)) {
    return { ...parsed, entries };
  }
  const index = parsed.lastAllocatedIndex + 1;
  return {
    lastAllocatedIndex: index,
    entries: [...entries, { ...entry, index }],
  };
}

/**
 * New lines from outside a turn, in order, skipping what is already there word for word and any
 * past `longestNote`. These writers do not stop at the cap: an answer at the door is never lost
 * for it, and the next save in a chat meets the cap and offers what could go.
 */
export function withNotes(
  document: string | undefined,
  notes: readonly NewNote[]
) {
  return formatMemoryDocument(
    notes.reduce(
      appended,
      document === undefined
        ? { lastAllocatedIndex: -1, entries: [] }
        : parseMemoryDocument(document)
    )
  );
}

/**
 * One document's worth of lines taken into another, because a turn is what first says where a
 * person's document lives. Each comes in under a new number in its own right, so that nothing
 * that points at a number points at the wrong thing.
 */
/** What makes two lines the same: their words, or for a moment its whole line, day and kind. */
function sameAs(entry: MemoryEntry) {
  return entry.moment === undefined ? entry.text : entryBody(entry);
}

export function takeInDocument(document: string, incoming: string) {
  const parsed = parseMemoryDocument(document);
  const known = new Set(parsed.entries.map(sameAs));
  let next = parsed.lastAllocatedIndex;
  const added = parseMemoryDocument(incoming).entries.flatMap((entry) => {
    if (known.has(sameAs(entry))) return [];
    next += 1;
    return [{ ...entry, index: next, reliesOn: [] }];
  });
  return formatMemoryDocument({
    lastAllocatedIndex: next,
    entries: [...parsed.entries, ...added],
  });
}
