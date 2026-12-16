/**
 * What the board and the undo keep (decisions BD1 and BD3), and nothing a person said: whether they
 * took their board down and when the morning's went, and that one send of theirs is waiting out its
 * undo window, and until when. Which topic holds an errand is on 7A's errand row (`thread_id`, BD5).
 * Each row goes with its conversation, and neither is anything to export.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** One a conversation: their choice about the board, and the day its morning edition went. */
export const boardStates = pgTable("board_states", {
  conversationId: uuid("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  /** They said "hide the board": nothing pins it again until they ask for it (BD1). */
  hidden: boolean("hidden").notNull().default(false),
  /** Their own date of the last morning board, "2026-11-10", so it goes once a day (BD2). */
  morningOn: text("morning_on"),
  updatedAt: instant("updated_at").defaultNow().notNull(),
});

export const sendHoldKinds = ["mail", "message"] as const;

/**
 * `holding` is inside its window. `undone` was taken back in time, and nothing went. `sending` has
 * left the window and is going, `sent` went, and `failed` was let go with nothing sent.
 */
export const sendHoldStatuses = [
  "holding",
  "undone",
  "sending",
  "sent",
  "failed",
] as const;

/**
 * A send of theirs waiting out its undo window (BD3): "Sending in 20 s." with [Undo]. The words and
 * who they are for stay with the call that holds them; this row only says it waits, and until when,
 * so a tap or a word on any replica can take it back. Kept a day at most.
 */
export const sendHolds = pgTable(
  "send_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: sendHoldKinds }).notNull(),
    status: text("status", { enum: sendHoldStatuses })
      .notNull()
      .default("holding"),
    /** The end of the window. Past it, an undo is too late. */
    until: instant("until").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("send_holds_kind_check", sql`${table.kind} IN ('mail', 'message')`),
    check(
      "send_holds_status_check",
      sql`${table.status} IN ('holding', 'undone', 'sending', 'sent', 'failed')`
    ),
    index("send_holds_open_idx")
      .on(table.conversationId, table.until)
      .where(sql`${table.status} = 'holding'`),
    index("send_holds_created_idx").on(table.createdAt),
  ]
);
