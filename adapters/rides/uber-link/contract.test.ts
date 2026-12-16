import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { uberLinkDefinition } from "./definition";

describeAdapterContract("uber-link", {
  definition: uberLinkDefinition,
  env: {},
  market: "us",
  noVendor: "It builds a link for the person's own phone and makes no call.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        to: {
          address: "1 Sample Street",
          point: { latitude: 40.7, longitude: -74 },
        },
      },
      ctl
    );
  },
});

describe("uber-link link", () => {
  it("opens Uber's documented universal link with the drop-off filled in", async () => {
    const found = await uberLinkDefinition
      .create({
        env: {},
        fetch: () => Promise.reject(new Error("no call")),
        now: () => 0,
        routeFor: () => ({ model: "unused" }),
      })
      .search(
        {
          to: {
            address: "2 Example Road",
            point: { latitude: -33.8568, longitude: 151.2153 },
          },
        },
        { market: "au", signal: new AbortController().signal }
      );
    const url = new URL(found.offers[0]?.link ?? "");
    expect(url.origin + url.pathname).toBe("https://m.uber.com/ul/");
    expect(url.searchParams.get("action")).toBe("setPickup");
    expect(url.searchParams.get("pickup")).toBe("my_location");
    expect(url.searchParams.get("dropoff[latitude]")).toBe("-33.8568");
  });
});
