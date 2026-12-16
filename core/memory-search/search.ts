/**
 * Memory search (MS; research item 8; decisions MX1 to MX12, LM1 to LM9). A question goes in,
 * the person's few facts that answer it come out, as of a day.
 *
 * - The memory document is the only source. Every search starts from its entries, and a vector is
 *   used only where its wording is still in them, so nothing forgotten can come back (MX8).
 * - Keyword (BM25) and vector rankings are joined by reciprocal rank fusion (Cormack et al., SIGIR
 *   2009, k = 60), and the top few are scored by the reranker where one is given (the hosted one
 *   is off by default, LM9, so its search keeps the fused order). The embedder finds "where am
 *   I based" for "I live in Bangalore" and Hinglish for Devanagari; the keywords keep an exact name
 *   or number that a vector can blur.
 * - A fact that no longer holds on the day asked is left out unless history is asked for (MX3).
 * - `sync` after each save embeds only new wordings and removes the vectors of wordings that went,
 *   which is the forgetting sweep for vectors; `forget` removes them at once and proves it with a
 *   count of zero (MX7).
 * - A vendor failure never fails a search: no embedder means keywords, no reranker means the fused
 *   order. Ranking may degrade; the validity filter and the document check never do.
 */
import type { MemoryEntry } from "../rights/memory";
import type { EmbedderPort, RerankerPort } from "../ports/memory-search";
import { factsOf, holdsOn } from "./facts";
import type { TemporalFact } from "./facts";
import { bm25Scores } from "./lexical";
import type { SupersedeJudge } from "./supersede";
import type { VectorIndex, VectorRow } from "./vectors";

interface MemorySearchTuning {
  /** How deep each ranking goes into the fusion, and how many fused facts the reranker reads. */
  readonly fuseDepth: number;
  readonly rerankDepth: number;
  /** Reciprocal rank fusion's constant. */
  readonly rrfK: number;
  /** An older line this near a new one, by cosine, is asked about by the supersede check. */
  readonly supersedeFloor: number;
  /** At most this many older lines are asked about for one new line. */
  readonly supersedeAsked: number;
  /** How many wordings one embed call carries. */
  readonly embedBatch: number;
}

export type SearchMode = "keywords" | "vectors" | "hybrid" | "reranked";

interface SearchOptions {
  /** ISO day the question is asked as of. Defaults to today. */
  readonly asOf?: string | undefined;
  readonly limit?: number | undefined;
  /** Facts that have ended come back too, marked, for "where did I live before". */
  readonly history?: boolean | undefined;
  /** Every stage by default. The others are for measuring what each adds. */
  readonly mode?: SearchMode | undefined;
  /** Off only to measure what the validity filter adds. */
  readonly validity?: boolean | undefined;
}

export interface MemoryHit {
  readonly entryIndex: number;
  readonly key: string;
  readonly text: string;
  readonly current: boolean;
  readonly holds: boolean;
  readonly validFrom: string | undefined;
  /** Exclusive: the first day it no longer held. */
  readonly validTo: string | undefined;
  readonly score: number;
}

interface SyncResult {
  readonly embedded: number;
  readonly removed: number;
  /** Older wordings the supersede check ended, by key, with the key that ended each. */
  readonly ended: readonly { readonly key: string; readonly by: string }[];
}

export interface MemorySearch {
  sync(subject: string, entries: readonly MemoryEntry[]): Promise<SyncResult>;
  search(
    subject: string,
    query: string,
    entries: readonly MemoryEntry[],
    options?: SearchOptions
  ): Promise<readonly MemoryHit[]>;
  /** Removes vectors at once: these wordings', or all of the person's. Says how many are left. */
  forget(
    subject: string,
    keys?: readonly string[]
  ): Promise<{ readonly removed: number; readonly left: number }>;
}

export interface MemorySearchDeps {
  readonly embedder: EmbedderPort | undefined;
  readonly reranker: RerankerPort | undefined;
  readonly index: VectorIndex;
  readonly judge: SupersedeJudge | undefined;
  /** Never offered to the supersede check: rules, health facts, moments, dated lines. */
  readonly isFixed: (entry: MemoryEntry) => boolean;
  readonly today: () => string;
  readonly tuning: MemorySearchTuning;
}

