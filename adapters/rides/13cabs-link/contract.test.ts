import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { thirteenCabsRideLink } from "./port";
import { thirteenCabsLinkDefinition } from "./definition";

describeAdapterContract("13cabs-link", {
  definition: thirteenCabsLinkDefinition,
  env: {},
  market: "au",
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

describe("13cabs-link link", () => {
  it("opens 13cabs' web booking page", () => {
    expect(thirteenCabsRideLink(query)).toEqual({
      link: "https://book.13cabs.com.au/",
      prefilled: false,
    });
  });
});
