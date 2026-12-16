/**
 * Regal's own site, opened on the person's phone. Regal turns automated browsers away, so this is the route. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function regalLink(_query: EventQuery, _market: string) {
  return "https://www.regmovies.com/";
}

export function createRegalLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = regalLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "Regal",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("regal-link", "booking")),
  };
}
