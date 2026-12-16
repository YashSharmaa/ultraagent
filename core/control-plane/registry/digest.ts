/**
 * Labels for what a call used. A version's digest is over its words, slots and terms, so the same
 * words always carry the same label and an eval pass keyed to it speaks for exactly those words
 * (design 3.4). A set's digest is over the sorted `id@version` list a turn read. Both version,
 * neither secures: `digestOf` is the control plane's own stable label.
 */
import { jsonValueSchema } from "../types";
import { digestOf } from "../version";
import type { ActiveRow, ArtifactWords } from "./types";

export function artifactDigest(words: ArtifactWords) {
  const value = jsonValueSchema.parse(
    JSON.parse(
      JSON.stringify({
        body: words.body,
        slots: words.slots,
        question: words.question ?? null,
        tool: words.tool ?? null,
        promise: words.promise,
      })
    )
  );
  return `pa-${digestOf(value)}`;
}

/** The version set: one closed code per call for the cost ledger, the spans and the cache key. */
export function setDigestOf(members: readonly string[]) {
  return `ps-${digestOf([...members].toSorted())}`;
}

/**
 * What serves where for one artifact, and how many changes to it are on record, as one label
 * (`sv-<16 hex>`): each scope's row, its version or the seed, killed or not, and the count of its
 * activations, roll backs and kills (`servingChangesOf` in `db/services/registry-read.ts`). A
 * console form carries the label it was drawn under, and an activation or a roll back is refused
 * once the label has moved under it (decision PRG120). The rows alone can come back as they were,
 * a kill lifted and made again, and the count cannot, since it only grows (PRG127), so a page drawn
 * before the other founder's kill cannot lift that kill.
 */
export function servingStateOf(
  active: readonly (Pick<
    ActiveRow,
    "artifactId" | "scope" | "mode" | "killed"
  > & {
    /** A row's own version: none for the seed, `null` as the database reads it. */
    readonly version: number | null | undefined;
  })[],
  id: string,
  changes: number
) {
  const rows = active
    .filter((row) => row.artifactId === id)
    .toSorted((left, right) => left.scope.localeCompare(right.scope))
    .map((row) => [row.scope, row.mode, row.version ?? null, row.killed]);
  return `sv-${digestOf(jsonValueSchema.parse({ changes, rows }))}`;
}
