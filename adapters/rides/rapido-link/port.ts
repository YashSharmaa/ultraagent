/**
 * Rapido's app, opened through the app link Rapido's own site uses. Rapido documents no link that
 * fills in a ride and no API for outside apps, so the app opens at its home screen and the reply
 * carries the address to enter.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { RideQuery, RidesPort } from "@core/ports/booking/verticals";

/** The link, and whether it carries the drop-off or the person enters it. */
function link(_query: RideQuery) {
  return { link: "https://rapido.onelink.me/KKhL/4ce7fd6d", prefilled: false };
}

export { link as rapidoRideLink };

export function createRapidoLinkPort(): RidesPort {
  return {
    books: false,
    search: (query) => {
      const built = link(query);
      return Promise.resolve({
        offers: [
          {
            id: built.link,
            vertical: "ride",
            title: `Ride to ${query.to.address}`,
            supplier: "Rapido",
            link: built.link,
            completion: "link",
            terms: built.prefilled
              ? "the app shows the fare before you confirm"
              : `the app opens without the drop-off: enter ${query.to.address}; it shows the fare before you confirm`,
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("rapido-link", "booking")),
  };
}
