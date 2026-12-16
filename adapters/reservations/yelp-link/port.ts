/**
 * A Yelp reservation page, opened on the person's phone, for the US places that take bookings through Yelp Guest Manager. With the place's Yelp alias the link opens its reservation page with the party, day and time; without one, a Yelp search for the place. The reservation address form is the one its own pages use and is unverified against any docs, since Yelp refuses scripted reads (403, 2026-11-14). Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function linkFor(
  query: TableQuery
): { readonly href: string; readonly exact: boolean } | undefined {
  if (query.placeId) {
    const url = new URL(
      `https://www.yelp.com/reservations/${encodeURIComponent(query.placeId)}`
    );
    url.searchParams.set("covers", String(query.partySize));
    url.searchParams.set("date", query.at.slice(0, 10));
    url.searchParams.set("time", query.at.slice(11, 16).replace(":", ""));
    return { href: url.href, exact: true };
  }
  const url = new URL("https://www.yelp.com/search");
  url.searchParams.set("find_desc", query.name);
  if (query.near) url.searchParams.set("find_loc", query.near);
  return { href: url.href, exact: false };
}

export function createYelpLinkPort(): ReservationsPort {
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
                supplier: "Yelp",
                startsAt: link.exact ? query.at : undefined,
                link: link.href,
                completion: "link",
                terms: link.exact
                  ? "check the time on its page, then reserve"
                  : "open the place on Yelp and choose Reserve, the party and the time there",
              },
            ]
          : [],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("yelp-link", "booking")),
  };
}
