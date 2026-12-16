/**
 * DiDi's rider app, opened through the app link DiDi Australia's own site uses. DiDi documents no
 * link that fills in a ride, so the app opens at its home screen and the reply carries the address
 * to enter. No public API for outside apps was found.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { RideQuery, RidesPort } from "@core/ports/booking/verticals";

/** The link, and whether it carries the drop-off or the person enters it. */
function link(_query: RideQuery) {
  return {
    link: "https://global-rides-passenger.onelink.me/xNlo/globalhomepage",
    prefilled: false,
  };
}

export { link as didiRideLink };

export function createDidiLinkPort(): RidesPort {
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
            supplier: "DiDi",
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
      Promise.reject(new PortUnsupportedError("didi-link", "booking")),
  };
}
