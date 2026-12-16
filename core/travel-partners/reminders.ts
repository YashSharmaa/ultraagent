/**
 * The reminders a travel booking earns, planned from its record: a hold about to lapse, free
 * cancellation about to end, and the day before it starts. Each one is a moment and words; the
 * schedules port sends them. Nothing in the past, and nothing for a
 * booking that is no longer theirs. Pure.
 */
import { momentText } from "../commerce/confirmation";
import type { TravelBooking } from "./record";
import { wordsFor } from "./words";

export interface TravelReminder {
  readonly bookingId: string;
  readonly kind: "hold_lapses" | "free_cancel_ends" | "trip_starts";
  /** ISO 8601, UTC. */
  readonly at: string;
  readonly text: string;
}

const hour = 3_600_000;

function before(moment: string | undefined, leadMs: number) {
  if (moment === undefined) return undefined;
  const at = Date.parse(moment);
  return Number.isNaN(at) ? undefined : at - leadMs;
}

export function remindersFor(
  booking: TravelBooking,
  now: number
): readonly TravelReminder[] {
  if (booking.status !== "held" && booking.status !== "confirmed") return [];
  const reference = booking.reference ?? "";
  const plans: (TravelReminder | undefined)[] = [];
  const plan = (
    kind: TravelReminder["kind"],
    at: number | undefined,
    text: string
  ) => {
    if (at === undefined || at <= now) return;
    plans.push({
      bookingId: booking.id,
      kind,
      at: new Date(at).toISOString(),
      text,
    });
  };
  if (booking.status === "held" && booking.payBy !== undefined) {
    const lapses = Date.parse(booking.payBy);
    // Two hours ahead, or halfway there when the hold is shorter than that.
    const lead = Math.min(2 * hour, Math.max(0, (lapses - now) / 2));
    plan(
      "hold_lapses",
      before(booking.payBy, lead),
      wordsFor("remindHold", {
        title: booking.title,
        reference,
        when: momentText(booking.payBy),
      })
    );
  }
  const freeUntil =
    booking.rules.refund.allowed === true
      ? booking.rules.freeCancelUntil
      : undefined;
  if (booking.status === "confirmed" && freeUntil !== undefined) {
    plan(
      "free_cancel_ends",
      before(freeUntil, 24 * hour),
      wordsFor("remindFreeCancel", {
        title: booking.title,
        reference,
        when: momentText(freeUntil),
      })
    );
  }
  if (booking.status === "confirmed" && booking.startsAt !== undefined) {
    plan(
      "trip_starts",
      before(booking.startsAt, 24 * hour),
      wordsFor("remindTrip", {
        title: booking.title,
        reference,
        when: booking.startsAt.slice(0, 16).replace("T", " "),
      })
    );
  }
  return plans.filter((item): item is TravelReminder => item !== undefined);
}
