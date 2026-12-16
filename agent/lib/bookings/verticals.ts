/**
 * The ticket and appointment desks as a turn holds them (field round 2, builder C2; decisions TAT1
 * to TAT6). One desk per call, built from what this market may use now: the appointment providers
 * its chain lists and the gate lets through, the database ledgers, and the person's own schedules
 * for reminders, through the same path a table's take (BK-3).
 *
 * The ticket desk gets no browser here (TAT4): browser execution belongs to the browser worker,
 * and the real-site rule refuses a final press on any real site (RV1), so every seller gets its
 * own page and why until a worker's hands are wired to it (integration request C2-6).
 */
import { AppointmentDesk } from "@core/appointments/desk";
import { TicketDesk } from "@core/tickets/desk";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { DbAppointmentLedger } from "@db/services/appointments";
import { DbBookingLedger } from "@db/services/bookings";
import { bookingReminders } from "@agent/lib/bookings/desk";
import { logFailure } from "@agent/lib/messaging/trace";
import type { scheduleOwner } from "@agent/lib/schedules/tools";
import type { turnStack } from "@agent/lib/turn-stack";

type TurnStack = Awaited<ReturnType<typeof turnStack>>;
type Owner = ReturnType<typeof scheduleOwner>;

/** Reminders through the schedules; one that could not be set never undoes what happened. */
function remindersOf(owner: Owner, market: string) {
  return async (change: Parameters<ReturnType<typeof bookingReminders>>[0]) => {
    await bookingReminders(
      owner,
      market
    )(change).catch((cause: unknown) => {
      logFailure("appointment or ticket reminders", cause);
    });
  };
}

/** The appointment desk for this call, with every provider the market may use now. */
export async function appointmentDeskFor(input: {
  readonly turn: TurnStack;
  readonly owner: Owner;
  readonly ctl: Ctl;
}) {
  const { turn, owner, ctl } = input;
  const partners = await turn.stack.appointmentPartners(ctl);
  return {
    partners,
    desk: new AppointmentDesk({
      ledger: new DbAppointmentLedger(db),
      partners,
      reminders: remindersOf(owner, turn.routing.market),
      now: Date.now,
    }),
  };
}

/**
 * Whether a browser drives a seller's checkout from here: not until a browser worker's
 * `ticket_checkout` gives the desk its hands and RV1 lets a final press through on a named seller
 * (C2-6). Until then every seller gets its own page and why, so `buy_tickets` is not offered
 * (TAT4, F2X3).
 */
export function ticketHandsHere(): boolean {
  return false;
}

/** The ticket desk for this call. No browser drives a seller's site from here (TAT4). */
export function ticketDeskFor(input: {
  readonly turn: TurnStack;
  readonly owner: Owner;
}) {
  return new TicketDesk({
    ledger: new DbBookingLedger(db),
    now: Date.now,
    newId: () => crypto.randomUUID(),
    reminders: remindersOf(input.owner, input.turn.routing.market),
    hands: undefined,
    details: {},
  });
}
