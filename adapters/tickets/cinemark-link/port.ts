/**
 * Cinemark's own site, opened on the person's phone. Cinemark turns automated browsers away, so this is the route. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function cinemarkLink(_query: EventQuery, _market: string) {
  return "https://www.cinemark.com/";
}

export function createCinemarkLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = cinemarkLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "Cinemark",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("cinemark-link", "booking")),
  };
}
