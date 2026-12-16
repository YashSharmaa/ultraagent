/**
 * magicpin, opened on the person's phone: the place's own magicpin page where another search found it, or else the city's page. magicpin takes table reservations in its app and through Google. Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type {
  ReservationsPort,
  TableQuery,
} from "@core/ports/booking/verticals";

function linkFor(
  query: TableQuery
): { readonly href: string; readonly exact: boolean } | undefined {
  if (
    query.placeId &&
    /^[A-Za-z0-9-]+(?:\/[A-Za-z0-9-]+)+\/?$/u.test(query.placeId)
  ) {
    return {
      href: `https://magicpin.in/${query.placeId.replace(/\/?$/u, "/")}`,
      exact: true,
    };
  }
  const city = (query.near ?? "")
    .split(",")
    .at(-1)
    ?.trim()
    .replaceAll(/\s+/gu, "-");
  return {
    href:
      city && /^[A-Za-z-]+$/u.test(city)
        ? `https://magicpin.in/${city}/`
        : "https://magicpin.in/",
    exact: false,
  };
}

export function createMagicpinLinkPort(): ReservationsPort {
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
                supplier: "magicpin",
                startsAt: link.exact ? query.at : undefined,
                link: link.href,
                completion: "link",
                terms: link.exact
                  ? "choose Book a table, the party and the time on its page"
                  : "find the place on magicpin and choose Book a table there",
              },
            ]
          : [],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("magicpin-link", "booking")),
  };
}
