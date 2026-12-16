/**
 * HOYTS' own site, opened on the person's phone. It turns automated browsers away, so this is the route. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function hoytsLink(_query: EventQuery, _market: string) {
  return "https://www.hoyts.com.au/";
}

export function createHoytsLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = hoytsLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "HOYTS",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("hoyts-link", "booking")),
  };
}
