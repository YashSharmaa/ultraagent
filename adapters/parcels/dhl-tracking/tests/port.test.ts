/** DHL unified tracking against a fake in its documented shapes. Made-up parcels. */
import { describe, expect, it } from "vitest";
import { createDhlTrackingPort } from "../port";

const ctl = { market: "au" as const, signal: new AbortController().signal };

function fake(body: Parameters<typeof Response.json>[0], status = 200) {
  const seen: Request[] = [];
  const port = createDhlTrackingPort({
    env: { DHL_API_KEY: "k" },
    fetch: (input, init) => {
      seen.push(new Request(input, init));
      return Promise.resolve(
        status === 200 ? Response.json(body) : new Response(null, { status })
      );
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

describe("DHL Shipment Tracking - Unified", () => {
  it("sends the number and the key, and reads status, events and estimate", async () => {
    const { port, seen } = fake({
      shipments: [
        {
          status: {
            timestamp: "2026-11-05T08:00:00Z",
            statusCode: "transit",
            description: "With delivery courier",
          },
          estimatedTimeOfDelivery: "2026-11-05T18:00:00Z",
          events: [
            {
              timestamp: "2026-11-04T08:00:00Z",
              statusCode: "transit",
              description: "Arrived at Sort Facility",
              location: { address: { addressLocality: "SYDNEY" } },
            },
            {
              timestamp: "2026-11-05T08:00:00Z",
              statusCode: "transit",
              description: "With delivery courier",
              location: { address: { addressLocality: "SYDNEY" } },
            },
          ],
        },
      ],
    });
    const reading = await port.track(
      { carrier: "dhl", trackingNumber: "1234567890" },
      ctl
    );
    const url = new URL(seen[0]?.url ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://api-eu.dhl.com/track/shipments"
    );
    expect(url.searchParams.get("trackingNumber")).toBe("1234567890");
    expect(seen[0]?.headers.get("dhl-api-key")).toBe("k");
    expect(reading).toMatchObject({
      stage: "out_for_delivery",
      estimatedDelivery: "2026-11-05T18:00:00Z",
      events: [{ stage: "out_for_delivery" }, { stage: "in_transit" }],
    });
  });

  it("says unknown on 404, and fails loud on a rate limit", async () => {
    expect(
      (
        await fake({}, 404).port.track(
          { carrier: "dhl", trackingNumber: "1" },
          ctl
        )
      ).stage
    ).toBe("unknown");
    await expect(
      fake({}, 429).port.track({ carrier: "dhl", trackingNumber: "1" }, ctl)
    ).rejects.toThrow("DHL answered 429");
  });
});
