/**
 * What someone bought or booked through a rail, and the limits they set on spending. A row binds
 * the store's origin, the amount, the currency and the hash of the exact yes it came from, and it
 * holds the store's or rail's own receipt once there is one. Never a card, a token or a key: a
 * rail's credential lives for one call and goes nowhere. Rows go with the person's account.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { FeeLine } from "@core/ports/booking/offers";
import type { PurchaseItem } from "@core/ports/payments";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const purchaseStatuses = [
  // Asked and agreed in chat.
  "approved",
  // One call took it from approved and is handing it to the rail. No other call starts it again.
  "starting",
  // Their wallet is asking them itself.
  "awaiting_wallet",
  // A link to pay on their own device went to them. Nothing is known to be paid.
  "handed_off",
  // Placed on the store's own site by the browser after their yes, and confirmed on its page: paid
  // there, on delivery or on their phone, never by a rail from here (decision FN7).
  "placed",
  "paid",
  "booked",
  "held",
  "failed",
  "denied",
  "expired",
  "cancelled",
  "return_requested",
] as const;
export type PurchaseStatus = (typeof purchaseStatuses)[number];

const listed = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

export const purchases = pgTable(
  "purchases",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    kind: text("kind").$type<"purchase" | "booking">().notNull(),
    /** The rail's adapter id, and the mode it declares. */
    rail: text("rail").notNull(),
    mode: text("mode").notNull(),
    merchantOrigin: text("merchant_origin").notNull(),
    merchantName: text("merchant_name").notNull(),
    items: jsonb("items").$type<readonly PurchaseItem[]>().notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    approvalHash: text("approval_hash").notNull(),
    status: text("status").$type<PurchaseStatus>().notNull(),
    /** The rail's own id for this attempt, such as a spend request or an offer. */
    railRef: text("rail_ref"),
    /** From the receipt. */
    orderId: text("order_id"),
    reference: text("reference"),
    orderUrl: text("order_url"),
    returnsUrl: text("returns_url"),
    /** For a hold, when it lapses. */
    payBy: instant("pay_by"),
    /**
     * What the yes covered beyond the price, for the order confirmation and the export: the
     * mandatory fees in the total, the refund terms as shown, the last moment to cancel for a
     * refund, and how to reach the seller. No new retention floor: they go with the row.
     */
    fees: jsonb("fees").$type<readonly FeeLine[]>().notNull().default([]),
    refundTerms: text("refund_terms"),
    cancelBy: instant("cancel_by"),
    merchantContact: text("merchant_contact"),
    /** Who is buying, for a store their wallet pays: given to it at checkout and never before. */
    buyer: jsonb("buyer").$type<{
      readonly name: string;
      readonly email: string;
      readonly address?: string | undefined;
    }>(),
    travelKind: text("travel_kind").$type<"flight" | "stay">(),
    travelFrom: date("travel_from"),
    travelTo: date("travel_to"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("purchases_user_approval_hash_idx").on(
      table.userId,
      table.approvalHash
    ),
    index("purchases_user_created_idx").on(table.userId, table.createdAt),
    check(
      "purchases_status_check",
      sql`${table.status} IN (${listed(purchaseStatuses)})`
    ),
    check(
      "purchases_kind_check",
      sql`${table.kind} IN ('purchase', 'booking')`
    ),
    check("purchases_amount_check", sql`${table.amountMinor} >= 0`),
    check("purchases_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ]
);

/** What a person set. A limit only ever stops a spend: none of them approves one. */
export const spendLimits = pgTable(
  "spend_limits",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    currency: text("currency").notNull(),
    perPurchaseMinor: bigint("per_purchase_minor", { mode: "number" }),
    dailyMinor: bigint("daily_minor", { mode: "number" }),
    thirtyDayMinor: bigint("thirty_day_minor", { mode: "number" }),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("spend_limits_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ]
);
