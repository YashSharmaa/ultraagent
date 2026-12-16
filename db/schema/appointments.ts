/**
 * An appointment's record after the person's yes (field round 2, builder C2, decision TAT3): the
 * place, the service, the time, the provider's code, its policy and how to change it, and of the
 * person only their account id. Never a date of birth, an insurance number or a reason for a
 * health visit: those went to the provider once and are not kept (APT4, MKV2).
 *
 * How it is forgotten: it goes with the person's account by cascade ("delete everything"), and a
 * disconnect or "forget my bookings" calls the ledger's `forget`. It is a record of a yes that may
 * have made a promise or cost a fee, so a forget of words leaves it, as `booking_records` is left.
 * The round's one migration is the integrator's (field round 2).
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
import type { AppointmentRecord } from "@core/appointments/record";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const appointmentRecords = pgTable(
  "appointment_records",
  {
    id: text("id").primaryKey(),
    /** The record's owner: their account id, a reference and never a number or a name. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    status: text("status").notNull(),
    /** The place's local start, YYYY-MM-DDTHH:MM, for "my appointments" in order. */
    startsLocal: text("starts_local").notNull(),
    /** The whole record, read back through its shape every time. */
    body: jsonb("body").$type<AppointmentRecord>().notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("appointment_records_user_idx").on(table.userId, table.startsLocal),
    check(
      "appointment_records_status_check",
      sql`${table.status} IN ('confirmed', 'unclear', 'cancelled')`
    ),
    check(
      "appointment_records_category_check",
      sql`${table.category} IN ('health', 'beauty', 'wellness', 'home')`
    ),
  ]
);
