/**
 * Facts with the days they held (MX3; Zep's temporal graph, arXiv 2501.13956, keeps when a fact
 * became true and when it stopped). The memory document already says most of it: an entry's older
 * wordings each carry the day they stopped holding, and an entry can hold only until a day. Here
 * each wording becomes a fact of its own, valid from the day the wording before it ended, so
 * "I live in Bangalore" corrected to "I moved to Sydney" is a fact that ended and a fact that
 * holds, and a search as of today finds only the second.
 *
 * A fact that ended because a different entry replaced it (two lines, not one corrected) carries
 * its end on its vector's row (`VectorRow.endedOn`), set by the supersede check in `search.ts`.
 *
 * Days are exclusive at the end: a fact with `validTo` "2026-03-01" held up to and through
 * 2026-02-28. An entry's `until` is a day it still holds, so its end is the day after.
 */
import type { MemoryEntry, MemoryKind } from "../rights/memory";
import { dayAfter, wordingKey } from "./text";

export interface TemporalFact {
  /** The wording's key, so the same words keep the same vector across saves. */
  readonly key: string;
  /** The document entry it came from, by its number. */
  readonly entryIndex: number;
  readonly text: string;
  readonly kind: MemoryKind;
  /** The present wording of its entry, and not one it used to have. */
  readonly current: boolean;
  /** ISO day it became what holds, where the document says. */
  readonly validFrom: string | undefined;
  /** ISO day it stopped holding, exclusive. Undefined holds on. */
  readonly validTo: string | undefined;
  /** Never offered to the supersede check: a rule, a health fact, a moment, a dated line. */
  readonly fixed: boolean;
}

/** Every wording of every entry, oldest wording first within an entry. */
export function factsOf(
  entries: readonly MemoryEntry[],
  isFixed: (entry: MemoryEntry) => boolean
): readonly TemporalFact[] {
  return entries.flatMap((entry) => {
    const fixed = isFixed(entry);
    const earlier = entry.earlier.toSorted((one, other) =>
      one.until.localeCompare(other.until)
    );
    const older = earlier.map((wording, at): TemporalFact => ({
      key: wordingKey(wording.text),
      entryIndex: entry.index,
      text: wording.text,
      kind: entry.kind,
      current: false,
      validFrom: earlier[at - 1]?.until,
      validTo: wording.until,
      fixed,
    }));
    const now: TemporalFact = {
      key: wordingKey(entry.text),
      entryIndex: entry.index,
      text: entry.text,
      kind: entry.kind,
      current: true,
      validFrom: earlier.at(-1)?.until,
      validTo: entry.until === undefined ? undefined : dayAfter(entry.until),
      fixed,
    };
    return [...older, now];
  });
}

/** Whether a fact held on a day, given an end its row may carry from a later entry. */
export function holdsOn(
  fact: Pick<TemporalFact, "validFrom" | "validTo">,
  day: string,
  endedOn?: string
) {
  if (fact.validFrom !== undefined && day < fact.validFrom) return false;
  if (fact.validTo !== undefined && day >= fact.validTo) return false;
  return endedOn === undefined || day < endedOn;
}

/** Every wording key a document's entries still hold, current and earlier: what a vector may keep. */
export function wordingKeysOf(entries: readonly MemoryEntry[]) {
  return new Set(
    entries.flatMap((entry) => [
      wordingKey(entry.text),
      ...entry.earlier.map(({ text }) => wordingKey(text)),
    ])
  );
}
