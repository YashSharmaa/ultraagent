/**
 * Orders the person follows from chat (field round 2, C3; PU-8; decisions AST3 and AST8): one row
 * per order, bought anywhere, holding only the order's facts as the store's own mail and our own
 * follow-ups showed them (`OrderRecord`), the ids of the mails they came from, how many times a
 * refund was chased, and when the next look is due. Never a name, address, phone, mail body or
 * link of theirs, apart from a Shopify order status page, which is the store's page for that one
 * order. Rows go with the person's account, with "forget" about the order or the store, with
 * forgetting everything, and when they disconnect the mailbox they came from.
 */
import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { LookFor } from "@core/commerce/after-sale/desk";
import type { OrderRecord } from "@core/commerce/after-sale/follow-ups";
import type { ParcelStage } from "@core/ports/parcels";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const followedOrders = pgTable(
  "followed_orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    /** Their chat the follow was asked in, where its updates go. Gone with it, the looks stay quiet. */
    conversationId: text("conversation_id"),
    /** The store's id in `core/commerce/after-sale/stores.ts`. */
    store: text("store").notNull(),
    /** US, AU or IN: which of the store's own sites it was bought on. */
    country: text("country").notNull(),
    orderId: text("order_id").notNull(),
    stage: text("stage").$type<OrderRecord["stage"]>().notNull(),
    record: jsonb("record").$type<OrderRecord>().notNull(),
    /** Where the facts came from: the store's own mails, by their ids in the person's mailbox. */
    mailIds: jsonb("mail_ids").$type<readonly string[]>().notNull().default([]),
    /** Which mailbox they came from, so disconnecting it takes them with it. */
    mailProvider: text("mail_provider").$type<"google" | "microsoft">(),
    chases: integer("chases").notNull().default(0),
    parcelStage: text("parcel_stage").$type<ParcelStage>(),
    estimate: date("estimate"),
    lookFor: text("look_for").$type<LookFor>(),
    nextLookAt: instant("next_look_at"),
    warrantyUntil: date("warranty_until"),
    /** A cancel or a return sent whose answer was lost: read back before it is sent again. */
    unclearAct: text("unclear_act").$type<"cancel" | "return">(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("followed_orders_user_store_order_idx").on(
      table.userId,
      table.store,
      table.orderId
    ),
    index("followed_orders_next_look_idx").on(table.nextLookAt),
    check(
      "followed_orders_country_check",
      sql`${table.country} IN ('US', 'AU', 'IN')`
    ),
    check(
      "followed_orders_look_check",
      sql`(${table.lookFor} IS NULL) = (${table.nextLookAt} IS NULL)`
    ),
  ]
);

export type FollowedOrderRow = typeof followedOrders.$inferSelect;
