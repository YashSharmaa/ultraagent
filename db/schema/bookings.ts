/**
 * A booking's whole life after the person's yes (round two; decisions BKR1 to BKR12, TV2-1 to
 * TV2-10, R2X6). A table, a flight or a stay is one `booking_records` row: what was asked, what the
 * proof said, how to change it, its receipts and its history as codes. An attempt is written under
 * the yes's own key before anything that could book is sent, so a retried call reads the booking
 * back instead of booking again (BKR6). A partner's own travel order is one `travel_bookings` row,
 * with the partner's handle for it sealed, since it can hold a token-bearing link or a pin code.
 *
 * How each is forgotten: all three go with the person's account by cascade ("delete everything"),
 * and a disconnect or "forget my bookings" calls the ledger's `forget`. Each is a record of a yes
 * that may have moved money or made a promise, so a forget of words leaves it, as `purchases` is
 * left (master plan rule 8).
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import type { BookingRecord } from "@core/bookings/model";
import type { TravelBooking } from "@core/travel-partners/record";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const bookingRecords = pgTable(
  "booking_records",
  {
    id: text("id").primaryKey(),
    /** The record's owner: their account id, a reference and never a number or a name. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    vertical: text("vertical").notNull(),
    status: text("status").notNull(),
    /** The venue's local start, YYYY-MM-DDTHH:MM, for "my bookings" in order. */
    startsLocal: text("starts_local").notNull(),
    /** The whole record, read back through its shape every time. */
    body: jsonb("body").$type<BookingRecord>().notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("booking_records_user_idx").on(table.userId, table.startsLocal),
    check(
      "booking_records_vertical_check",
      sql`${table.vertical} IN ('table', 'flight', 'stay', 'event', 'food', 'grocery', 'ride')`
    ),
  ]
);

export const bookingAttempts = pgTable(
  "booking_attempts",
  {
    /** The attempt's own key, which holds the yes; a partner only ever sees its hash (BKR6). */
    key: text("key").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    state: text("state").notNull(),
    recordId: text("record_id").references(() => bookingRecords.id, {
      onDelete: "cascade",
    }),
    at: instant("at").defaultNow().notNull(),
  },
  (table) => [
    index("booking_attempts_user_idx").on(table.userId),
    check(
      "booking_attempts_state_check",
      sql`${table.state} IN ('started', 'pressed', 'settled')`
    ),
  ]
);

export const travelBookings = pgTable(
  "travel_bookings",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    partner: text("partner").notNull(),
    status: text("status").notNull(),
    /**
     * The booking without its partner handle. The handle (a token-bearing link, Booking.com's pin
     * code) is in `sealed_handle`, sealed under the deployment's key and bound to this row's id.
     */
    body: jsonb("body").$type<TravelBooking>().notNull(),
    sealedHandle: text("sealed_handle"),
    /** Every yes this booking acted on, so the same yes never acts twice. */
    keys: text("keys")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("travel_bookings_user_idx").on(table.userId),
    index("travel_bookings_status_idx").on(table.status),
    index("travel_bookings_keys_idx").using("gin", table.keys),
  ]
);
