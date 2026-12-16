/**
 * What a conversation carries from a partner's search to the person's yes (round 3b, W5; decision
 * WTP1): each partner offer it was shown, each ask a question was built from, and the conversation
 * each booking's reminders live in (`core/travel-partners/offers.ts`). The body is sealed under
 * the deployment's key and bound to the row's id, since an offer's or a quote's partner handle
 * can hold a token-bearing link.
 *
 * How each is forgotten: rows go with the person's account by cascade ("delete everything"), a
 * disconnect or "forget my bookings" calls the store's `forget`, and every row lapses at
 * `expires_at` (an offer within two hours, an ask with its yes, a trip a day after it ends), which
 * the hold sweep deletes. Nothing here is a record of a yes: the booking itself is in
 * `travel_bookings`.
 */
import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const travelOffers = pgTable(
  "travel_offers",
  {
    /** `offer:<conversation>:<offer id>`, `ask:<conversation>:<call id>` or `trip:<booking id>`. */
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    conversationId: text("conversation_id").notNull(),
    sealedBody: text("sealed_body").notNull(),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("travel_offers_user_idx").on(table.userId),
    index("travel_offers_expires_idx").on(table.expiresAt),
  ]
);
