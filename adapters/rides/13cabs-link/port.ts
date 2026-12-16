/**
 * 13cabs' own web booking page, which takes a taxi booking with no app. It documents no link that
 * fills in the ride, so the page opens empty and the reply carries the address. The person's own
 * booking there also has a browser recipe (`core/rides/sites.ts`).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { RideQuery, RidesPort } from "@core/ports/booking/verticals";

/** The link, and whether it carries the drop-off or the person enters it. */
function link(_query: RideQuery) {
  return { link: "https://book.13cabs.com.au/", prefilled: false };
}

export { link as thirteenCabsRideLink };

export function createThirteenCabsLinkPort(): RidesPort {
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
            supplier: "13cabs",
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
      Promise.reject(new PortUnsupportedError("13cabs-link", "booking")),
  };
}
