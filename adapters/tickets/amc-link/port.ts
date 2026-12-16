/**
 * AMC's own movies page, opened on the person's phone. AMC turns automated browsers away, so this is the route. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function amcLink(_query: EventQuery, _market: string) {
  return "https://www.amctheatres.com/movies";
}

export function createAmcLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = amcLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "AMC Theatres",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () => Promise.reject(new PortUnsupportedError("amc-link", "booking")),
  };
}
