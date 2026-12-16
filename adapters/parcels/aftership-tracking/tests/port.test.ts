/** AfterShip Tracking 2025-07 against a fake in its documented shapes. Made-up parcels. */
import { describe, expect, it } from "vitest";
import { createAftershipTrackingPort } from "../port";

const ctl = { market: "in" as const, signal: new AbortController().signal };

function fake(answers: ((request: Request, body: string) => Response)[]) {
  const seen: {
    method: string;
    url: string;
    body: string;
    key: string | null;
  }[] = [];
  const port = createAftershipTrackingPort({
    env: { AFTERSHIP_API_KEY: "k" },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const body = await request.text();
      seen.push({
        method: request.method,
        url: request.url,
        body,
        key: request.headers.get("as-api-key"),
      });
      const answer = answers[seen.length - 1];
      return answer
        ? answer(request, body)
        : new Response(null, { status: 500 });
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

describe("AfterShip Tracking", () => {
  it("creates a tracking with the number and the courier's slug, and reads its checkpoints", async () => {
    const { port, seen } = fake([
      () =>
        Response.json(
          {
            data: {
              id: "t1",
              tag: "InTransit",
              courier_estimated_delivery_date: {
                estimated_delivery_date: "2026-11-07",
              },
              checkpoints: [
                {
                  checkpoint_time: "2026-11-03T10:00:00+05:30",
                  tag: "InfoReceived",
                  message: "Manifested",
                  city: "Gurugram",
                },
                {
                  checkpoint_time: "2026-11-04T09:00:00+05:30",
                  tag: "InTransit",
                  message: "Dispatched",
                  city: "Bengaluru",
                },
              ],
            },
          },
          { status: 201 }
        ),
    ]);
    const reading = await port.track(
      { carrier: "delhivery", trackingNumber: "1234567890123" },
      ctl
    );
    expect(seen[0]).toMatchObject({
      method: "POST",
      url: "https://api.aftership.com/tracking/2025-07/trackings",
      key: "k",
    });
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({
      tracking_number: "1234567890123",
      slug: "delhivery",
    });
    expect(reading).toMatchObject({
      carrier: "delhivery",
      stage: "in_transit",
      estimatedDelivery: "2026-11-07",
      events: [
        { where: "Bengaluru", stage: "in_transit" },
        { where: "Gurugram", stage: "label_created" },
      ],
      source: "aftership-tracking",
    });
    expect(seen).toHaveLength(1);
  });

  it("finds a tracking that already exists, and deletes it once delivered", async () => {
    const { port, seen } = fake([
      () => Response.json({ meta: { code: 4003 } }, { status: 409 }),
      () =>
        Response.json({
          data: {
            trackings: [
              {
                id: "t9",
                tag: "Delivered",
                shipment_delivery_date: "2026-11-05T12:00:00+10:00",
                checkpoints: [],
              },
            ],
          },
        }),
      () => Response.json({ data: { id: "t9" } }),
    ]);
    const reading = await port.track(
      { carrier: "auspost", trackingNumber: "LX123456789AU" },
      ctl
    );
    expect(seen[1]?.url).toBe(
      "https://api.aftership.com/tracking/2025-07/trackings?tracking_numbers=LX123456789AU&slug=australia-post"
    );
    expect(seen[2]).toMatchObject({
      method: "DELETE",
      url: "https://api.aftership.com/tracking/2025-07/trackings/t9",
    });
    expect(reading).toMatchObject({
      stage: "delivered",
      deliveredAt: "2026-11-05T12:00:00+10:00",
    });
  });

  it("fails loud when AfterShip will not take it", async () => {
    await expect(
      fake([() => new Response(null, { status: 401 })]).port.track(
        { carrier: "ups", trackingNumber: "1Z" },
        ctl
      )
    ).rejects.toThrow("AfterShip answered 401");
  });
});
