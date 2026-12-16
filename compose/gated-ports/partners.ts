/**
 * Round two's partners, reached through the gate (decision R2X4): a restaurant partner's booking
 * interface (BKR1), a travel partner's orders (TV2-1) and a processor charging under a mandate
 * (PM7). A desk drives each of these through a whole life (find, book, read back, change, cancel,
 * pay), so it needs every adapter the market may use, not the first one: each comes from the
 * market's chain as it stands on this call, and every method is decided again on its own call,
 * pinned to that adapter, so a kill reaches a desk already holding the port. Nothing here can reach
 * an adapter outside the chain, and an empty chain is an empty list, never an error.
 */
import type { BookingPartnerPort } from "@core/ports/booking-partner";
import type { AppointmentPartnerPort } from "@core/ports/booking/appointments";
import { EmptyChainError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { isTravelPartner } from "@core/ports/travel-partner";
import type {
  FlightPartnerPort,
  StayPartnerPort,
  TravelPartnerPort,
} from "@core/ports/travel-partner";
import type { PortGate } from "../gate";

type PartnerPortId =
  | "reservations"
  | "flights"
  | "stays"
  | "mandate-payments"
  | "appointments";

async function seatsOf<P extends PartnerPortId>(
  gate: PortGate,
  port: P,
  ctl: Ctl
) {
  try {
    return await gate.seats(port, {}, ctl);
  } catch (cause) {
    if (cause instanceof EmptyChainError) return [];
    throw cause;
  }
}

/** One restaurant partner, each call decided again and pinned to it. */
function pinnedBookingPartner(
  gate: PortGate,
  adapter: string,
  partner: BookingPartnerPort
): BookingPartnerPort {
  const on = <T>(ctl: Ctl, work: (port: BookingPartnerPort) => Promise<T>) =>
    gate.pinned("reservations", adapter, {}, ctl, () => work(partner));
  return {
    partner: partner.partner,
    supplier: partner.supplier,
    can: partner.can,
    availability: (query, ctl) =>
      on(ctl, (port) => port.availability(query, ctl)),
    book: (request, ctl) => on(ctl, (port) => port.book(request, ctl)),
    lookup: (bookingId, venueId, ctl) =>
      on(ctl, (port) => port.lookup(bookingId, venueId, ctl)),
    change: (request, ctl) => on(ctl, (port) => port.change(request, ctl)),
    cancel: (request, ctl) => on(ctl, (port) => port.cancel(request, ctl)),
  };
}

/** One appointment provider, each call decided again and pinned to it (field round 2, TAT1). */
function pinnedAppointmentPartner(
  gate: PortGate,
  adapter: string,
  partner: AppointmentPartnerPort
): AppointmentPartnerPort {
  const on = <T>(ctl: Ctl, work: () => Promise<T>) =>
    gate.pinned("appointments", adapter, {}, ctl, work);
  return {
    partner: partner.partner,
    supplier: partner.supplier,
    can: partner.can,
    needs: partner.needs,
    availability: (query, ctl) =>
      on(ctl, () => partner.availability(query, ctl)),
    book: (request, ctl) => on(ctl, () => partner.book(request, ctl)),
    lookup: (bookingId, ctl) => on(ctl, () => partner.lookup(bookingId, ctl)),
    change: (request, ctl) => on(ctl, () => partner.change(request, ctl)),
    cancel: (request, ctl) => on(ctl, () => partner.cancel(request, ctl)),
  };
}

/** One travel partner, each call decided again and pinned to it. */
function pinnedTravelPartner<TQuery>(
  gate: PortGate,
  port: "flights" | "stays",
  adapter: string,
  partner: TravelPartnerPort<TQuery>
): TravelPartnerPort<TQuery> {
  const on = <T>(ctl: Ctl, work: () => Promise<T>) =>
    gate.pinned(port, adapter, {}, ctl, work);
  return {
    books: partner.books,
    partner: partner.partner,
    vertical: partner.vertical,
    mode: partner.mode,
    can: partner.can,
    search: (query, ctl) => on(ctl, () => partner.search(query, ctl)),
    book: (request, ctl) => on(ctl, () => partner.book(request, ctl)),
    quote: (offer, ctl) => on(ctl, () => partner.quote(offer, ctl)),
    place: (request, ctl) => on(ctl, () => partner.place(request, ctl)),
    payHold: (request, ctl) => on(ctl, () => partner.payHold(request, ctl)),
    retrieve: (order, ctl) => on(ctl, () => partner.retrieve(order, ctl)),
    quoteChange: (order, change, ctl) =>
      on(ctl, () => partner.quoteChange(order, change, ctl)),
    confirmChange: (request, ctl) =>
      on(ctl, () => partner.confirmChange(request, ctl)),
    quoteCancel: (order, ctl) => on(ctl, () => partner.quoteCancel(order, ctl)),
    confirmCancel: (quote, ctl) =>
      on(ctl, () => partner.confirmCancel(quote, ctl)),
  };
}

/** One processor, each call decided again and pinned to it. */
function pinnedMandatePayments(
  gate: PortGate,
  adapter: string,
  processor: MandatePaymentsPort
): MandatePaymentsPort {
  const on = <T>(ctl: Ctl, work: () => Promise<T>) =>
    gate.pinned("mandate-payments", adapter, {}, ctl, work);
  return {
    provider: processor.provider,
    currencies: processor.currencies,
    partnerPayouts: processor.partnerPayouts,
    startSetup: (request, ctl) =>
      on(ctl, () => processor.startSetup(request, ctl)),
    finishSetup: (setupRef, ctl) =>
      on(ctl, () => processor.finishSetup(setupRef, ctl)),
    charge: (request, ctl) => on(ctl, () => processor.charge(request, ctl)),
    findByKey: (lookup, ctl) => on(ctl, () => processor.findByKey(lookup, ctl)),
    status: (paymentId, ctl) => on(ctl, () => processor.status(paymentId, ctl)),
    refund: (request, ctl) => on(ctl, () => processor.refund(request, ctl)),
    // A stop only takes away, so it reaches the processor whatever the market now allows (cold
    // audit 116), as `release` closes what an adapter holds.
    cancelMandate: (token, ctl) =>
      gate.release("mandate-payments", adapter, ctl, () =>
        processor.cancelMandate(token, ctl)
      ),
  };
}

export function gatedPartnerPorts(gate: PortGate) {
  return {
    /** The restaurant partners this market may use now, best first (BK-6). */
    async reservationPartners(
      ctl: Ctl
    ): Promise<readonly BookingPartnerPort[]> {
      const seats = await seatsOf(gate, "reservations", ctl);
      return seats.flatMap((seat) => {
        const { partner } = seat.port();
        return partner
          ? [pinnedBookingPartner(gate, seat.adapter, partner)]
          : [];
      });
    },
    /** The appointment providers this market may use now, best first (AP-1, TAT1). */
    async appointmentPartners(
      ctl: Ctl
    ): Promise<readonly AppointmentPartnerPort[]> {
      const seats = await seatsOf(gate, "appointments", ctl);
      return seats.flatMap((seat) => {
        const { partner } = seat.port();
        return partner
          ? [pinnedAppointmentPartner(gate, seat.adapter, partner)]
          : [];
      });
    },
    /** The travel partners this market may use now, which only its switches list (TV2-1). */
    async travelPartners(ctl: Ctl): Promise<{
      readonly flights: readonly FlightPartnerPort[];
      readonly stays: readonly StayPartnerPort[];
    }> {
      const [flightSeats, staySeats] = await Promise.all([
        seatsOf(gate, "flights", ctl),
        seatsOf(gate, "stays", ctl),
      ]);
      return {
        flights: flightSeats.flatMap((seat) => {
          const instance = seat.port();
          return isTravelPartner<Parameters<FlightPartnerPort["search"]>[0]>(
            instance
          )
            ? [pinnedTravelPartner(gate, "flights", seat.adapter, instance)]
            : [];
        }),
        stays: staySeats.flatMap((seat) => {
          const instance = seat.port();
          return isTravelPartner<Parameters<StayPartnerPort["search"]>[0]>(
            instance
          )
            ? [pinnedTravelPartner(gate, "stays", seat.adapter, instance)]
            : [];
        }),
      };
    },
    /** The processors this market may charge through now, by the provider's own id (PY-3). */
    async mandatePayments(
      ctl: Ctl
    ): Promise<ReadonlyMap<string, MandatePaymentsPort>> {
      const seats = await seatsOf(gate, "mandate-payments", ctl);
      return new Map(
        seats.map((seat) => {
          const processor = seat.port();
          return [
            processor.provider,
            pinnedMandatePayments(gate, seat.adapter, processor),
          ] as const;
        })
      );
    },
  };
}
