/**
 * How many times a door anyone can knock on was tried in a window, on any replica. A row holds
 * a count and a keyed hash of where the requests came from, and goes when its window has passed.
 */
import {
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const requestWindows = pgTable(
  "request_windows",
  {
    door: text("door").notNull(),
    source: text("source").notNull(),
    windowStart: timestamp("window_start", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    }).notNull(),
    used: integer("used").default(0).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.door, table.source, table.windowStart] }),
    index("request_windows_start_idx").on(table.door, table.windowStart),
  ]
);
