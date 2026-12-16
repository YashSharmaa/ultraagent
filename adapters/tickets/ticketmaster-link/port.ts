/**
 * A Ticketmaster search on the market's own site, opened on the person's phone, for when there is
 * no Discovery key. Nothing is sent from here, and buying is always theirs to do.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

/** Ticketmaster's own site per country, where it runs one. */
const sites = {
  us: "https://www.ticketmaster.com",
  ca: "https://www.ticketmaster.ca",
  gb: "https://www.ticketmaster.co.uk",
  ie: "https://www.ticketmaster.ie",
  au: "https://www.ticketmaster.com.au",
  nz: "https://www.ticketmaster.co.nz",
  de: "https://www.ticketmaster.de",
  nl: "https://www.ticketmaster.nl",
  es: "https://www.ticketmaster.es",
  mx: "https://www.ticketmaster.com.mx",
} as const;

function ticketSearchLink(query: EventQuery, market: string) {
  const country = (query.countryCode ?? market).toLowerCase();
  const url = new URL(
    "/search",
    Object.entries(sites).find(([code]) => code === country)?.[1] ??
      "https://www.ticketmaster.com"
  );
  url.searchParams.set(
    "q",
    [query.keyword, query.city].filter(Boolean).join(" ")
  );
  return url.href;
}

export function createTicketmasterLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) =>
      Promise.resolve({
        offers: [
          {
            id: ticketSearchLink(query, ctl.market),
            vertical: "event",
            title: query.keyword,
            supplier: "Ticketmaster",
            link: ticketSearchLink(query, ctl.market),
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      }),
    book: () =>
      Promise.reject(new PortUnsupportedError("ticketmaster-link", "booking")),
  };
}
