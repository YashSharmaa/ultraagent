/**
 * The booking verticals. A search is a read, and the chain runs it on the first adapter the market
 * may use, so a direct interface comes ahead of a link and a key that is missing moves it on. A
 * booking is money or a promise, so its row goes on the ledger before the vendor hears of it, and
 * the vendor's receipt goes on after, with the amount in the erasable detail.
 */
import type { PortId } from "@core/control-plane/types";
import { PortUnsupportedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type {
  BookRequest,
  BookingPort,
  BookingReceipt,
} from "@core/ports/booking/offers";
import type {
  FlightsPort,
  PlacesPort,
  ReservationsPort,
  RidesPort,
  StaysPort,
  TicketsPort,
} from "@core/ports/booking/verticals";
import type { AppointmentQuery } from "@core/ports/booking/appointments";
import type { PortGate } from "../gate";

type BookingPortId =
  | "flights"
  | "stays"
  | "reservations"
  | "places"
  | "rides"
  | "tickets"
  | "appointments";

async function booked(
  gate: PortGate,
  port: PortId,
  request: BookRequest,
  ctl: Ctl,
  book: () => Promise<BookingReceipt>,
  adapter: string
) {
  const fields = {
    actor: { kind: "agent" as const },
    subject: ctl.correlationHash,
    market: ctl.market,
    adapter,
    effectClass: "irreversible" as const,
    traceId: ctl.trace?.traceId,
    policyVersion: await gate.policyVersion(),
    target: { kind: `booking.${port}`, id: request.idempotencyKey },
    detail: {
      amountMinor: request.approved.amountMinor,
      currency: request.approved.currency,
    },
  };
  await gate.ledger.require({
    ...fields,
    type: "purchase.intent_created",
    dedupeKey: `booking:intent:${request.idempotencyKey}`,
  });
  try {
    const receipt = await book();
    await gate.ledger.require({
      ...fields,
      type:
        receipt.status === "held" ? "purchase.submitted" : "purchase.confirmed",
      reasonCode:
        receipt.status === "held" ? "booking_held" : "booking_confirmed",
      detail: {
        amountMinor: receipt.total.amountMinor,
        currency: receipt.total.currency,
        payee: receipt.supplier.slice(0, 200),
      },
      dedupeKey: `booking:done:${request.idempotencyKey}`,
    });
    return receipt;
  } catch (error) {
    await gate.ledger.record({
      ...fields,
      type: "purchase.failed",
      reasonCode: "booking_failed",
      dedupeKey: `booking:failed:${request.idempotencyKey}`,
    });
    throw error;
  }
}

function vertical<TQuery>(
  gate: PortGate,
  port: BookingPortId
): BookingPort<TQuery> {
  return {
    books: true,
    search: (query, ctl) =>
      gate.call(port, {}, ctl, (instance, _adapter, watched) =>
        // SAFETY: each id names the port of its own vertical, so its query is this one.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One port map, six verticals.
        (instance as BookingPort<TQuery>).search(query, watched)
      ),
    book: (request, ctl) =>
      gate.call(port, {}, ctl, (instance, adapter, watched) => {
        // SAFETY: as above, each id names the port of its own vertical.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As above.
        const vendor = instance as BookingPort<TQuery>;
        // A link cannot book, so it is passed over before anything goes on the record.
        if (!vendor.books) {
          return Promise.reject(new PortUnsupportedError(adapter, "booking"));
        }
        return booked(
          gate,
          port,
          request,
          ctl,
          () => vendor.book(request, watched),
          adapter
        );
      }),
  };
}

export function gatedBookingPorts(gate: PortGate) {
  const flights: FlightsPort = vertical(gate, "flights");
  const stays: StaysPort = vertical(gate, "stays");
  const reservations: ReservationsPort = vertical(gate, "reservations");
  const places: PlacesPort = vertical(gate, "places");
  const rides: RidesPort = vertical(gate, "rides");
  const tickets: TicketsPort = vertical(gate, "tickets");
  // The search and the links only; a provider's own interface is `appointmentPartners` (AP-1).
  const appointments: BookingPort<AppointmentQuery> = vertical(
    gate,
    "appointments"
  );
  return { flights, stays, reservations, places, rides, tickets, appointments };
}
