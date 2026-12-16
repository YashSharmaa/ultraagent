/** Duffel Stays, against a fake in its own shapes. Made-up hotels and guests. */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { createDuffelStaysPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

interface Wire {
  readonly dueThere?: string | undefined;
  readonly refundUntil?: string | undefined;
}

function fake(wire: Wire = {}) {
  const seen: { path: string; body: unknown }[] = [];
  const port = createDuffelStaysPort({
    env: { DUFFEL_API_TOKEN: "duffel_test_x" },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      const body: unknown = await request.json();
      seen.push({ path, body });
      if (path === "/stays/search") {
        return Response.json({
          data: {
            results: [
              {
                id: "srr_1",
                cheapest_rate_total_amount: "310.00",
                cheapest_rate_currency: "USD",
                check_in_date: "2026-12-04",
                check_out_date: "2026-12-06",
                accommodation: {
                  name: "Sample Hotel",
                  review_score: 8.8,
                  location: {
                    address: {
                      line_one: "2 Sample Ave",
                      city_name: "San Francisco",
                    },
                  },
                },
              },
            ],
          },
        });
      }
      if (path.endsWith("/fetch_all_rates")) {
        return Response.json({
          data: {
            accommodation: {
              rooms: [
                {
                  rates: [
                    {
                      id: "rat_2",
                      total_amount: "330.00",
                      total_currency: "USD",
                    },
                    {
                      id: "rat_1",
                      total_amount: "310.00",
                      total_currency: "USD",
                      due_at_accommodation_amount: wire.dueThere ?? null,
                      due_at_accommodation_currency: "USD",
                      cancellation_timeline: wire.refundUntil
                        ? [
                            {
                              refund_amount: "310.00",
                              currency: "USD",
                              before: wire.refundUntil,
                            },
                          ]
                        : [],
                    },
                  ],
                },
              ],
            },
          },
        });
      }
      if (path === "/stays/quotes") {
        return Response.json({
          data: {
            id: "quo_1",
            total_amount: "310.00",
            total_currency: "USD",
            due_at_accommodation_amount: wire.dueThere ?? null,
            due_at_accommodation_currency: "USD",
          },
        });
      }
      return Response.json({
        data: { id: "bok_1", reference: "SMPLH1", status: "confirmed" },
      });
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

describe("a Duffel Stays search and booking", () => {
  it("searches by radius and reads each hotel's cheapest rate", async () => {
    const { port, seen } = fake();
    const found = await port.search(
      {
        near: "Union Square",
        point: { latitude: 37.79, longitude: -122.4 },
        checkIn: "2026-12-04",
        checkOut: "2026-12-06",
        guests: 2,
        rooms: 1,
      },
      ctl
    );
    expect(seen[0]?.body).toMatchObject({
      data: {
        location: { radius: 5, geographic_coordinates: { latitude: 37.79 } },
      },
    });
    expect(found.offers[0]).toMatchObject({
      title: "Sample Hotel",
      price: { amountMinor: 31_000, currency: "USD" },
      rating: 4.4,
      completion: "api",
    });
  });

  it("passes a search with no point to the next in the chain", async () => {
    const { port } = fake();
    await expect(
      port.search(
        {
          near: "x",
          checkIn: "2026-12-04",
          checkOut: "2026-12-06",
          guests: 1,
          rooms: 1,
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "stays.no_point", retryable: true });
  });

  it("quotes the cheapest rate and books it only at the approved price, and only where paying is allowed", async () => {
    const { port, seen } = fake();
    const request = {
      offerId: "srr_1",
      travellers: [
        {
          givenName: "Sam",
          familyName: "Sample",
          email: "sam@example.invalid",
          phone: "+12025550147",
        },
      ],
      approved: { amountMinor: 31_000, currency: "USD" },
      idempotencyKey: "h",
      payFromBalance: true,
    };
    await expect(
      port.book({ ...request, payFromBalance: false }, ctl)
    ).rejects.toMatchObject({
      code: "booking.needs_payment",
    });
    await expect(
      port.book(
        { ...request, approved: { amountMinor: 30_000, currency: "USD" } },
        ctl
      )
    ).rejects.toMatchObject({ code: "booking.price_changed" });
    const receipt = await port.book(request, ctl);
    expect(receipt).toMatchObject({
      orderId: "bok_1",
      reference: "SMPLH1",
      status: "confirmed",
    });
    expect(seen.findLast(({ path }) => path === "/stays/quotes")?.body).toEqual(
      {
        data: { rate_id: "rat_1" },
      }
    );
  });

  const guest = {
    givenName: "Sam",
    familyName: "Sample",
    email: "sam@example.invalid",
    phone: "+12025550147",
  };
  const booking = {
    offerId: "srr_1",
    travellers: [guest],
    idempotencyKey: "h",
    payFromBalance: true,
  };

  it("books at the whole price, a fee paid at the hotel included, and says so on the receipt", async () => {
    const { port, seen } = fake({ dueThere: "45.00" });
    await expect(
      port.book(
        { ...booking, approved: { amountMinor: 31_000, currency: "USD" } },
        ctl
      )
    ).rejects.toMatchObject({ code: "booking.price_changed" });
    const receipt = await port.book(
      { ...booking, approved: { amountMinor: 35_500, currency: "USD" } },
      ctl
    );
    expect(receipt).toMatchObject({
      total: { amountMinor: 35_500, currency: "USD" },
      fees: [
        {
          label: "paid at the hotel",
          amount: { amountMinor: 4500, currency: "USD" },
        },
      ],
    });
    expect(
      seen.findLast(({ path }) => path === "/stays/bookings")?.body
    ).toEqual({
      data: {
        quote_id: "quo_1",
        guests: [{ given_name: "Sam", family_name: "Sample" }],
        email: "sam@example.invalid",
        phone_number: "+12025550147",
      },
    });
  });

  it("books only while the free cancellation they were shown still holds", async () => {
    const approved = { amountMinor: 31_000, currency: "USD" };
    const holds = fake({ refundUntil: "2026-12-01T23:59:00Z" });
    expect(
      await holds.port.book(
        { ...booking, approved, approvedCancelBy: "2026-12-01T12:00:00Z" },
        ctl
      )
    ).toMatchObject({ cancelBy: "2026-12-01T23:59:00Z" });
    const shorter = fake({ refundUntil: "2026-11-28T23:59:00Z" });
    await expect(
      shorter.port.book(
        { ...booking, approved, approvedCancelBy: "2026-12-01T12:00:00Z" },
        ctl
      )
    ).rejects.toMatchObject({ code: "booking.terms_changed" });
    expect(shorter.seen.some(({ path }) => path === "/stays/bookings")).toBe(
      false
    );
  });

  it("asks Duffel for nothing it would refuse: no booking without the lead guest's email and phone", async () => {
    const { port, seen } = fake();
    await expect(
      port.book(
        {
          ...booking,
          travellers: [{ givenName: "Sam", familyName: "Sample" }],
          approved: { amountMinor: 31_000, currency: "USD" },
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "booking.travellers" });
    expect(seen.some(({ path }) => path === "/stays/bookings")).toBe(false);
  });

  it("sends a search nothing about who is staying", async () => {
    const { port, seen } = fake();
    await port.search(
      {
        near: "Union Square",
        point: { latitude: 37.79, longitude: -122.4 },
        checkIn: "2026-12-04",
        checkOut: "2026-12-06",
        guests: 2,
        rooms: 1,
      },
      ctl
    );
    expect(JSON.stringify(seen[0]?.body)).not.toMatch(/sam|sample|@|\+1/iu);
  });
});
