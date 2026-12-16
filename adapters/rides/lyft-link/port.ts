/**
 * A Lyft ride opened in the person's own Lyft app (or ride.lyft.com without it), with the pick-up and drop-off
 * filled in where their points are known. Lyft takes points, not addresses: without a point the
 * link opens the ride screen and the reply carries the address. Lyft's ride-request API is closed
 * to new developers, so nothing is requested from here.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { RideQuery, RidesPort } from "@core/ports/booking/verticals";

/** The link, and whether it carries the drop-off or the person enters it. */
function link(query: RideQuery) {
  const url = new URL("https://ride.lyft.com/u");
  url.searchParams.set("id", "lyft");
  if (query.from?.point) {
    url.searchParams.set("pickup[latitude]", String(query.from.point.latitude));
    url.searchParams.set(
      "pickup[longitude]",
      String(query.from.point.longitude)
    );
  }
  if (query.to.point) {
    url.searchParams.set(
      "destination[latitude]",
      String(query.to.point.latitude)
    );
    url.searchParams.set(
      "destination[longitude]",
      String(query.to.point.longitude)
    );
  }
  return { link: url.href, prefilled: query.to.point !== undefined };
}

export { link as lyftRideLink };

export function createLyftLinkPort(): RidesPort {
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
            supplier: "Lyft",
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
      Promise.reject(new PortUnsupportedError("lyft-link", "booking")),
  };
}
