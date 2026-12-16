/**
 * A TheFork search, opened on the person's phone, for markets where it is the usual way to book
 * a table. Its public search address takes the words and not the party or time, so the person
 * sets those there. Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function theForkLink(query: TableQuery) {
  const url = new URL("https://www.thefork.com/search");
  url.searchParams.set(
    "queryText",
    [query.name, query.near].filter(Boolean).join(" ")
  );
  return url.href;
}

export function createTheForkLinkPort(): ReservationsPort {
  return {
    books: false,
    search: (query) =>
      Promise.resolve({
        offers: [
          {
            id: theForkLink(query),
            vertical: "table",
            title: query.name,
            supplier: "TheFork",
            startsAt: query.at,
            link: theForkLink(query),
            completion: "link",
            terms: "set the party size and time on its page",
          },
        ],
        partial: false,
        attributions: [],
      }),
    book: () =>
      Promise.reject(new PortUnsupportedError("thefork-link", "booking")),
  };
}
