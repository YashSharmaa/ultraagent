/**
 * The nightly tidy, so that a document that has grown stays one a model can read in full. Most
 * of it needs no model: the same thing said twice, a pointer to an entry that has gone, wording
 * past what is kept. Only a document with real volume is read by one, on the cheap route, and
 * what it proposes is held to what the entries said in both directions: it can join lines that
 * say the same thing, it cannot add a name, a number or an address, touch a rule, a guess, a
 * dated line or a health line, and it cannot leave out anything a line said (MEM-MERGE-GUARD).
 * See docs/architecture.md section 12, feature 28, and decision MA10.
 *
 * A word is letters with their marks, or digits: a vowel sign, a virama or a nukta is part of its
 * word and never a break between two. Read as a break, "मेरी बेटी को मूंगफली से एलर्जी है" (my
 * daughter) and "मेरे बेटे को..." (my son) were one line, and only the daughter's stayed.
 */
import { z } from "zod";
import type { LlmMessage } from "../ports/llm";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { asUntrustedData } from "../safety/untrusted";
import { objectInReply } from "./model-reply";
import {
  formatMemoryDocument,
  isHealthLine,
  parseMemoryDocument,
  plainNote,
} from "../rights/memory";
import type { MemoryEntry } from "../rights/memory";
import { earlierWordingsKept, fitted, leaningInstead } from "./edits";

/** Below these a document is short enough for a person, and a model has nothing to join. */
const entriesForAModel = 30;
const charactersForAModel = 3000;
/** A join longer than this is refused whole: cut, it loses its end, which was something said. */
const maxMergedChars = 400;

