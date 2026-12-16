/**
 * A line the supersede check ended, folded into the line that replaced it (MX9): the older line's
 * words become the newer's earlier wording, with the day they stopped holding, exactly as a
 * correction keeps them (`correctEntry` in `core/memory/edits.ts`), and the older line goes. The
 * document then says the change itself, so the recall a model reads every turn holds one line
 * that is true and its history, not two that disagree; and nothing is lost, since the old words
 * stay as history until the person forgets them.
 *
 * It refuses, changing nothing, where folding would lose or bend something: a rule, a dated line,
 * a moment or a health line on either side; two lines of different kinds; or a result too long
 * for one line of the document.
 */
import { longestLineBytes } from "../memory/cap";
import { earlierWordingsKept } from "../memory/edits";
import {
  entryBody,
  formatMemoryDocument,
  isHealthLine,
  parseMemoryDocument,
} from "../rights/memory";
import type { MemoryEntry } from "../rights/memory";

export interface Folded {
  readonly document: string;
  readonly folded: boolean;
}

function leaningOn(entry: MemoryEntry, older: number, newer: number) {
  if (!entry.reliesOn.includes(older)) return entry;
  return {
    ...entry,
    reliesOn: [
      ...new Set(entry.reliesOn.map((at) => (at === older ? newer : at))),
    ],
  };
}

function foldable(entry: MemoryEntry) {
  return (
    entry.kind !== "rule" &&
    entry.until === undefined &&
    entry.moment === undefined &&
    !isHealthLine(entry)
  );
}

export function foldReplaced(
  document: string,
  input: {
    readonly older: number;
    readonly newer: number;
    readonly today: string;
  }
): Folded {
  const parsed = parseMemoryDocument(document);
  const older = parsed.entries.find(({ index }) => index === input.older);
  const newer = parsed.entries.find(({ index }) => index === input.newer);
  const unchanged = { document, folded: false };
  if (!older || !newer || older.index === newer.index) return unchanged;
  if (!foldable(older) || !foldable(newer) || older.kind !== newer.kind) {
    return unchanged;
  }
  const earlier = [
    ...older.earlier,
    { until: input.today, text: older.text },
    ...newer.earlier,
  ]
    .toSorted((one, other) => one.until.localeCompare(other.until))
    .slice(-earlierWordingsKept);
  const joined: MemoryEntry = {
    ...newer,
    earlier,
    reliesOn: [
      ...new Set(
        [...newer.reliesOn, ...older.reliesOn].filter(
          (at) => at !== older.index && at !== newer.index
        )
      ),
    ],
  };
  if (
    new TextEncoder().encode(entryBody(joined)).byteLength > longestLineBytes
  ) {
    return unchanged;
  }
  const entries = parsed.entries
    .filter(({ index }) => index !== older.index)
    .map((entry) =>
      entry.index === newer.index
        ? joined
        : leaningOn(entry, older.index, newer.index)
    );
  return {
    document: formatMemoryDocument({ ...parsed, entries }),
    folded: true,
  };
}
