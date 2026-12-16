/**
 * Finishing on real sites, and the money last mile (wave 7, 7D; decisions FN5 and FN6). One
 * table: the UPI payments we hand to a person's own UPI app through our https page, `/pay/<token>`,
 * because a chat button cannot carry `upi://`. Only a hash of the token is kept. A row says who is
 * paid what and where the details came from, and nothing is ever paid from here: the person
 * approves it in their own app with their own PIN. Rows go with the conversation, expire in a day,
 * and are in the person's export.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** Where a payment's details came from: the store's own payment page, or the person's own words. */
export const payLinkSources = ["store_page", "their_words"] as const;

export const payLinks = pgTable(
  "pay_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tokenHash: text("token_hash").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    payeeAddress: text("payee_address").notNull(),
    payeeName: text("payee_name").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    note: text("note"),
    reference: text("reference"),
    source: text("source", { enum: payLinkSources }).notNull(),
    // The store's host, for a payment read off its own page.
    site: text("site"),
    createdAt: instant("created_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
    openedAt: instant("opened_at"),
  },
  (table) => [
    uniqueIndex("pay_links_token_hash_idx").on(table.tokenHash),
    index("pay_links_user_idx").on(table.userId, table.createdAt),
    index("pay_links_expires_idx").on(table.expiresAt),
    check("pay_links_amount_check", sql`${table.amountMinor} > 0`),
    check(
      "pay_links_source_check",
      sql`${table.source} IN ('store_page', 'their_words')`
    ),
  ]
);
