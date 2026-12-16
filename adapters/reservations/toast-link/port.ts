/**
 * Toast Local, Toast's own diner site and app, where places on Toast Tables take reservations. Toast has no reservation API for third parties (its own developer docs), and its diner site refuses scripted reads (403, 2026-11-14), so this opens Toast Local's city list on the person's phone and they find the place there. Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function linkFor(
  _query: TableQuery
): { readonly href: string; readonly exact: boolean } | undefined {
  return { href: "https://toast.app/cities", exact: false };
}

export function createToastLinkPort(): ReservationsPort {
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
                supplier: "Toast",
                startsAt: link.exact ? query.at : undefined,
                link: link.href,
                completion: "link",
                terms: link.exact
                  ? "find the place on Toast Local and choose Reserve, the party and the time there"
                  : "find the place on Toast Local and choose Reserve, the party and the time there",
              },
            ]
          : [],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("toast-link", "booking")),
  };
}
