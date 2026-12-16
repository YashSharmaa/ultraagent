/**
 * Namma Yatri's own site, which opens its app. No documented link fills in a ride. Namma Yatri sells
 * its rides on ONDC to any registered buyer app, and that route is `ondc-mobility`, which requests,
 * tracks and cancels; this link is the floor when ONDC is off.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { RideQuery, RidesPort } from "@core/ports/booking/verticals";

/** The link, and whether it carries the drop-off or the person enters it. */
function link(_query: RideQuery) {
  return { link: "https://nammayatri.in/", prefilled: false };
}

export { link as nammaYatriRideLink };

export function createNammaYatriLinkPort(): RidesPort {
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
            supplier: "Namma Yatri",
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
      Promise.reject(new PortUnsupportedError("namma-yatri-link", "booking")),
  };
}
