/**
 * An Ola ride opened through Ola's documented universal link: the Ola app when it is on the phone,
 * book.olacabs.com otherwise, with pick-up and drop-off filled in. India only: Ola left Australia,
 * New Zealand and the UK in April 2024. Ola's booking API needs an Ola partner token, so nothing is
 * requested from here.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { RideQuery, RidesPort } from "@core/ports/booking/verticals";

/** The link, and whether it carries the drop-off or the person enters it. */
function link(query: RideQuery) {
  const url = new URL("https://olawebcdn.com/assets/ola-universal-link.html");
  if (query.from?.point) {
    url.searchParams.set("lat", String(query.from.point.latitude));
    url.searchParams.set("lng", String(query.from.point.longitude));
  }
  if (query.from) url.searchParams.set("address", query.from.address);
  if (query.to.point) {
    url.searchParams.set("drop_lat", String(query.to.point.latitude));
    url.searchParams.set("drop_lng", String(query.to.point.longitude));
  }
  url.searchParams.set("drop_address", query.to.address);
  url.searchParams.set("landing_page", "bk");
  url.searchParams.set("bk_act", "rn");
  return { link: url.href, prefilled: query.to.point !== undefined };
}

export { link as olaRideLink };

export function createOlaLinkPort(): RidesPort {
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
            supplier: "Ola",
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
    book: () => Promise.reject(new PortUnsupportedError("ola-link", "booking")),
  };
}
