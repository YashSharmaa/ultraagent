/**
 * A travel booking as the shared booking record (`core/bookings/model.ts`, builder BK), so "my
 * bookings", "cancel my flight" and the receipts list read flights and stays beside tables from one
 * ledger (decision TV2-10). The travel record stays the source: this is a reading of it, written to
 * BK's ledger after every step. A hold is `pending` there, because it is not booked yet; a lapsed
 * hold is `failed` with the reason `hold_expired`. Pure.
 */
import type {
  BookingEvent,
  BookingEventKind,
  BookingRecord,
  BookingStatus,
  Receipt,
} from "../bookings/model";
import type { TravelBooking, TravelEvent, TravelStatus } from "./record";
import { cancelByOf, rulesText } from "./rules";

const statuses: Readonly<Record<TravelStatus, BookingStatus>> = {
  held: "pending",
  confirmed: "confirmed",
  unclear: "unclear",
  cancelled: "cancelled",
  expired: "failed",
  failed: "failed",
};

const events: Readonly<Record<TravelEvent["kind"], BookingEventKind>> = {
  asked: "asked",
  held: "pressed",
  booked: "pressed",
  paid: "pressed",
  proved: "proved",
  unproved: "unproved",
  refused: "failed",
  change_asked: "change_asked",
  changed: "changed",
  cancel_asked: "cancel_asked",
  cancelled: "cancelled",
  expired: "failed",
  read_back: "read_back",
};

function receiptOf(note: TravelBooking["receipts"][number]): Receipt {
  const kind: Receipt["kind"] =
    note.kind === "changed"
      ? "changed"
      : note.kind === "cancelled"
        ? "cancelled"
        : note.kind === "unclear"
          ? "failed"
          : "booked";
  return { kind, at: note.at, code: note.reference, lines: [note.text] };
}

function eventOf(event: TravelEvent): BookingEvent {
  return {
    kind: events[event.kind],
    at: event.at,
    reason:
      event.kind === "held"
        ? "held"
        : event.kind === "expired"
          ? "hold_expired"
          : event.reason,
  };
}

export function asBookingRecord(
  booking: TravelBooking,
  changeInPlace: boolean
): BookingRecord {
  return {
    id: booking.id,
    ownerRef: booking.ownerRef,
    vertical: booking.vertical,
    venue: { name: booking.title, timeZone: "UTC" },
    at: (booking.startsAt ?? "").slice(0, 16),
    partySize: booking.travellers,
    status: statuses[booking.status],
    route: "partner",
    via: booking.partner,
    externalId: booking.order?.orderId,
    confirmationCode: booking.reference,
    policy: {
      cancelBy: cancelByOf(booking.rules),
      changeBy:
        booking.rules.change.allowed === true
          ? booking.rules.change.until
          : undefined,
      terms: rulesText(booking.rules, booking.supplier),
    },
    howToChange: { route: "partner", changeInPlace },
    receipts: booking.receipts.map(receiptOf),
    history: booking.history.map(eventOf),
    createdAt: booking.createdAt,
    updatedAt: booking.updatedAt,
  };
}
