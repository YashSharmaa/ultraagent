/**
 * Where a person's fact vectors are kept, and the one way they go: `remove`. A vector is derived
 * from a line of their memory document and is never the source of anything. Search reads the
 * document first and only uses a vector whose wording is still in it, so a vector that a failed
 * delete left behind can never bring a forgotten fact back (MX8). The database copy lands with
 * the integration; the in-memory one serves tests, evals and a single
 * process, and lives on an instance the composition root owns.
 */

export interface VectorRow {
  /** A keyed reference to the person, never their id in clear. */
  readonly subject: string;
  /** The wording's key (`wordingKey`). */
  readonly key: string;
  /** The embedder that made it: a vector is only compared with its own model's. */
  readonly model: string;
  readonly vector: Float32Array;
  /** ISO day this wording was first indexed: when we learned it, as Zep keeps it. */
  readonly firstSeen: string;
  /** ISO day a later entry replaced it, exclusive, set by the supersede check. */
  readonly endedOn?: string | undefined;
  /** The key of the wording that replaced it. */
  readonly endedBy?: string | undefined;
}

export interface VectorIndex {
  rows(subject: string, model: string): Promise<readonly VectorRow[]>;
  put(rows: readonly VectorRow[]): Promise<void>;
  /** Removes those wordings' rows for every model, or all of the person's, and says how many went. */
  remove(subject: string, keys?: readonly string[]): Promise<number>;
  /** How many rows the person has left, for every model: a forget proves itself with a zero. */
  count(subject: string): Promise<number>;
  /** Every wording key the person has a row for, for every model, once each. */
  keys(subject: string): Promise<readonly string[]>;
}

function slot(row: Pick<VectorRow, "key" | "model">) {
  return `${row.model}\n${row.key}`;
}

export function createVectorIndexInMemory(): VectorIndex {
  const bySubject = new Map<string, Map<string, VectorRow>>();
  return {
    rows(subject, model) {
      const held = bySubject.get(subject);
      return Promise.resolve(
        held ? [...held.values()].filter((row) => row.model === model) : []
      );
    },
    put(rows) {
      for (const row of rows) {
        const held = bySubject.get(row.subject) ?? new Map<string, VectorRow>();
        held.set(slot(row), row);
        bySubject.set(row.subject, held);
      }
      return Promise.resolve();
    },
    remove(subject, keys) {
      const held = bySubject.get(subject);
      if (!held) return Promise.resolve(0);
      if (keys === undefined) {
        bySubject.delete(subject);
        return Promise.resolve(held.size);
      }
      const going = new Set(keys);
      let removed = 0;
      for (const [at, row] of held) {
        if (going.has(row.key)) {
          held.delete(at);
          removed += 1;
        }
      }
      if (held.size === 0) bySubject.delete(subject);
      return Promise.resolve(removed);
    },
    count(subject) {
      return Promise.resolve(bySubject.get(subject)?.size ?? 0);
    },
    keys(subject) {
      const held = bySubject.get(subject);
      return Promise.resolve(
        held ? [...new Set([...held.values()].map((row) => row.key))] : []
      );
    },
  };
}
