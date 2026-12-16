/**
 * The typed health question's mark on each memory document (MEM-HEALTH-TYPED, TQ3 and TQ9; F97,
 * decision RTP6). Before the typed question (v0.14.4, 2026-11-13), a line was read for health by
 * the list alone; since then the gate reads every new line with the typed question too. A
 * document's mark says where that line falls: every line numbered below `typed_from` was kept
 * before, so only the list read it, and the shadow reading over those older lines (the list's
 * recall, counted as `memory.health`) starts there. A document with no mark has no older lines:
 * every line in it was kept under the typed question.
 *
 * The round's migration writes every existing document's mark (`healthMarkBackfill` in
 * `db/services/health-marks.ts`), from the highest number the document has given a line, so every
 * older line is marked; a document written between the typed question and the migration is
 * marked too, which only means its lines are read again, the safe side.
 *
 * It holds no words: two line numbers and a time. It goes with its document (a cascading key), so
 * a forget, an erasure or a disconnect that takes the document takes the mark.
 */
import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { memoryDocuments } from "./messaging";

export const memoryHealthMarks = pgTable("memory_health_marks", {
  key: text("key")
    .primaryKey()
    .references(() => memoryDocuments.key, { onDelete: "cascade" }),
  /** Lines numbered below this were kept before the typed health question: the list alone read them. */
  typedFrom: integer("typed_from").notNull(),
  /** The older lines the shadow reading has read, those numbered below this; null before it starts. */
  shadowReadTo: integer("shadow_read_to"),
  markedAt: timestamp("marked_at", {
    mode: "date",
    precision: 3,
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
});
