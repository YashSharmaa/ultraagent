/** USPS Tracking against a fake in its documented shapes. Made-up parcels. */
import { describe, expect, it } from "vitest";
import { createUspsTrackingPort } from "../port";

const ctl = { market: "us" as const, signal: new AbortController().signal };

function fake(over: { status?: number; body?: unknown } = {}) {
  const seen: Request[] = [];
  const bodies: string[] = [];
  const port = createUspsTrackingPort({
    env: {
      USPS_CLIENT_ID: "id",
      USPS_CLIENT_SECRET: "secret",
      USPS_ENVIRONMENT: "test",
    },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      seen.push(request);
      bodies.push(await request.clone().text());
      if (request.url.includes("/oauth2/v3/token")) {
        return Response.json({ access_token: "tok", expires_in: 28_800 });
      }
      return over.status
        ? new Response(null, { status: over.status })
        : Response.json(over.body);
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen, bodies };
}

describe("USPS Tracking", () => {
  it("takes a token once, reads the parcel's events newest first, and maps its stage", async () => {
    const { port, seen, bodies } = fake({
      body: {
        trackingNumber: "9400111899223197428490",
        statusCategory: "Out for Delivery",
        expectedDeliveryDate: "2026-11-06",
        trackingEvents: [
          {
            eventType: "Arrived at USPS Regional Facility",
            eventTimestamp: "2026-11-04T10:00:00Z",
            eventCity: "CHICAGO",
            eventState: "IL",
          },
          {
            eventType: "Out for Delivery",
            eventTimestamp: "2026-11-05T07:10:00Z",
            eventCity: "AUSTIN",
            eventState: "TX",
          },
        ],
      },
    });
    const reading = await port.track(
      { carrier: "usps", trackingNumber: "9400111899223197428490" },
      ctl
    );
    await port.track(
      { carrier: "usps", trackingNumber: "9400111899223197428490" },
      ctl
    );
    expect(
      seen.filter((request) => request.url.includes("oauth2"))
    ).toHaveLength(1);
    const call = seen[1];
    expect(call?.url).toBe(
      "https://apis-tem.usps.com/tracking/v3/tracking/9400111899223197428490?expand=DETAIL"
    );
    expect(call?.headers.get("authorization")).toBe("Bearer tok");
    expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({
      grant_type: "client_credentials",
    });
    expect(reading).toMatchObject({
      stage: "out_for_delivery",
      estimatedDelivery: "2026-11-06",
      events: [
        { stage: "out_for_delivery", where: "AUSTIN, TX" },
        { stage: "in_transit", where: "CHICAGO, IL" },
      ],
      source: "usps-tracking",
    });
  });

  it("says unknown for a number USPS does not know, and fails loud on anything else", async () => {
    expect(
      (
        await fake({ status: 404 }).port.track(
          { carrier: "usps", trackingNumber: "9400" },
          ctl
        )
      ).stage
    ).toBe("unknown");
    await expect(
      fake({ status: 500 }).port.track(
        { carrier: "usps", trackingNumber: "9400" },
        ctl
      )
    ).rejects.toThrow("USPS answered 500");
    await expect(
      fake().port.track({ carrier: "ups", trackingNumber: "1Z" }, ctl)
    ).rejects.toThrow("USPS parcels only");
  });

  it("is unavailable with no keys, naming them", async () => {
    const port = createUspsTrackingPort({
      env: {},
      fetch: () => Promise.reject(new Error("no")),
      now: () => 0,
      routeFor: () => ({ model: "unused" }),
    });
    await expect(
      port.track({ carrier: "usps", trackingNumber: "9400" }, ctl)
    ).rejects.toThrow("USPS_CLIENT_ID");
  });
});
