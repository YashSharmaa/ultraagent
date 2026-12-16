/**
 * Yelp's openings as table options, for a place another search found on Yelp (its business id or
 * alias as the place id). Booking is never done from this face: the booking lifecycle books
 * through `partner.ts` after the person's yes, with its proof. A place with no Yelp id gives no
 * options, and the chain moves on.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ReservationsPort } from "@core/ports/booking/verticals";
import { createYelpPartner } from "./partner";

export function createYelpReservationsPort(
  deps: AdapterDeps
): ReservationsPort {
  const partner = createYelpPartner(deps);
  return {
    books: false,
    // The partner face BK's lifecycle books through after a yes (RS-3), decided per call by the gate.
    partner,
    async search(query, ctl) {
      if (!query.placeId)
        return { offers: [], partial: false, attributions: [] };
      const slots = await partner.availability(
        {
          venueId: query.placeId,
          at: query.at,
          partySize: query.partySize,
          windowMinutes: 90,
        },
        ctl
      );
      const page = `https://www.yelp.com/reservations/${encodeURIComponent(query.placeId)}`;
      return {
        offers: slots.map((slot) => ({
          id: `${slot.venueId}@${slot.at}`,
          vertical: "table" as const,
          title: query.name,
          supplier: "Yelp",
          startsAt: slot.at,
          link: page,
          completion: "link" as const,
          terms: slot.policy.terms,
        })),
        partial: false,
        attributions: [{ text: "Yelp", url: "https://www.yelp.com/" }],
      };
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("yelp-reservations", "booking")),
  };
}