function cosine(one: Float32Array, other: Float32Array) {
  let dot = 0;
  let a = 0;
  let b = 0;
  const length = Math.min(one.length, other.length);
  for (let at = 0; at < length; at += 1) {
    const x = one[at] ?? 0;
    const y = other[at] ?? 0;
    dot += x * y;
    a += x * x;
    b += y * y;
  }
  return a === 0 || b === 0 ? 0 : dot / Math.sqrt(a * b);
}

/** Positions sorted by score, highest first, ties by position. */
function ranked(scores: readonly number[], depth: number, floor = -Infinity) {
  return scores
    .map((score, at) => ({ score, at }))
    .filter(({ score }) => score > floor)
    .toSorted((one, other) => other.score - one.score || one.at - other.at)
    .slice(0, depth)
    .map(({ at }) => at);
}

function fused(rankings: readonly (readonly number[])[], k: number) {
  const total = new Map<number, number>();
  for (const ranking of rankings) {
    ranking.forEach((at, rank) => {
      total.set(at, (total.get(at) ?? 0) + 1 / (k + rank + 1));
    });
  }
  return [...total.entries()]
    .toSorted((one, other) => other[1] - one[1] || one[0] - other[0])
    .map(([at, score]) => ({ at, score }));
}

async function embedAll(
  embedder: EmbedderPort,
  texts: readonly string[],
  batch: number
) {
  const batches: string[][] = [];
  for (let at = 0; at < texts.length; at += batch) {
    batches.push(texts.slice(at, at + batch));
  }
  const vectors = await Promise.all(
    batches.map((some) => embedder.embed(some, "document"))
  );
  return vectors.flat();
}

