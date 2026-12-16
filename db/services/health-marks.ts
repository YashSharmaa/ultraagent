/**
 * The typed health question's mark per memory document (F97, decision RTP6; TQ3 and TQ9): the
 * backfill the round's migration runs, and the reads the shadow reading over older lines takes.
 * A line numbered below a document's `typed_from` was kept before the typed question, so only the
 * list read it for health; a document with no mark has no such lines.
 */
import { eq } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { memoryEntries } from "@core/rights/memory";
import { memoryHealthMarks } from "../schema/health-marks";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

/**
 * The statement the round's migration runs, once, after it makes the table: every document there
 * is gets its mark, one above the highest number it has ever given a line. That is the larger of
 * its header's `lastAllocatedIndex` (which a deleted line still counts) and its highest line
 * number, so no line older than the migration goes unmarked, whatever shape the document has. A
 * document already marked keeps its mark, so running it again changes nothing.
 */
export const healthMarkBackfill = `INSERT INTO "memory_health_marks" ("key", "typed_from")
SELECT "d"."key", GREATEST(
  COALESCE((substring("d"."content" from 'lastAllocatedIndex=([0-9]+)'))::integer + 1, 0),
  COALESCE((SELECT max(("m")[1]::integer) + 1 FROM regexp_matches("d"."content", '(?:^|\\n)([0-9]+): ', 'g') AS "m"), 0)
)
FROM "memory_documents" AS "d"
ON CONFLICT ("key") DO NOTHING;`;

/** A document's mark, or nothing: then every line in it was kept under the typed question. */
export async function healthMarkOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, key: string) {
  const [row] = await database
    .select({
      typedFrom: memoryHealthMarks.typedFrom,
      shadowReadTo: memoryHealthMarks.shadowReadTo,
    })
    .from(memoryHealthMarks)
    .where(eq(memoryHealthMarks.key, key))
    .limit(1);
  return row;
}

/**
 * The lines of a document the shadow reading still owes: those kept before the typed question
 * (below its mark) and not read yet (at or above `shadow_read_to`), by number, oldest first.
 * Without a mark, none.
 */
export function olderLinesUnread(
  content: string,
  mark:
    | { readonly typedFrom: number; readonly shadowReadTo: number | null }
    | undefined
) {
  if (mark === undefined) return [];
  const from = mark.shadowReadTo ?? 0;
  return memoryEntries(content)
    .filter((entry) => entry.index >= from && entry.index < mark.typedFrom)
    .map((entry) => ({ index: entry.index, text: entry.text }))
    .toSorted((one, other) => one.index - other.index);
}

/** The shadow reading has read every older line below `through`; it never moves back. */
export async function noteShadowRead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, key: string, through: number) {
  const mark = await healthMarkOf(database, key);
  if (mark === undefined) return false;
  const next = Math.min(
    mark.typedFrom,
    Math.max(mark.shadowReadTo ?? 0, through)
  );
  await database
    .update(memoryHealthMarks)
    .set({ shadowReadTo: next })
    .where(eq(memoryHealthMarks.key, key));
  return true;
}
