/**
 * An Uber ride with the drop-off filled in, opened in the person's own Uber app, which starts from
 * wherever their phone is unless a pick-up is given. Universal links need no approval. Requesting
 * a ride for someone needs privileged scopes, so it is never done here.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { RideQuery, RidesPort } from "@core/ports/booking/verticals";

function uberLink(query: RideQuery) {
  const url = new URL("https://m.uber.com/ul/");
  url.searchParams.set("action", "setPickup");
  if (query.from) {
    url.searchParams.set("pickup[formatted_address]", query.from.address);
    if (query.from.point) {
      url.searchParams.set(
        "pickup[latitude]",
        String(query.from.point.latitude)
      );
      url.searchParams.set(
        "pickup[longitude]",
        String(query.from.point.longitude)
      );
    }
  } else {
    url.searchParams.set("pickup", "my_location");
  }
  url.searchParams.set("dropoff[formatted_address]", query.to.address);
  if (query.to.point) {
    url.searchParams.set("dropoff[latitude]", String(query.to.point.latitude));
    url.searchParams.set(
      "dropoff[longitude]",
      String(query.to.point.longitude)
    );
  }
  return url.href;
}

export function createUberLinkPort(): RidesPort {
  return {
    books: false,
    search: (query) =>
      Promise.resolve({
        offers: [
          {
            id: uberLink(query),
            vertical: "ride",
            title: `Ride to ${query.to.address}`,
            supplier: "Uber",
            link: uberLink(query),
            completion: "link",
            terms: "the app shows the fare before you confirm",
          },
        ],
        partial: false,
        attributions: [],
      }),
    book: () =>
      Promise.reject(new PortUnsupportedError("uber-link", "booking")),
  };
}
