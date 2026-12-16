/**
 * What they keep with us about themselves and their work, as a plan for them is grounded on it
 * (decision OWN47, the cofounder's test of 2026-11-30: a strategy for his own product was built
 * from six web pages alone, and every line that named his own product was held back as stating a
 * name nobody gave). Only lines they said themselves and that still hold, newest first, and none
 * that is about their health, a standing need (told to a worker in its own note, SXS2-P1-5) or a
 * moment coming up in their life: those bear on picks and dates, and a document others may read
 * is no place for them. Each line as a person reads it, cut at a word past the cap. Pure.
 */
import { isHealthLine } from "../rights/memory";
import type { MemoryEntry } from "../rights/memory";

/** The most lines a worker is told, and the most characters of each. */
export const keptFactsLimits = { lines: 12, chars: 300 } as const;

function cutAtWord(text: string, chars: number) {
  if (text.length <= chars) return text;
  const cut = text.slice(0, chars);
  const space = cut.lastIndexOf(" ");
  return (space > chars / 2 ? cut.slice(0, space) : cut).trim();
}

export function keptFactsOf(
  entries: readonly MemoryEntry[],
  /** Today on their clock, as `YYYY-MM-DD` (`memoryToday`). */
  today: string
): readonly string[] {
  return entries
    .filter(
      (entry) =>
        entry.kind === "said" &&
        (entry.until === undefined || entry.until >= today) &&
        entry.need === undefined &&
        entry.moment === undefined &&
        !isHealthLine(entry)
    )
    .toSorted((one, other) => other.index - one.index)
    .map((entry) => cutAtWord(entry.text.trim(), keptFactsLimits.chars))
    .filter((text) => text !== "")
    .slice(0, keptFactsLimits.lines);
}
