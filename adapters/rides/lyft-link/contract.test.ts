import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { lyftRideLink } from "./port";
import { lyftLinkDefinition } from "./definition";

describeAdapterContract("lyft-link", {
  definition: lyftLinkDefinition,
  env: {},
  market: "us",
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

describe("lyft-link link", () => {
  it("opens Lyft's documented ride link with both ends as points (Lyft SDK format)", () => {
    const built = lyftRideLink(query);
    const url = new URL(built.link);
    expect(url.origin + url.pathname).toBe("https://ride.lyft.com/u");
    expect(url.searchParams.get("id")).toBe("lyft");
    expect(url.searchParams.get("pickup[latitude]")).toBe("37.7763");
    expect(url.searchParams.get("destination[longitude]")).toBe("-122.463");
    expect(built.prefilled).toBe(true);
    expect(lyftRideLink({ to: { address: "Somewhere" } }).prefilled).toBe(
      false
    );
  });
});
