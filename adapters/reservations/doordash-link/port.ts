/**
 * DoorDash's own search, opened on the person's phone, for its reservations (Going Out, powered by SevenRooms since DoorDash bought it), live in major US cities and in Sydney and Melbourne. The search address form is the one its store search uses; DoorDash refuses scripted reads (403, 2026-11-14), so it is unverified against the live site. Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function linkFor(
  query: TableQuery
): { readonly href: string; readonly exact: boolean } | undefined {
  const words = [query.name, query.near].filter(Boolean).join(" ");
  return {
    href: `https://www.doordash.com/search/store/${encodeURIComponent(words)}/`,
    exact: false,
  };
}

export function createDoordashLinkPort(): ReservationsPort {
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
                supplier: "DoorDash",
                startsAt: link.exact ? query.at : undefined,
                link: link.href,
                completion: "link",
                terms: link.exact
                  ? "open the place in DoorDash and choose Reserve, the party and the time there"
                  : "open the place in DoorDash and choose Reserve, the party and the time there",
              },
            ]
          : [],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("doordash-link", "booking")),
  };
}
