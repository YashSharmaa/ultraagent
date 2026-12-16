/**
 * The most kept about one person, named, and what may go when a save meets it (MEM-CAP; memory I5
 * and its review). Pure, so the rule can be held to every document a property test can make.
 *
 * Nobody chose the framework's cap before: `fileMemory` was given none, so its default of 4,000
 * characters of its own recall text held, and nothing said so. It stays 4,000, now on purpose. A
 * person's whole document goes to the model on every turn, outside the history a compaction can
 * shorten, so it has to fit the room the coordinator keeps under its compaction line (decisions
 * XI2, EQ77, EQ91): 0.095 of the smallest coordinator window, 95,000 tokens, less the turn's fixed
 * part, leaves about 39,400 a route, of which 35,000 hold the summary, the turns kept and the
 * message. The other 4,400 or so are for what a turn recalls: this document, the open-work index
 * and their personal details. At this cap our recall of it is about 1,100 tokens by the framework's
 * own count when it is in English and about 2,400 in Devanagari, which costs three bytes a letter
 * (measured with eve rc.8's `estimateTokens` on documents filled by its own save). XI2's test counts
 * memory at its caps (BG3-P's hunk), so the next change to any of the three is caught there.
 */
import { isHealthLine } from "../rights/memory";
import type { MemoryEntry } from "../rights/memory";

/** The framework's `maxCharacters`: what its own recall text of one document may come to. */
export const profileMemoryCap = 4000;

/**
 * The longest one note or one correction may be, in characters, as the memory page already takes
 * (`db/services/memory-page.ts`). A correction had no bound: 2,199 characters made a line past the
 * framework's 2,048 bytes, and it then refused the whole document on every read.
 */
export const longestNote = 500;

/** The framework refuses a whole document with one line longer than this, in UTF-8 bytes. */
export const longestLineBytes = 2048;

/** How many lines a full document offers to let go of, at most. */
const offeredAtOnce = 3;

/**
 * Whether a line is never offered to let go of at the cap: a rule they set, a fact about their
 * health, a line another leans on, or one that holds until a day (a moment always does). Each is
 * either theirs to drop by name or needed again however old it is (Anderson and Schooler, 1991:
 * need follows use, and these are used whatever their age).
 */
export function keptAtTheCap(
  entry: MemoryEntry,
  leanedOn: ReadonlySet<number>
) {
  return (
    entry.kind === "rule" ||
    entry.until !== undefined ||
    entry.moment !== undefined ||
    leanedOn.has(entry.index) ||
    isHealthLine(entry)
  );
}

/**
 * What a full document offers to let go of, oldest first: guesses before what they said, since a
 * guess is let go the moment they say otherwise, and within each the line saved first (line
 * numbers only rise). Age stands in for how long since a line was used, which nothing records.
 * Code only offers: they choose, and nothing goes without their say.
 */
export function letGoCandidates(
  entries: readonly MemoryEntry[]
): readonly MemoryEntry[] {
  const leanedOn = new Set(entries.flatMap(({ reliesOn }) => reliesOn));
  const open = entries
    .filter((entry) => !keptAtTheCap(entry, leanedOn))
    .toSorted((one, other) => one.index - other.index);
  return [
    ...open.filter(({ kind }) => kind === "inferred"),
    ...open.filter(({ kind }) => kind === "said"),
  ].slice(0, offeredAtOnce);
}

/** A document's size for `memory.lines`, as a bucket of its line count (decision IN12). */
export function lineBucketOf(lines: number) {
  if (lines < 50) return "lt_50" as const;
  if (lines < 100) return "lt_100" as const;
  if (lines < 200) return "lt_200" as const;
  if (lines < 400) return "lt_400" as const;
  return "ge_400" as const;
}
