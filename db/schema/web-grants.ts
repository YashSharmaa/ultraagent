/**
 * One of the two ways a browser gets in (the other is /account/signin, web-sign-in.ts): someone
 * already proved who they are by writing from their own channel, so a turn mints one of these and
 * it goes to them there. Only a hash of the token is kept, it opens once, and it goes with their
 * account.
 */
import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const webGrants = pgTable(
  "web_grants",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Where it lands. Always a path of ours that a turn chose, and never from a request. */
    target: text("target").notNull(),
    expiresAt: instant("expires_at").notNull(),
    usedAt: instant("used_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("web_grants_expires_idx").on(table.expiresAt),
    check("web_grants_target_check", sql`${table.target} LIKE '/%'`),
  ]
);
