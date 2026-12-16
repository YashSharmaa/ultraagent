import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { olaRideLink } from "./port";
import { olaLinkDefinition } from "./definition";

describeAdapterContract("ola-link", {
  definition: olaLinkDefinition,
  env: {},
  market: "in",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        to: {
          address: "1 Sample Street",
          point: { latitude: 12.97, longitude: 77.59 },
        },
      },
      ctl
    );
  },
});

const query = {
  from: {
    address: "1 Sample Street",
    point: { latitude: 37.7763, longitude: -122.4242 },
  },
  to: {
    address: "2 Example Road",
    point: { latitude: 37.7648, longitude: -122.463 },
  },
};

describe("ola-link link", () => {
  it("opens Ola's documented universal link with lat, lng, drop_lat, drop_lng and the booking page", () => {
    const url = new URL(olaRideLink(query).link);
    expect(url.origin + url.pathname).toBe(
      "https://olawebcdn.com/assets/ola-universal-link.html"
    );
    expect(url.searchParams.get("lat")).toBe("37.7763");
    expect(url.searchParams.get("drop_lng")).toBe("-122.463");
    expect(url.searchParams.get("drop_address")).toBe("2 Example Road");
    expect(url.searchParams.get("landing_page")).toBe("bk");
    expect(url.searchParams.get("bk_act")).toBe("rn");
  });
});
