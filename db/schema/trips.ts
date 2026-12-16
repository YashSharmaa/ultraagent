/**
 * The trip copilot's stores (wave 9, 9C; decisions TR1 to TR10). A trip is one row: its flights as
 * the ticket gave them (airports, designators, wall times, a booking reference, never a passenger,
 * a seat or a fare), what has been said and read of it, how often its status page is read, and the
 * group it is pinned in, if any. A receipt is one row of a trip's: three facts read off its picture
 * and the picture's made file.
 *
 * How each is forgotten (master plan rule 8, GAP-77):
 * - both go with their conversation, and so with their person ("delete everything");
 * - "forget X" deletes a trip whose title, airline, reference or airports name X, with its receipts
 *   and their pictures (`forgetInTrips`);
 * - the export carries every trip and receipt still kept (`tripsForExport`);
 * - retention takes a trip the market's message days after it ended (`purgeEndedTrips`), and its
 *   receipts with it; a receipt's picture is a made file, gone after its own 7 days.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { expenseCurrencies } from "@core/trips/expenses";
import { tripSources, tripStatuses } from "@core/trips/model";
import type { TripLeg, TripState } from "@core/trips/model";
import { madeFiles } from "./files";
import { groupChats } from "./groups";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const trips = pgTable(
  "trips",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Their own direct chat, where it is pinned and everything about it is said. */
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    subjectHash: text("subject_hash").notNull(),
    status: text("status", { enum: tripStatuses }).notNull().default("active"),
    source: text("source", { enum: tripSources }).notNull(),
    /**
     * Its flights, so the same flights make one trip from a forward, a file or their mail alike: a
     * hash of each leg's carrier, number and departure (`sourceKeyOf`). A later ticket for the same
     * booking that moves them takes this trip over, by its reference and a flight in common (FC11).
     * Never the words.
     */
    sourceKey: text("source_key").notNull(),
    /** Ours: "Trip to Melbourne". */
    title: text("title").notNull(),
    reference: text("reference"),
    airline: text("airline"),
    legs: jsonb("legs").$type<TripLeg[]>().notNull(),
    /** Their own zone when it was made, for an airport we do not know. */
    zone: text("zone").notNull(),
    /** The first flight's moment, and the last one's landing. */
    startsAt: instant("starts_at").notNull(),
    endsAt: instant("ends_at").notNull(),
    /** How often a status page is read on the day: hourly unless they said yes to faster (MN2). */
    everyMinutes: integer("every_minutes").notNull().default(60),
    fasterAgreed: boolean("faster_agreed").notNull().default(false),
    /** What has been said and read: `tripStateSchema`, read back through it every time. */
    state: jsonb("state")
      .$type<TripState>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** When the sweep next looks at it. */
    nextCheckAt: instant("next_check_at"),
    /** Whoever is looking at it now, so two replicas never say the same thing. */
    leaseUntil: instant("lease_until"),
    /** The group it is pinned in, on their yes, and the message there that is its itinerary. */
    groupId: uuid("group_id").references(() => groupChats.id, {
      onDelete: "set null",
    }),
    groupMessageId: text("group_message_id"),
    /** Someone new joined that group: its flights stay off there until the owner says (GR14). */
    groupHeldAt: instant("group_held_at"),
    endedAt: instant("ended_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("trips_source_uidx").on(table.userId, table.sourceKey),
    index("trips_conversation_idx").on(table.conversationId),
    index("trips_due_idx")
      .on(table.nextCheckAt)
      .where(sql`${table.status} IN ('active', 'offered')`),
    index("trips_group_idx").on(table.groupId),
    check(
      "trips_status_check",
      sql`${table.status} IN ('offered', 'active', 'paused', 'done', 'cancelled')`
    ),
    check(
      "trips_source_check",
      sql`${table.source} IN ('forward', 'file', 'mail')`
    ),
    check(
      "trips_title_check",
      sql`char_length(${table.title}) between 1 and 120`
    ),
    check(
      "trips_reference_check",
      sql`${table.reference} IS NULL OR char_length(${table.reference}) <= 12`
    ),
    // Hourly by default, faster only with their yes, never under a quarter of an hour (MN2).
    check("trips_every_check", sql`${table.everyMinutes} between 15 and 1440`),
    check(
      "trips_faster_check",
      sql`${table.everyMinutes} >= 60 OR ${table.fasterAgreed}`
    ),
  ]
);

/** One receipt of a trip's: what code read off it, and its picture. */
export const tripExpenses = pgTable(
  "trip_expenses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** The picture, kept as a made file of theirs for the album and the workbook. */
    madeFileId: uuid("made_file_id").references(() => madeFiles.id, {
      onDelete: "set null",
    }),
    merchant: text("merchant"),
    amountMinor: bigint("amount_minor", { mode: "number" }),
    currency: text("currency", { enum: expenseCurrencies }),
    /** The day printed on it, YYYY-MM-DD. */
    day: text("day"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("trip_expenses_trip_idx").on(table.tripId, table.createdAt),
    index("trip_expenses_conversation_idx").on(table.conversationId),
    check(
      "trip_expenses_amount_check",
      sql`(${table.amountMinor} IS NULL) = (${table.currency} IS NULL)`
    ),
    check(
      "trip_expenses_merchant_check",
      sql`${table.merchant} IS NULL OR char_length(${table.merchant}) <= 60`
    ),
  ]
);
