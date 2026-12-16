/**
 * BookMyShow turns automated browsers away, so it is only ever this link: the city's own page, where the person finds the show and books it themselves. Nothing is sent from here, and buying is the person's own, or the browser's on their
 * account after their yes (round 2b, builder TX, decision TKX2).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

/** Lower case, words joined by hyphens, nothing else: a city or words as a link's path names them. */
function slug(words: string) {
  return words
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

export function bookMyShowLink(query: EventQuery, _market: string) {
  const city = slug(query.city ?? "");
  return city === ""
    ? "https://in.bookmyshow.com/"
    : `https://in.bookmyshow.com/explore/home/${encodeURIComponent(city)}`;
}

export function createBookMyShowLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = bookMyShowLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "BookMyShow",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("bookmyshow-link", "booking")),
  };
}
