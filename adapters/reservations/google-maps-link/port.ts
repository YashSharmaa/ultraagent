/**
 * The restaurant's own Google Maps page, opened on the person's phone, where a booking button
 * shows if the restaurant takes bookings through Google. Maps URLs are documented and keyless.
 * Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function mapsPlaceLink(query: TableQuery) {
  const url = new URL("https://www.google.com/maps/search/");
  url.searchParams.set("api", "1");
  url.searchParams.set(
    "query",
    [query.name, query.near].filter(Boolean).join(" ")
  );
  if (query.placeId) url.searchParams.set("query_place_id", query.placeId);
  return url.href;
}

export function createGoogleMapsLinkPort(): ReservationsPort {
  return {
    books: false,
    search: (query) =>
      Promise.resolve({
        offers: [
          {
            id: mapsPlaceLink(query),
            vertical: "table",
            title: query.name,
            supplier: "Google Maps",
            startsAt: query.at,
            link: mapsPlaceLink(query),
            completion: "link",
            terms: "book from its page if it takes bookings there, or call",
          },
        ],
        partial: false,
        attributions: [{ text: "Google Maps" }],
      }),
    book: () =>
      Promise.reject(new PortUnsupportedError("google-maps-link", "booking")),
  };
}
