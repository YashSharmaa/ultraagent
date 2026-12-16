/**
 * An Eventbrite browse for the words in the market's country, or its city where one is named. Nothing is sent from here, and buying is the person's own, or the browser's on their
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

export function eventbriteLink(query: EventQuery, market: string) {
  const country = (query.countryCode ?? market).toLowerCase();
  const nation =
    country === "au"
      ? "australia"
      : country === "in"
        ? "india"
        : "united-states";
  const city = slug(query.city ?? "");
  // A US city needs its state in Eventbrite's own place names, which a city alone does not give.
  const place =
    city !== "" && nation !== "united-states" ? `${nation}--${city}` : nation;
  return `https://www.eventbrite.com/d/${place}/${encodeURIComponent(slug(query.keyword) || "events")}/`;
}

export function createEventbriteLinkPort(): TicketsPort {
  return {
    books: false,
    search: (query, ctl) => {
      const link = eventbriteLink(query, ctl.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "event",
            title: query.keyword,
            supplier: "Eventbrite",
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("eventbrite-link", "booking")),
  };
}
