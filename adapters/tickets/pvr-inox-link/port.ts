/**
 * PVR INOX's own site, where the person picks the movie, the cinema and the time. Its pages take no search in the address. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function pvrInoxLink(_query: EventQuery, _market: string) {
  return "https://www.pvrcinemas.com/";
}

export function createPvrInoxLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = pvrInoxLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "PVR INOX",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("pvr-inox-link", "booking")),
  };
}
