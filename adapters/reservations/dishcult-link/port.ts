/**
 * Dish Cult, ResDiary's own diner site (booking.resdiary.com sends people there, 2026-11-14), opened on the person's phone: the venue's ResDiary booking page where its microsite name is known, or else Dish Cult's city page. ResDiary's Consumer API is behind a paid developer hub, so nothing here calls it. Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function linkFor(
  query: TableQuery
): { readonly href: string; readonly exact: boolean } | undefined {
  if (query.placeId && /^[A-Za-z0-9_-]{2,80}$/u.test(query.placeId)) {
    return {
      href: `https://booking.resdiary.com/widget/Standard/${query.placeId}`,
      exact: true,
    };
  }
  const city = (query.near ?? "").toLowerCase();
  const page = city.includes("melbourne")
    ? "/locations/Australia/Victoria/Melbourne"
    : city.includes("sydney")
      ? "/locations/Australia/New-South-Wales/Sydney"
      : "/";
  return { href: `https://dishcult.com${page}`, exact: false };
}

export function createDishcultLinkPort(): ReservationsPort {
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
                supplier: "Dish Cult",
                startsAt: link.exact ? query.at : undefined,
                link: link.href,
                completion: "link",
                terms: link.exact
                  ? "choose the party and the time on its page"
                  : "find the place on Dish Cult and choose a time there",
              },
            ]
          : [],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("dishcult-link", "booking")),
  };
}
