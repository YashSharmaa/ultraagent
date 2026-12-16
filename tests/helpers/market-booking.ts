/**
 * The booking record a market platform's test builds from a proved booking, so its reminder and
 * its receipt come from the booking lifecycle's own functions (round 2b, builder RS).
 */
import type { BookingRecord, BookingRoute } from "@core/bookings/model";
import type { BookingPolicy } from "@core/ports/booking-partner";

export function recordOf(input: {
  readonly via: string;
  readonly route: BookingRoute;
  readonly venueName: string;
  readonly timeZone: string;
  readonly at: string;
  readonly partySize: number;
  readonly code: string;
  readonly externalId?: string;
  readonly policy?: BookingPolicy;
  readonly link?: string;
  readonly changeInPlace: boolean;
}): BookingRecord {
  return {
    id: `rec-${input.via}`,
    ownerRef: "owner-ref-test",
    vertical: "table",
    venue: { name: input.venueName, timeZone: input.timeZone },
    at: input.at,
    partySize: input.partySize,
    status: "confirmed",
    route: input.route,
    via: input.via,
    externalId: input.externalId,
    confirmationCode: input.code,
    policy: input.policy ?? {},
    howToChange: {
      route: input.route,
      link: input.link,
      changeInPlace: input.changeInPlace,
    },
    receipts: [],
    history: [],
    createdAt: 0,
    updatedAt: 0,
  };
}

/** Noon UTC on 2026-11-20, well before every test booking in December. */
export const testNow = Date.parse("2026-11-20T12:00:00Z");
