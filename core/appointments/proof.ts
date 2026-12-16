/**
 * Positive proof that an appointment exists as asked, before anything is called booked, moved or
 * cancelled (decision APT6), on round 2's proof rules (`core/bookings/proof.ts`, BKR3): the
 * provider's own confirmation code beside the day and the time that were asked, and, from an
 * interface, the same place, service and practitioner. An appointment has no party to read back,
 * so a page proof needs the place's name instead. Fail closed: anything missing is `unproved`. Pure.
 */
import type { AppointmentBooking } from "../ports/booking/appointments";
import type { Mismatch, PageProofRules, Proof } from "../bookings/proof";
import { plausibleCode } from "../bookings/proof";
import { datesIn, saysNotBooked, timesIn } from "../bookings/reading";

export interface AppointmentAsk {
  readonly locationId: string;
  readonly serviceId?: string | undefined;
  readonly staffId?: string | undefined;
  /** Local, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  /** The place's name as the person was shown it, for a page proof. */
  readonly placeName: string;
}

const dayOf = (local: string) => local.slice(0, 10);

/**
 * A provider's own record id, as its interface returns it: opaque, up to 64 characters, with a
 * digit. Wider than a printed code (a UUID is 36), since it comes from the record itself.
 */
export function partnerCode(code: string | undefined): code is string {
  return (
    code !== undefined &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{2,62}[A-Za-z0-9]$/u.test(code) &&
    /\d/u.test(code)
  );
}
const clockOf = (local: string) => local.slice(11, 16);

/** What a provider's own answer proves about a booking or a move. */
export function proofOfAppointment(
  ask: AppointmentAsk,
  booking: AppointmentBooking
): Proof {
  if (booking.status === "refused")
    return { kind: "refuted", reason: "refused" };
  if (booking.status === "cancelled") {
    return { kind: "refuted", reason: "cancelled" };
  }
  if (booking.status === "pending")
    return { kind: "unproved", reason: "pending" };
  if (!partnerCode(booking.confirmationCode)) {
    return { kind: "unproved", reason: "no_code" };
  }
  const differs: Mismatch[] = [];
  if (dayOf(booking.at) !== dayOf(ask.at)) differs.push("day");
  if (clockOf(booking.at) !== clockOf(ask.at)) differs.push("time");
  if (
    booking.locationId !== ask.locationId ||
    (ask.serviceId !== undefined && booking.serviceId !== ask.serviceId) ||
    (ask.staffId !== undefined && booking.staffId !== ask.staffId)
  ) {
    differs.push("venue");
  }
  return differs.length === 0
    ? { kind: "proved", code: booking.confirmationCode }
    : {
        kind: "mismatch",
        code: booking.confirmationCode,
        differs,
        shows: { at: booking.at },
      };
}

/** What a provider's own answer proves about a cancel: the same record, now cancelled. */
export function proofOfAppointmentCancel(
  before: AppointmentBooking,
  after: AppointmentBooking
): Proof {
  if (after.bookingId !== before.bookingId) {
    return { kind: "unproved", reason: "other_booking" };
  }
  return after.status === "cancelled"
    ? { kind: "proved", code: before.confirmationCode }
    : { kind: "unproved", reason: `still_${after.status}` };
}

/**
 * What a confirmation page proves: the code, words that say it is done, the day, the time and the
 * place's name all on it. A page that names another day or time and not the asked one is a mismatch.
 */
export function proofOfAppointmentPage(
  ask: AppointmentAsk,
  text: string,
  rules: PageProofRules
): Proof {
  if (saysNotBooked(text) && !rules.done.test(text)) {
    return { kind: "refuted", reason: "page_says_not_booked" };
  }
  const code = rules.code.exec(text)?.[1];
  if (!plausibleCode(code)) return { kind: "unproved", reason: "no_code" };
  if (!rules.done.test(text)) return { kind: "unproved", reason: "not_done" };
  const dates = datesIn(text, Number(ask.at.slice(0, 4)));
  const times = timesIn(text);
  const differs: Mismatch[] = [];
  let shownAt: string | undefined;
  if (!dates.has(dayOf(ask.at))) {
    if (dates.size === 0) return { kind: "unproved", reason: "no_day" };
    differs.push("day");
  }
  if (!times.has(clockOf(ask.at))) {
    if (times.size === 0) return { kind: "unproved", reason: "no_time" };
    differs.push("time");
    const [first] = times;
    const [firstDay] = dates;
    if (first !== undefined) shownAt = `${firstDay ?? dayOf(ask.at)}T${first}`;
  }
  if (!text.toLowerCase().includes(ask.placeName.toLowerCase())) {
    differs.push("venue");
  }
  return differs.length === 0
    ? { kind: "proved", code }
    : {
        kind: "mismatch",
        code,
        differs,
        shows: shownAt === undefined ? {} : { at: shownAt },
      };
}
