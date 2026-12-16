/**
 * Memory search's vectors (MS; decisions MX1 to MX12, WMS1 to WMS3): one row a wording of a line in
 * a person's memory document, made on this machine by the local embedder. Derived data only: the
 * document is the source, and a search uses a vector only while its wording is still in it (MX8).
 *
 * A row is keyed by its document's key (a digest nobody can work back from, never an id in clear)
 * and cascades with it, so an erasure, a disconnect or a replayed erasure that takes the document
 * takes its vectors in the same statement. A forget of some lines removes their wordings' rows as
 * the forget writes the document (`sweepMemoryVectors`), and proves it with a count of zero.
 *
 * No pgvector: a document is at most 4,000 characters (MEM-CAP), about 25 to 60 wordings, so a
 * search reads one person's rows and compares them in process.
 */
import { date, pgTable, primaryKey, real, text } from "drizzle-orm/pg-core";
import { memoryDocuments } from "./messaging";

export const memoryVectors = pgTable(
  "memory_vectors",
  {
    /** The memory document's key: whose it is, as a digest. */
    subjectRef: text("subject_ref")
      .notNull()
      .references(() => memoryDocuments.key, { onDelete: "cascade" }),
    /** `wordingKey` of the wording, 16 hex. Names a wording, never a person. */
    wordingKey: text("wording_key").notNull(),
    /** The embedder that made it: a vector is only compared with its own model's. */
    model: text("model").notNull(),
    vector: real("vector").array().notNull(),
    /** The day this wording was first indexed. */
    firstSeen: date("first_seen", { mode: "string" }).notNull(),
    /** Set by the supersede check: the first day a later line replaced it. */
    endedOn: date("ended_on", { mode: "string" }),
    /** The wording key of the line that replaced it. */
    endedBy: text("ended_by"),
  },
  // The key leads with the document, so one person's rows are one range of it.
  (table) => [
    primaryKey({ columns: [table.subjectRef, table.model, table.wordingKey] }),
  ]
);
