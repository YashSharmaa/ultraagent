/**
 * Who a person's agent has written to. A keyed hash of the address and a time, so the first
 * message to someone can say what this is and the next can leave it out.
 */
import { pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth";

export const thirdPartyContacts = pgTable(
  "third_party_contacts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    recipientHash: text("recipient_hash").notNull(),
    firstSentAt: timestamp("first_sent_at", {
      mode: "date",
      precision: 3,
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.recipientHash] })]
);