function sameWords(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

function earliestLast(earlier: MemoryEntry["earlier"]) {
  return [...earlier]
    .toSorted((one, other) => one.until.localeCompare(other.until))
    .slice(-earlierWordingsKept);
}

function latestEnd(one: string | undefined, other: string | undefined) {
  if (one === undefined || other === undefined) return undefined;
  return one > other ? one : other;
}

/**
 * Two lines as one, under the first's number. Read as health once is read as health still, and a
 * standing need either named stays named (SXS2-P1-5).
 */
function joined(kept: MemoryEntry, other: MemoryEntry): MemoryEntry {
  const need = kept.need ?? other.need;
  const both: MemoryEntry = {
    ...kept,
    until: latestEnd(kept.until, other.until),
    reliesOn: [...new Set([...kept.reliesOn, ...other.reliesOn])],
    earlier: earliestLast([...kept.earlier, ...other.earlier]),
  };
  const needed = need === undefined ? both : { ...both, need };
  return other.health === true ? { ...needed, health: true } : needed;
}

export interface Tidied {
  readonly document: string;
  /** How many lines went, or changed. Nobody's words. */
  readonly changed: number;
}

/**
 * The same words in the same kind of line are one line, under the older number, so that what
 * points at either still finds it. A rule and a fact that say the same thing are not the same.
 */
export function tidyDocument(document: string): Tidied {
  const parsed = parseMemoryDocument(document);
  const byWords = new Map<string, MemoryEntry>();
  const movedTo = new Map<number, number>();
  for (const entry of parsed.entries) {
    // Moments on different days, or of different kinds, are different moments with the same words.
    const moment =
      entry.moment === undefined
        ? ""
        : `${entry.moment.day}:${entry.moment.kind}:`;
    const key = `${entry.kind}:${moment}${sameWords(entry.text)}`;
    const first = byWords.get(key);
    // A join is kept only where it fits a line, oldest wordings dropped first; one that cannot
    // fit leaves both lines as they are (finding 113).
    const merged = first ? fitted(joined(first, entry)) : undefined;
    if (first && merged) {
      byWords.set(key, merged);
      movedTo.set(entry.index, first.index);
    } else if (first) {
      byWords.set(`${key}#${String(entry.index)}`, {
        ...entry,
        earlier: earliestLast(entry.earlier),
      });
    } else {
      byWords.set(key, {
        ...entry,
        earlier: earliestLast(entry.earlier),
      });
    }
  }
  const standing = new Set([...byWords.values()].map(({ index }) => index));
  const entries = [...byWords.values()].map((entry) =>
    leaningInstead(entry, [
      ...new Set(
        entry.reliesOn
          .map((index) => movedTo.get(index) ?? index)
          .filter((index) => standing.has(index) && index !== entry.index)
      ),
    ])
  );
  const next = formatMemoryDocument({ ...parsed, entries });
  const before = formatMemoryDocument(parsed);
  return {
    document: next,
    changed:
      next === before ? 0 : Math.max(1, parsed.entries.length - entries.length),
  };
}

/** Whether this one has grown enough to be worth a model's time. */
export function hasVolume(document: string) {
  return (
    parseMemoryDocument(document).entries.length >= entriesForAModel ||
    document.length >= charactersForAModel
  );
}

/**
 * What the model reads: only lines a join may take, so a health fact, a dated line and a moment
 * never go to a vendor for a tidy that could not use them (MA10; deny by default).
 */
export function mergeMessages(
  prompts: RegistryView,
  document: string
): readonly LlmMessage[] {
  const notes = parseMemoryDocument(document)
    .entries.filter(
      (entry) =>
        entry.kind === "said" &&
        entry.until === undefined &&
        entry.moment === undefined &&
        !isHealthLine(entry)
    )
    .map(({ index, text }) => `${String(index)}: ${text}`)
    .join("\n");
  return [
    {
      role: "system",
      content: [{ type: "text", text: prompts.text("system/memory-tidier") }],
    },
    {
      role: "user",
      content: [{ type: "text", text: asUntrustedData(notes) }],
    },
  ];
}

const mergesSchema = z.looseObject({
  merges: z
    .array(
      z.looseObject({
        indexes: z.array(z.number().int()),
        text: z.string(),
      })
    )
    .catch([]),
});

/** A name, a number, an address: what a join may repeat and may not invent. */
function exactDetailsIn(text: string) {
  return (
    text.match(
      /\p{Lu}[\p{L}\p{M}'’-]*|\p{N}[\p{N}.,:/-]*|[\w.+-]+@[\w.-]+|https?:\/\/\S+/gu
    ) ?? []
  ).map((detail) => detail.toLowerCase().replace(/[.,:/-]+$/u, ""));
}

/** Every word, as `sameWords` reads one: letters with their marks, or digits. */
function wordsIn(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}

function wordsOf(text: string) {
  return new Set(wordsIn(text).filter((word) => word.length > 3));
}

/**
 * Whether a join says only what its notes said. Every exact detail has to be in them, and most
 * of its words too, because a model that rewrites everything has changed what was said.
 */
function isFaithful(text: string, sources: readonly MemoryEntry[]) {
  const said = sources.map((entry) => entry.text).join(" ");
  const saidLower = said.normalize("NFKC").toLowerCase();
  if (
    !exactDetailsIn(text.normalize("NFKC")).every((detail) =>
      saidLower.includes(detail)
    )
  ) {
    return false;
  }
  const saidWords = wordsOf(said);
  const newWords = [...wordsOf(text)];
  if (newWords.length === 0) return false;
  return (
    newWords.filter((word) => saidWords.has(word)).length / newWords.length >=
    0.7
  );
}

/**
 * The words a join may leave out of a line, because none of them holds a fact on its own: the
 * ontology review's closed list, read stricter, and the "s" of "accountant's". Never a negation
 * ("no", "not", "never", or the "t" of "isn't"), a number word, a kinship word, "ex", a word of
 * time ("was", "were"), of direction ("to", "from") or one that says whose ("his", "her",
 * "their"): leaving one of those out turns "Priya is not vegetarian" into "Priya is vegetarian",
 * or folds a son into a daughter. Every word in any other script is kept.
 */
const functionWords: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "and",
  "of",
  "in",
  "on",
  "at",
  "is",
  "are",
  "am",
  "it",
  "its",
  "my",
  "s",
]);

