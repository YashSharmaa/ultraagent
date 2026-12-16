/**
 * An OpenTable search for a party at a time, opened on the person's phone, where they choose the
 * slot and book it themselves. Nothing is sent from here. OpenTable's booking interface is for
 * approved partners, so until it approves us this is a link and nothing more.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function openTableLink(query: TableQuery) {
  const url = new URL("https://www.opentable.com/s");
  url.searchParams.set("covers", String(query.partySize));
  url.searchParams.set("dateTime", query.at);
  url.searchParams.set(
    "term",
    [query.name, query.near].filter(Boolean).join(" ")
  );
  return url.href;
}

export function createOpenTableLinkPort(): ReservationsPort {
  return {
    books: false,
    search: (query) =>
      Promise.resolve({
        offers: [
          {
            id: openTableLink(query),
            vertical: "table",
            title: query.name,
            supplier: "OpenTable",
            startsAt: query.at,
            link: openTableLink(query),
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      }),
    book: () =>
      Promise.reject(new PortUnsupportedError("opentable-link", "booking")),
  };
}
