/**
 * A StubHub search for the event: resale tickets, bought by the person. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function stubHubLink(query: EventQuery, _market: string) {
  const url = new URL("https://www.stubhub.com/search");
  url.searchParams.set(
    "q",
    [query.keyword, query.city].filter(Boolean).join(" ")
  );
  return url.href;
}

export function createStubHubLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = stubHubLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "StubHub",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("stubhub-link", "booking")),
  };
}
