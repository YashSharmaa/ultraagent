/**
 * A Moshtix search for the event. The person buys there, or the browser does on their own account. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function moshtixLink(query: EventQuery, _market: string) {
  const url = new URL("https://www.moshtix.com.au/v2/search");
  url.searchParams.set("query", query.keyword);
  return url.href;
}

export function createMoshtixLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = moshtixLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "Moshtix",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("moshtix-link", "booking")),
  };
}
