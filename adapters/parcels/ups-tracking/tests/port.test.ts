/** The UPS Track API against a fake in its documented shapes. Made-up parcels. */
import { describe, expect, it } from "vitest";
import { createUpsTrackingPort } from "../port";

const ctl = { market: "us" as const, signal: new AbortController().signal };

function fake(body: Parameters<typeof Response.json>[0], status = 200) {
  const seen: Request[] = [];
  const port = createUpsTrackingPort({
    env: {
      UPS_CLIENT_ID: "id",
      UPS_CLIENT_SECRET: "secret",
      UPS_ENVIRONMENT: "test",
    },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      seen.push(request);
      if (request.url.includes("/security/v1/oauth/token"))
        return Response.json({ access_token: "tok", expires_in: 14_399 });
      return status === 200
        ? Response.json(body)
        : new Response(null, { status });
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

describe("UPS Track", () => {
  it("authenticates with Basic, sends a transId, and reads activity into stages", async () => {
    const { port, seen } = fake({
      trackResponse: {
        shipment: [
          {
            package: [
              {
                deliveryDate: [{ type: "SDD", date: "20261106" }],
                activity: [
                  {
                    date: "20261104",
                    time: "101500",
                    status: {
                      type: "I",
                      description: "Departed from Facility",
                    },
                    location: {
                      address: { city: "Louisville", stateProvince: "KY" },
                    },
                  },
                  {
                    date: "20261105",
                    time: "071000",
                    status: {
                      type: "I",
                      description: "Out For Delivery Today",
                    },
                    location: {
                      address: { city: "Austin", stateProvince: "TX" },
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    const reading = await port.track(
      { carrier: "ups", trackingNumber: "1Z999AA10123456784" },
      ctl
    );
    expect(seen[0]?.headers.get("authorization")).toBe(
      `Basic ${btoa("id:secret")}`
    );
    expect(seen[1]?.url).toBe(
      "https://wwwcie.ups.com/api/track/v1/details/1Z999AA10123456784?locale=en_US&returnSignature=false"
    );
    expect(seen[1]?.headers.get("transid")).toMatch(/^[0-9a-f]{32}$/u);
    expect(reading).toMatchObject({
      stage: "out_for_delivery",
      estimatedDelivery: "2026-11-06",
      events: [
        { at: "2026-11-05T07:10:00", where: "Austin, TX" },
        { stage: "in_transit" },
      ],
    });
  });

  it("reads a delivery, and fails loud on an answer it cannot use", async () => {
    const delivered = fake({
      trackResponse: {
        shipment: [
          {
            package: [
              {
                deliveryDate: [{ type: "DEL", date: "20261105" }],
                activity: [
                  {
                    date: "20261105",
                    time: "140000",
                    status: { type: "D", description: "Delivered" },
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(
      await delivered.port.track({ carrier: "ups", trackingNumber: "1Z" }, ctl)
    ).toMatchObject({ stage: "delivered", deliveredAt: "2026-11-05" });
    await expect(
      fake({}, 503).port.track({ carrier: "ups", trackingNumber: "1Z" }, ctl)
    ).rejects.toThrow("UPS answered 503");
    await expect(
      fake({ nope: 1 }).port.track(
        { carrier: "ups", trackingNumber: "1Z" },
        ctl
      )
    ).rejects.toThrow("unreadable");
  });
});
