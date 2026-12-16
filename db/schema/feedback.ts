/**
 * Feedback from the chat (the founder's ask of 2026-11-26, decisions FBK1 to FBK18). A note is the
 * words a person said yes to, byte for byte, with what it is about and where it came from as codes:
 * no account, subject, chat, number, name or trace (FBK8). Of when, it keeps only the UTC day it
 * came in, and the database refuses any time of day on it (FBK18): an instant could be joined to the
 * sender's day mark below or to the ledger's approval rows, which keep theirs. Each was checked
 * twice for anything that points at a person before it was stored, and each is gone
 * `chatFeedback.keptDays` after its day (FBK9).
 *
 * `feedback_marks` holds what the limits count (FBK11): a keyed hash of a chat, for when it was last
 * offered one, or of a person's subject and the day, for how many they stored that day (whose
 * `last_at` is that day too, never an instant), and a number. No mark names a note, no note names a
 * mark, and every mark is gone two days after it was last touched.
 */
import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const chatFeedback = pgTable(
  "chat_feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The approved words, exactly as the person saw them under the question. */
    words: text("words").notNull(),
    /** `feedbackAreas` in `core/feedback/scrub.ts`. */
    area: text("area").notNull(),
    /** The release it was sent from, as `chatFeedback.release` names it. */
    release: text("release").notNull(),
    market: text("market").notNull(),
    /** The kind of channel (`telegram`, `imessage`, `whatsapp`), never a chat's id. */
    channel: text("channel").notNull(),
    /** The start of the UTC day it came in, never the time (FBK18). */
    createdAt: instant("created_at").notNull(),
    /** A whole UTC day too; the nightly retention job deletes it from here (FBK9). */
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    index("chat_feedback_created_idx").on(table.createdAt),
    index("chat_feedback_expires_idx").on(table.expiresAt),
    check(
      "chat_feedback_area_code",
      sql`${table.area} IN ('calendar', 'email', 'browsing', 'bookings', 'memory', 'other')`
    ),
    check(
      "chat_feedback_codes",
      sql`${table.release} ~ '^v[0-9]+(\\.[0-9]+){2}$' AND ${table.market} ~ '^[a-z][a-z0-9-]{1,30}$' AND ${table.channel} ~ '^[a-z][a-z0-9_]{1,30}$'`
    ),
    check(
      "chat_feedback_words_size",
      sql`char_length(${table.words}) BETWEEN 12 AND 480`
    ),
    check(
      "chat_feedback_whole_days",
      sql`${table.createdAt} = date_trunc('day', ${table.createdAt}, 'UTC') AND ${table.expiresAt} = date_trunc('day', ${table.expiresAt}, 'UTC')`
    ),
  ]
);

export const feedbackMarks = pgTable(
  "feedback_marks",
  {
    /** `offered` for a chat, `stored` for a person. */
    kind: text("kind").notNull(),
    /** A keyed hash of the chat, or of the day and the subject: never either one. */
    key: text("key").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull().default(1),
    lastAt: instant("last_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.key] }),
    index("feedback_marks_day_idx").on(table.day),
    check("feedback_marks_kind", sql`${table.kind} IN ('offered', 'stored')`),
    check("feedback_marks_key_hash", sql`${table.key} ~ '^[0-9a-f]{64}$'`),
    // A person's day count keeps its day, never the instant of their last note (FBK18).
    check(
      "feedback_marks_stored_day",
      sql`${table.kind} <> 'stored' OR ${table.lastAt} = date_trunc('day', ${table.lastAt}, 'UTC')`
    ),
  ]
);
