/**
 * A SeatGeek search for the event. Buying event tickets by machine is what the ticket laws are about, so the person buys it. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function seatGeekLink(query: EventQuery, _market: string) {
  const url = new URL("https://seatgeek.com/search");
  url.searchParams.set(
    "search",
    [query.keyword, query.city].filter(Boolean).join(" ")
  );
  return url.href;
}

export function createSeatGeekLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = seatGeekLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "SeatGeek",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("seatgeek-link", "booking")),
  };
}
