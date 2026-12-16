import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { rapidoRideLink, createRapidoLinkPort } from "./port";
import { rapidoLinkDefinition } from "./definition";

describeAdapterContract("rapido-link", {
  definition: rapidoLinkDefinition,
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
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

describe("rapido-link link", () => {
  it("opens Rapido's own app link, which carries no ride, so the drop-off is said in words", async () => {
    expect(rapidoRideLink(query)).toEqual({
      link: "https://rapido.onelink.me/KKhL/4ce7fd6d",
      prefilled: false,
    });
    const found = await createRapidoLinkPort().search(query, ctl);
    expect(found.offers[0]?.terms).toContain("enter 2 Example Road");
  });
});