export function createMemorySearch(deps: MemorySearchDeps): MemorySearch {
  const { tuning } = deps;

  async function supersede(
    subject: string,
    facts: readonly TemporalFact[],
    rows: Map<string, VectorRow>,
    fresh: ReadonlySet<string>
  ) {
    const ended: { key: string; by: string }[] = [];
    const judge = deps.judge;
    if (!judge) return ended;
    const today = deps.today();
    const open = facts.filter(
      (fact) =>
        fact.current && !fact.fixed && rows.get(fact.key)?.endedOn === undefined
    );
    for (const newer of open.filter((fact) => fresh.has(fact.key))) {
      const newerRow = rows.get(newer.key);
      if (!newerRow) continue;
      const near = open
        .filter(
          (older) =>
            older.key !== newer.key &&
            older.entryIndex !== newer.entryIndex &&
            older.kind === newer.kind &&
            !fresh.has(older.key)
        )
        .map((older) => {
          const row = rows.get(older.key);
          return {
            older,
            row,
            closeness: row ? cosine(row.vector, newerRow.vector) : -1,
          };
        })
        .filter(
          ({ closeness, row }) => row && closeness >= tuning.supersedeFloor
        )
        .toSorted((one, other) => other.closeness - one.closeness)
        .slice(0, tuning.supersedeAsked);
      /* oxlint-disable eslint/no-await-in-loop -- One question at a time: a line ended by one answer is not asked about again. */
      for (const { older, row } of near) {
        if (!row || row.endedOn !== undefined) continue;
        if ((await judge.judge(newer.text, older.text)) !== "replaces") {
          continue;
        }
        const closed: VectorRow = {
          ...row,
          endedOn: today,
          endedBy: newer.key,
        };
        rows.set(older.key, closed);
        await deps.index.put([closed]);
        ended.push({ key: older.key, by: newer.key });
      }
      /* oxlint-enable eslint/no-await-in-loop */
    }
    return ended;
  }

  return {
    async sync(subject, entries) {
      const facts = factsOf(entries, deps.isFixed);
      const keep = new Set(facts.map((fact) => fact.key));
      const embedder = deps.embedder;
      // Vectors of wordings no longer in the document go, whatever model made them (the sweep).
      const gone = (await deps.index.keys(subject)).filter(
        (key) => !keep.has(key)
      );
      const removed =
        gone.length > 0 ? await deps.index.remove(subject, gone) : 0;
      if (!embedder) return { embedded: 0, removed, ended: [] };
      const everyModel = await deps.index.rows(subject, embedder.model);
      const rows = new Map(
        everyModel
          .filter((row) => keep.has(row.key))
          .map((row) => [row.key, row])
      );
      const missing = [
        ...new Map(
          facts
            .filter((fact) => !rows.has(fact.key))
            .map((fact) => [fact.key, fact])
        ).values(),
      ];
      const today = deps.today();
      if (missing.length > 0) {
        const vectors = await embedAll(
          embedder,
          missing.map((fact) => fact.text),
          tuning.embedBatch
        );
        const made = missing.map((fact, at): VectorRow => ({
          subject,
          key: fact.key,
          model: embedder.model,
          vector: vectors[at] ?? new Float32Array(),
          firstSeen: today,
        }));
        await deps.index.put(made);
        for (const row of made) rows.set(row.key, row);
      }
      const fresh = new Set(missing.map((fact) => fact.key));
      const ended = await supersede(subject, facts, rows, fresh);
      return { embedded: missing.length, removed, ended };
    },

    async search(subject, query, entries, options = {}) {
      const mode = options.mode ?? "reranked";
      const asOf = options.asOf ?? deps.today();
      const limit = options.limit ?? 5;
      const facts = factsOf(entries, deps.isFixed);
      const embedder = deps.embedder;
      const rows = new Map(
        (embedder ? await deps.index.rows(subject, embedder.model) : []).map(
          (row) => [row.key, row]
        )
      );
      const holding = facts.map((fact) =>
        holdsOn(fact, asOf, rows.get(fact.key)?.endedOn)
      );
      const filter = options.validity !== false && options.history !== true;
      const pool = facts
        .map((fact, at) => ({ fact, holds: holding[at] ?? false }))
        .filter(({ holds }) => !filter || holds);
      if (pool.length === 0) return [];
      const texts = pool.map(({ fact }) => fact.text);

      const keywordRank = ranked(bm25Scores(query, texts), tuning.fuseDepth, 0);
      let vectorRank: readonly number[] = [];
      if (mode !== "keywords" && embedder) {
        try {
          const [asked] = await embedder.embed([query], "query");
          if (asked) {
            vectorRank = ranked(
              pool.map(({ fact }) => {
                const row = rows.get(fact.key);
                return row ? cosine(asked, row.vector) : -1;
              }),
              tuning.fuseDepth,
              -1
            );
          }
        } catch {
          vectorRank = [];
        }
      }
      const order =
        mode === "keywords"
          ? keywordRank.map((at, rank) => ({ at, score: 1 / (rank + 1) }))
          : mode === "vectors" && vectorRank.length > 0
            ? vectorRank.map((at, rank) => ({ at, score: 1 / (rank + 1) }))
            : fused([vectorRank, keywordRank], tuning.rrfK);

      let final = order;
      if (mode === "reranked" && deps.reranker && order.length > 1) {
        const head = order.slice(0, tuning.rerankDepth);
        try {
          const scores = await deps.reranker.rerank(
            query,
            head.map(({ at }) => texts[at] ?? "")
          );
          final = [
            ...head
              .map(({ at }, rank) => ({ at, score: scores[rank] ?? 0 }))
              .toSorted((one, other) => other.score - one.score),
            ...order.slice(tuning.rerankDepth).map(({ at }) => ({
              at,
              score: -1,
            })),
          ];
        } catch {
          final = order;
        }
      }
      return final.slice(0, limit).flatMap(({ at, score }) => {
        const held = pool[at];
        if (!held) return [];
        const { fact } = held;
        const endedOn = rows.get(fact.key)?.endedOn;
        return [
          {
            entryIndex: fact.entryIndex,
            key: fact.key,
            text: fact.text,
            current: fact.current && endedOn === undefined,
            holds: held.holds,
            validFrom: fact.validFrom,
            validTo: endedOn ?? fact.validTo,
            score,
          },
        ];
      });
    },

    async forget(subject, keys) {
      const removed = await deps.index.remove(subject, keys);
      const held = await deps.index.keys(subject);
      const left =
        keys === undefined
          ? await deps.index.count(subject)
          : held.filter((key) => keys.includes(key)).length;
      return { removed, left };
    },
  };
}
