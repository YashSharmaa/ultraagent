/**
 * A venue's own NowBookIt booking page, opened on the person's phone. NowBookIt has no diner search of its own, so this needs the venue's account and venue ids, as `account:venue` in the place id, read off the venue's own booking link; without them it offers nothing and the chain moves on. Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function linkFor(
  query: TableQuery
): { readonly href: string; readonly exact: boolean } | undefined {
  const ids = /^([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{1,64})$/u.exec(
    query.placeId ?? ""
  );
  if (!ids?.[1] || !ids[2]) return undefined;
  const url = new URL("https://bookings.nowbookit.com/");
  url.searchParams.set("accountid", ids[1]);
  url.searchParams.set("venueid", ids[2]);
  return { href: url.href, exact: true };
}

export function createNowbookitLinkPort(): ReservationsPort {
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
                supplier: "NowBookIt",
                startsAt: link.exact ? query.at : undefined,
                link: link.href,
                completion: "link",
                terms: link.exact
                  ? "choose the party and the time on its page"
                  : "choose the party and the time on its page",
              },
            ]
          : [],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("nowbookit-link", "booking")),
  };
}
