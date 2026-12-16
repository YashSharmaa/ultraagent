/**
 * "Forget my bookings" on the two ledgers (C2-4, decision CRT4): every booking record of theirs
 * (tables, flights, stays and tickets, and their orders only when they named orders), its attempts,
 * every appointment of theirs, and each one's reminders still to come, in one transaction. Only
 * the records go: a booking at a place stands, and a payment under it stays on the payment book.
 * The caller has already held the ask to their own words (`ledgersNamed`).
 */
import { and, eq, inArray, isNull, like, or } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { isOrderVertical } from "@core/bookings/model";
import type { BookingVertical } from "@core/bookings/model";
import type { LedgersNamed } from "@core/bookings/forgetting";
import { appointmentRecords } from "../schema/appointments";
import {
  bookingAttempts,
  bookingRecords,
  travelBookings,
} from "../schema/bookings";
import { travelOffers } from "../schema/travel-offers";
import { scheduledAgentJobs } from "../schema/schedules";
import type { AuditDatabase } from "./audit/ledger";

/**
 * The marks a booking's reminder carries, as `bookingReminders` sets them: the record's id first,
 * then `|` (tickets, appointments, trips) or `:` (a table's, `core/bookings/reminders.ts`). Before
 * round 3b only `|` was matched, so a forget left a table's reminders to come (WTP10).
 */
const escaped = (id: string) =>
  id.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
const reminderPrefixes = (id: string) => [
  `booking-reminder ${escaped(id)}|%`,
  `booking-reminder ${escaped(id)}:%`,
];

export async function forgetBookingLedgers<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    /** Where their reminders are kept. */
    readonly workspaceId: string;
    readonly named: LedgersNamed;
  }
) {
  const { named } = input;
  return database.transaction(async (transaction) => {
    const records = await transaction
      .select({ id: bookingRecords.id, vertical: bookingRecords.vertical })
      .from(bookingRecords)
      .where(eq(bookingRecords.userId, input.userId));
    const bookings = records
      .filter(({ vertical }) =>
        // SAFETY: the column's check constraint holds it to the verticals.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Checked by the database.
        isOrderVertical(vertical as BookingVertical)
          ? named.orders
          : named.bookings
      )
      .map(({ id }) => id);
    const appointments = named.appointments
      ? (
          await transaction
            .select({ id: appointmentRecords.id })
            .from(appointmentRecords)
            .where(eq(appointmentRecords.userId, input.userId))
        ).map(({ id }) => id)
      : [];
    if (bookings.length > 0) {
      // Their attempts go with them by cascade; one never tied to a record goes too.
      await transaction
        .delete(bookingRecords)
        .where(inArray(bookingRecords.id, bookings));
    }
    if (named.bookings) {
      // A partner's own travel orders, and what the conversation kept to book them (WTP1): the
      // order at the airline or hotel stands, and our copy of it goes with the record.
      await transaction
        .delete(travelBookings)
        .where(eq(travelBookings.userId, input.userId));
      await transaction
        .delete(travelOffers)
        .where(eq(travelOffers.userId, input.userId));
      await transaction
        .delete(bookingAttempts)
        .where(
          and(
            eq(bookingAttempts.userId, input.userId),
            isNull(bookingAttempts.recordId)
          )
        );
    }
    if (appointments.length > 0) {
      await transaction
        .delete(appointmentRecords)
        .where(inArray(appointmentRecords.id, appointments));
    }
    const ids = [...bookings, ...appointments];
    const reminders =
      ids.length === 0
        ? []
        : await transaction
            .update(scheduledAgentJobs)
            .set({ status: "deleted", updatedAt: new Date() })
            .where(
              and(
                eq(scheduledAgentJobs.workspaceId, input.workspaceId),
                or(
                  eq(scheduledAgentJobs.status, "active"),
                  eq(scheduledAgentJobs.status, "paused")
                ),
                or(
                  ...ids.flatMap((id) =>
                    reminderPrefixes(id).map((prefix) =>
                      like(scheduledAgentJobs.prompt, prefix)
                    )
                  )
                )
              )
            )
            .returning({ id: scheduledAgentJobs.id });
    return {
      bookings: bookings.length,
      appointments: appointments.length,
      reminders: reminders.length,
    };
  });
}
