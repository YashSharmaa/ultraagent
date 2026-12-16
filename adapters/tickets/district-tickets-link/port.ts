/**
 * A District search for the show. The person books it on District, or the browser does on their own account. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function districtLink(query: EventQuery, _market: string) {
  const url = new URL("https://www.district.in/search");
  url.searchParams.set(
    "query",
    [query.keyword, query.city].filter(Boolean).join(" ")
  );
  return url.href;
}

export function createDistrictLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = districtLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "District",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(
        new PortUnsupportedError("district-tickets-link", "booking")
      ),
  };
}
