/**
 * District, where Zomato's dining out moved, opened on the person's phone at its own dining search. The search address is the one District's own pages link to (read 2026-11-14). Nothing is sent from here, and nothing is booked: District signs in by phone and a one-time code, which only the person can do.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function linkFor(
  query: TableQuery
): { readonly href: string; readonly exact: boolean } | undefined {
  const url = new URL("https://www.district.in/search");
  url.searchParams.set("tab", "dining");
  url.searchParams.set("q", [query.name, query.near].filter(Boolean).join(" "));
  return { href: url.href, exact: false };
}

export function createDistrictLinkPort(): ReservationsPort {
  return {
    books: false,
    search: (query) => {
      const link = linkFor(query);
      return Promise.resolve({
        offers: link
          ? [
              {
                id: link.href,
                vertical: "table",
                title: query.name,
                supplier: "District",
                startsAt: link.exact ? query.at : undefined,
                link: link.href,
                completion: "link",
                terms: link.exact
                  ? "open the place on District and choose the party and the time there"
                  : "open the place on District and choose the party and the time there",
              },
            ]
          : [],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("district-link", "booking")),
  };
}
