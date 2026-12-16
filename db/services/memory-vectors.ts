/**
 * Memory search's vectors in the cell's database (MS item 4; decisions WMS1 to WMS3): the
 * `VectorIndex` that `core/memory-search/search.ts` reads and writes, and the sweep a write of a
 * memory document runs so a wording that left it takes its vectors with it.
 *
 * A subject here is a memory document's key, so the rows cascade with the document (an erasure, a
 * disconnect, a replayed erasure). Every function takes the database it is given, a transaction
 * included, and holds no state of its own.
 */
import { and, count, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { wordingKeysOf } from "@core/memory-search/facts";
import type { VectorIndex, VectorRow } from "@core/memory-search/vectors";
import { memoryEntries } from "@core/rights/memory";
import { z } from "zod";
import { memoryVectors } from "../schema/memory-vectors";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

function ofSubject(subject: string) {
  return eq(memoryVectors.subjectRef, subject);
}

export function dbVectorIndex<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>): VectorIndex {
  return {
    async rows(subject, model) {
      const rows = await database
        .select()
        .from(memoryVectors)
        .where(and(ofSubject(subject), eq(memoryVectors.model, model)));
      return rows.map((row): VectorRow => ({
        subject: row.subjectRef,
        key: row.wordingKey,
        model: row.model,
        vector: Float32Array.from(row.vector),
        firstSeen: row.firstSeen,
        endedOn: row.endedOn ?? undefined,
        endedBy: row.endedBy ?? undefined,
      }));
    },
    async put(rows) {
      if (rows.length === 0) return;
      const values = rows.map((row) => ({
        subjectRef: row.subject,
        wordingKey: row.key,
        model: row.model,
        vector: [...row.vector],
        firstSeen: row.firstSeen,
        endedOn: row.endedOn ?? null,
        endedBy: row.endedBy ?? null,
      }));
      // A document that went between the read and this write takes nothing: the key it named is
      // gone, so the foreign key refuses the row, and no vector outlives its words.
      await database
        .insert(memoryVectors)
        .values(values)
        .onConflictDoUpdate({
          target: [
            memoryVectors.subjectRef,
            memoryVectors.model,
            memoryVectors.wordingKey,
          ],
          // The day it was first seen stays; the vector and its end are the newest.
          set: {
            vector: sql`excluded.vector`,
            endedOn: sql`excluded.ended_on`,
            endedBy: sql`excluded.ended_by`,
          },
        })
        .catch((cause: unknown) => {
          if (isMissingDocument(cause)) return;
          throw cause;
        });
    },
    async remove(subject, keys) {
      if (keys?.length === 0) return 0;
      const gone = await database
        .delete(memoryVectors)
        .where(
          keys === undefined
            ? ofSubject(subject)
            : and(
                ofSubject(subject),
                inArray(memoryVectors.wordingKey, [...keys])
              )
        )
        .returning({ key: memoryVectors.wordingKey });
      return gone.length;
    },
    async count(subject) {
      const [row] = await database
        .select({ n: count() })
        .from(memoryVectors)
        .where(ofSubject(subject));
      return row?.n ?? 0;
    },
    async keys(subject) {
      const rows = await database
        .selectDistinct({ key: memoryVectors.wordingKey })
        .from(memoryVectors)
        .where(ofSubject(subject));
      return rows.map((row) => row.key);
    },
  };
}

/** Postgres's foreign key violation, as the driver or PGlite reports it, or wrapped once. */
const foreignKeyViolation = z.union([
  z.looseObject({ code: z.literal("23503") }),
  z.looseObject({ cause: z.looseObject({ code: z.literal("23503") }) }),
]);

function isMissingDocument(cause: unknown) {
  return foreignKeyViolation.safeParse(cause).success;
}

/**
 * The forgetting sweep for vectors (MS item 6): every row of this document whose wording is no
 * longer in `content` goes, for every model, and what is left of those wordings is counted, so a
 * forget can say "0 search copies left" from the database itself. Needs no model, so it runs even
 * where memory search is switched off or its model host is down.
 */
export async function sweepMemoryVectors<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly key: string; readonly content: string | null }
) {
  const keep = [
    ...(input.content === null
      ? []
      : wordingKeysOf(memoryEntries(input.content))),
  ];
  const stale = and(
    eq(memoryVectors.subjectRef, input.key),
    keep.length === 0 ? undefined : notInArray(memoryVectors.wordingKey, keep)
  );
  const gone = await database
    .delete(memoryVectors)
    .where(stale)
    .returning({ key: memoryVectors.wordingKey });
  const [left] = await database
    .select({ n: count() })
    .from(memoryVectors)
    .where(stale);
  return { removed: gone.length, left: left?.n ?? 0 };
}
