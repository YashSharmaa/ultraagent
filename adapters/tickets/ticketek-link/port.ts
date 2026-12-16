/**
 * A Ticketek search for the event, opened on the person's phone in Australia. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function ticketekLink(query: EventQuery, _market: string) {
  const url = new URL(
    "https://premier.ticketek.com.au/search/SearchResults.aspx"
  );
  url.searchParams.set("k", query.keyword);
  return url.href;
}

export function createTicketekLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = ticketekLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "Ticketek",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("ticketek-link", "booking")),
  };
}
