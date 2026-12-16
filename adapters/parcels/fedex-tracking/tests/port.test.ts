/** FedEx Track against a fake in its documented shapes. Made-up parcels. */
import { describe, expect, it } from "vitest";
import { createFedexTrackingPort } from "../port";

const ctl = { market: "us" as const, signal: new AbortController().signal };

function fake(result: Record<string, Parameters<typeof Response.json>[0]>) {
  const seen: { url: string; body: string }[] = [];
  const port = createFedexTrackingPort({
    env: {
      FEDEX_CLIENT_ID: "id",
      FEDEX_CLIENT_SECRET: "secret",
      FEDEX_ENVIRONMENT: "test",
    },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      seen.push({ url: request.url, body: await request.text() });
      if (request.url.endsWith("/oauth/token"))
        return Response.json({ access_token: "tok", expires_in: 3599 });
      return Response.json({
        output: { completeTrackResults: [{ trackResults: [result] }] },
      });
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

describe("FedEx Track", () => {
  it("asks for detailed scans for one number, and reads its status and estimate", async () => {
    const { port, seen } = fake({
      latestStatusDetail: {
        code: "IT",
        derivedCode: "IT",
        description: "In transit",
      },
      estimatedDeliveryTimeWindow: {
        window: { ends: "2026-11-06T20:00:00-06:00" },
      },
      scanEvents: [
        {
          date: "2026-11-03T09:00:00-06:00",
          derivedStatusCode: "PU",
          eventDescription: "Picked up",
          scanLocation: { city: "MEMPHIS", stateOrProvinceCode: "TN" },
        },
        {
          date: "2026-11-04T05:00:00-06:00",
          derivedStatusCode: "IT",
          eventDescription: "Departed FedEx location",
          scanLocation: { city: "DALLAS", stateOrProvinceCode: "TX" },
        },
      ],
    });
    const reading = await port.track(
      { carrier: "fedex", trackingNumber: "123456789012" },
      ctl
    );
    expect(seen[0]?.body).toContain("grant_type=client_credentials");
    expect(seen[1]?.url).toBe(
      "https://apis-sandbox.fedex.com/track/v1/trackingnumbers"
    );
    expect(JSON.parse(seen[1]?.body ?? "{}")).toEqual({
      includeDetailedScans: true,
      trackingInfo: [
        { trackingNumberInfo: { trackingNumber: "123456789012" } },
      ],
    });
    expect(reading).toMatchObject({
      stage: "in_transit",
      estimatedDelivery: "2026-11-06T20:00:00-06:00",
      events: [{ where: "DALLAS, TX" }, { where: "MEMPHIS, TN" }],
    });
  });

  it("says unknown for a number FedEx reports an error on, and reads a delivery", async () => {
    expect(
      (
        await fake({
          error: { code: "TRACKING.TRACKINGNUMBER.NOTFOUND" },
        }).port.track({ carrier: "fedex", trackingNumber: "1" }, ctl)
      ).stage
    ).toBe("unknown");
    const delivered = await fake({
      latestStatusDetail: { code: "DL" },
      dateAndTimes: [
        { type: "ACTUAL_DELIVERY", dateTime: "2026-11-05T14:00:00-06:00" },
      ],
    }).port.track({ carrier: "fedex", trackingNumber: "1" }, ctl);
    expect(delivered).toMatchObject({
      stage: "delivered",
      deliveredAt: "2026-11-05T14:00:00-06:00",
    });
  });
});