/** A detail as a join must hold it: whole, never inside a longer word ("Ravi" is not "Ravindra"). */
function holdsWhole(joinLower: string, detail: string) {
  const escaped = detail.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`,
    "u"
  ).test(joinLower);
}

/**
 * Whether a join keeps all of one line: each of its exact details, and each of its words. A detail
 * is kept where the join reads as having the same one ("4" of "4th", "8" of "8am", as the line
 * itself reads them) or holds it whole ("meera" in "meera@lawfirm.in"), never inside a longer one.
 */
function keepsAllOf(text: string, line: string) {
  const joinLower = text.normalize("NFKC").toLowerCase();
  const joinDetails = new Set(exactDetailsIn(text.normalize("NFKC")));
  const joinWords = new Set(wordsIn(text));
  return (
    exactDetailsIn(line.normalize("NFKC")).every(
      (detail) => joinDetails.has(detail) || holdsWhole(joinLower, detail)
    ) &&
    wordsIn(line).every(
      (word) => functionWords.has(word) || joinWords.has(word)
    )
  );
}

/**
 * What became of one proposed join (`memory.merge`, decision IN12). `refused_shape` is what the
 * rule before this guard refused too: not two lines it may join, each once, or words or a detail
 * the lines never said. The rest are what the guard refuses that it applied: a health line, a join
 * too long to keep whole, the newest line's words or details left out, or any other line's.
 */
type MergeResult =
  | "accepted"
  | "refused_shape"
  | "refused_health"
  | "refused_length"
  | "refused_newest"
  | "refused_detail";

/** The script a join is written in, as a class and never its words. */
type ScriptClass = "latin" | "indic" | "other";

const indicLetter =
  /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}]/u;

function scriptClassOf(text: string): ScriptClass {
  if (indicLetter.test(text)) return "indic";
  if (/\p{Script=Latin}/u.test(text)) return "latin";
  return "other";
}

export interface MergeVerdict {
  readonly result: MergeResult;
  readonly class: ScriptClass;
}

export interface Merged extends Tidied {
  /** One for each join the model proposed, in its order: an outcome and a script, no words. */
  readonly verdicts: readonly MergeVerdict[];
}

function verdictOf(
  text: string,
  sources: readonly MemoryEntry[],
  takes: boolean
): MergeResult {
  if (!takes || !isFaithful(text, sources)) return "refused_shape";
  if (sources.some(isHealthLine)) return "refused_health";
  if (text.length > maxMergedChars) return "refused_length";
  // Line numbers only rise, so the highest is the line saved last.
  const newest = sources.reduce((one, other) =>
    other.index > one.index ? other : one
  );
  if (!keepsAllOf(text, newest.text)) return "refused_newest";
  if (!sources.every(({ text: line }) => keepsAllOf(text, line))) {
    return "refused_detail";
  }
  return "accepted";
}

/**
 * A model's joins that hold up, applied. A line joins only lines it can stand in for: what they
 * said, never a rule, a guess, a moment, a health line or a dated line, each used once, and the
 * join keeps every word and detail of every one of them. What pointed at a line that went points
 * at the line it went into, as the part with no model does.
 */
export function applyMerges(document: string, modelText: string): Merged {
  const parsed = parseMemoryDocument(document);
  const merges = objectInReply(mergesSchema, modelText);
  if (merges === undefined) return { document, changed: 0, verdicts: [] };
  const byIndex = new Map(parsed.entries.map((entry) => [entry.index, entry]));
  const used = new Set<number>();
  const replaced = new Map<number, MemoryEntry>();
  const movedTo = new Map<number, number>();
  const verdicts: MergeVerdict[] = [];
  for (const merge of merges.merges) {
    const text = plainNote(merge.text);
    const indexes = [...new Set(merge.indexes)].toSorted(
      (one, other) => one - other
    );
    const sources = indexes.flatMap((index) => byIndex.get(index) ?? []);
    const takes =
      text !== "" &&
      indexes.length >= 2 &&
      sources.length === indexes.length &&
      sources.every(
        ({ kind, index, until, moment }) =>
          kind === "said" &&
          !used.has(index) &&
          until === undefined &&
          moment === undefined
      );
    const result = verdictOf(text, sources, takes);
    verdicts.push({ result, class: scriptClassOf(text) });
    const [first, ...rest] = sources;
    // A join that cannot fit a line is not made: the lines stay as they were (finding 113).
    const merged =
      result === "accepted" && first
        ? fitted({ ...rest.reduce(joined, first), text })
        : undefined;
    if (merged && first) {
      for (const index of indexes) used.add(index);
      replaced.set(first.index, merged);
      for (const other of rest) movedTo.set(other.index, first.index);
    }
  }
  if (replaced.size === 0) return { document, changed: 0, verdicts };
  const entries = parsed.entries
    .filter(({ index }) => !movedTo.has(index))
    .map((entry) => replaced.get(entry.index) ?? entry)
    .map((entry) =>
      leaningInstead(entry, [
        ...new Set(
          entry.reliesOn
            .map((index) => movedTo.get(index) ?? index)
            .filter((index) => index !== entry.index)
        ),
      ])
    );
  return {
    document: formatMemoryDocument({ ...parsed, entries }),
    changed: movedTo.size,
    verdicts,
  };
}
