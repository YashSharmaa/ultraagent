/**
 * Tock (decision BKR1). Tock's partner interface cannot create, change or cancel a reservation:
 * those stay in Tock's own dashboard and site. What it gives an approved partner on its Premium
 * plans is the reservation itself, through a twice-daily export and a real-time webhook, in the
 * Reservation model it publishes. So this adapter books nothing: a search hands the person Tock's
 * own page for the place, and `reservationFromTock` reads a webhook's reservation into the
 * lifecycle's shape, so a booking the person made on Tock is proved and remembered once Tock sends
 * it (integration request BK-5). The webhook is OFF until the founders sign with Tock and add
 * `TOCK_WEBHOOK_SECRET`.
 */
import { z } from "zod";
import { PortUnsupportedError } from "@core/ports/common";
import type { Offer } from "@core/ports/booking/offers";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";
import type {
  BookingPartnerPort,
  PartnerBooking,
} from "@core/ports/booking-partner";

/** The fields of Tock's published Reservation model (version 2.7) that a booking needs. */
const tockReservation = z.looseObject({
  id: z.union([z.string(), z.number()]).transform(String),
  confirmationCode: z.string().optional(),
  dateTime: z.string(),
  partySize: z.number().int(),
  isCancelled: z.boolean().optional(),
  partyState: z.string().optional(),
  business: z
    .looseObject({
      id: z.union([z.string(), z.number()]).transform(String),
      timeZone: z.string().optional(),
      domainName: z.string().optional(),
    })
    .optional(),
  totalPriceCents: z.number().optional(),
  amountDueCents: z.number().optional(),
});

/** A wall time in a zone, YYYY-MM-DDTHH:MM, from an ISO moment or a wall time already. */
function wallTime(value: string, zone: string | undefined) {
  if (zone === undefined || !/[zZ]|[+-]\d{2}:?\d{2}$/u.test(value))
    return value.slice(0, 16);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(Date.parse(value))
      .map((part) => [part.type, part.value])
  );
  return `${String(parts.year)}-${String(parts.month)}-${String(parts.day)}T${String(parts.hour)}:${String(parts.minute)}`;
}

/** Tock's reservation, as its webhook's body is read at the route (BK-5). */
export const tockReservationSchema = tockReservation;

/** A reservation Tock sent, in the lifecycle's shape. */
export function reservationFromTock(
  one: z.infer<typeof tockReservation>
): PartnerBooking {
  const cancelled = one.isCancelled === true || one.partyState === "CANCELLED";
  return {
    bookingId: one.id,
    confirmationCode: one.confirmationCode ?? one.id,
    venueId: one.business?.id ?? "",
    at: wallTime(one.dateTime, one.business?.timeZone),
    partySize: one.partySize,
    status: cancelled ? "cancelled" : "confirmed",
    policy: one.totalPriceCents
      ? {
          deposit: { amountMinor: one.totalPriceCents, currency: "USD" },
          terms: "Prepaid on Tock",
        }
      : {},
  };
}

function tockLink(query: TableQuery) {
  const url = new URL("https://www.exploretock.com/search");
  url.searchParams.set(
    "query",
    [query.name, query.near].filter(Boolean).join(" ")
  );
  url.searchParams.set("date", query.at.slice(0, 10));
  url.searchParams.set("size", String(query.partySize));
  url.searchParams.set("time", query.at.slice(11, 16));
  return url.href;
}

export type TockPort = ReservationsPort & {
  readonly partner: BookingPartnerPort;
};

const none = (what: string) => () =>
  Promise.reject(new PortUnsupportedError("tock-api", what));

export function createTockPort(): TockPort {
  const partner: BookingPartnerPort = {
    partner: "tock-api",
    supplier: "Tock",
    can: {
      availability: false,
      book: false,
      change: false,
      cancel: false,
      lookup: false,
      idempotentBook: false,
    },
    availability: none("availability"),
    book: none("booking"),
    lookup: none("a read by id"),
    change: none("a change"),
    cancel: none("a cancel"),
  };
  return {
    books: false,
    partner,
    search: (query) => {
      const offer: Offer = {
        id: tockLink(query),
        vertical: "table",
        title: query.name,
        supplier: "Tock",
        startsAt: query.at,
        link: tockLink(query),
        completion: "link",
      };
      return Promise.resolve({
        offers: [offer],
        partial: false,
        attributions: [],
      });
    },
    book: none("booking"),
  };
}
