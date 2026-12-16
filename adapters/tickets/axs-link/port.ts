/**
 * An AXS search for the event, opened on the person's phone. Its robots.txt keeps automated agents off search, which we honour. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

export function axsLink(query: EventQuery, market: string) {
  const country = (query.countryCode ?? market).toLowerCase();
  const url = new URL(
    country === "au"
      ? "https://www.axs.com/au/search"
      : "https://www.axs.com/search"
  );
  url.searchParams.set("q", query.keyword);
  return url.href;
}

export function createAxsLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = axsLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "AXS",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () => Promise.reject(new PortUnsupportedError("axs-link", "booking")),
  };
}
