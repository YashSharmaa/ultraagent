/**
 * NowBookIt's availability as table options, for a venue whose NowBookIt venue id another search
 * found (the place id). Booking is never done from this face: the booking lifecycle books through
 * `partner.ts` after the person's yes, with its proof. A place with no NowBookIt id gives no
 * options, and the chain moves on.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ReservationsPort } from "@core/ports/booking/verticals";
import { createNowbookitPartner } from "./partner";

export function createNowbookitPort(deps: AdapterDeps): ReservationsPort {
  const partner = createNowbookitPartner(deps);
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
      return {
        offers: slots.map((slot) => ({
          id: `${slot.venueId}@${slot.at}@${slot.token ?? ""}`,
          vertical: "table" as const,
          title: query.name,
          supplier: "NowBookIt",
          startsAt: slot.at,
          completion: "link" as const,
          terms: slot.policy.deposit
            ? "a deposit is taken on the venue's own page"
            : slot.policy.terms,
        })),
        partial: false,
        attributions: [{ text: "NowBookIt" }],
      };
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("nowbookit", "booking")),
  };
}
