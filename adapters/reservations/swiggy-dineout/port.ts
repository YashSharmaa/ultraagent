/**
 * Swiggy Dineout, opened on the person's phone, where they choose the place, the party and the
 * time. This face sends nothing and books nothing; booking for them goes through `partner.ts`,
 * Swiggy's own Dineout MCP server, with their own Swiggy sign-in.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { ReservationsPort } from "@core/ports/booking/verticals";
import { swiggyAppLink } from "./partner";

export function createSwiggyDineoutPort(): ReservationsPort {
  return {
    books: false,
    search: (query) =>
      Promise.resolve({
        offers: [
          {
            id: `${swiggyAppLink}#${query.name}`,
            vertical: "table",
            title: query.name,
            supplier: "Swiggy Dineout",
            link: swiggyAppLink,
            completion: "link",
            terms:
              "find the place in Dineout and choose the party and the time there",
          },
        ],
        partial: false,
        attributions: [],
      }),
    book: () =>
      Promise.reject(new PortUnsupportedError("swiggy-dineout", "booking")),
  };
}
