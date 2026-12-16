/**
 * The presence store (wave 8, 8F from 8E; decisions LOC1 to LOC5), built on 6B's live locations
 * (F-1, LM8). One row a person holds the newest point of a live share from their own direct chat,
 * written over by each move and deleted once the share ends: the latest point only. A day of
 * history is kept only for someone who turned it on, a point every few minutes, each gone after 24
 * hours; a pin they gave for where they parked is kept 24 hours as well. Their choice about history
 * is its own row.
 *
 * How each is forgotten, exported and kept (rule 8): every row goes with the person (a cascading
 * key) and with "forget my location" or "location history off"; "delete everything" takes it with
 * them; an export carries the point, the pins and the history (`presenceForExport`); and the sweep
 * deletes what has run out (`purgePresence`). `tests/rights/coverage.test.ts` names them.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** Where they are now, while a live share runs. One a person. */
export const presencePoints = pgTable(
  "presence_points",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The direct chat the share is in, and the message that is the share. */
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    providerMessageId: text("provider_message_id").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    /** When the move that said so was made. */
    at: instant("at").notNull(),
    /** When the share ends. Past it the row goes. */
    until: instant("until").notNull(),
    moves: integer("moves").notNull().default(0),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [index("presence_points_until_idx").on(table.until)]
);

export const presenceHistoryKinds = ["move", "parked"] as const;

/** A point kept for a day: one they turned history on for, or where they parked. */
export const presenceHistory = pgTable(
  "presence_history",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: presenceHistoryKinds }).notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    at: instant("at").notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    check(
      "presence_history_kind_check",
      sql`${table.kind} IN ('move', 'parked')`
    ),
    index("presence_history_user_idx").on(table.userId, table.kind, table.at),
    index("presence_history_expires_idx").on(table.expiresAt),
  ]
);

/**
 * Their say on keeping a day of history (LOC2), off until they turn it on. And "remember where I
 * parked" with no pin yet: the pin they send next, within a few minutes, is where they parked.
 */
export const presenceSettings = pgTable("presence_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  history: boolean("history").notNull().default(false),
  /** Until when their next location is the parking pin they were asked for. */
  pinAwaitedUntil: instant("pin_awaited_until"),
  changedAt: instant("changed_at").defaultNow().notNull(),
});
