/**
 * Duffel's flights wire, against a fake that answers in Duffel's own shapes. Made-up airlines,
 * routes and people throughout.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import { createDuffelPort, minutesOf } from "../port";

interface Seen {
  readonly method: string;
  readonly url: URL;
  readonly headers: Headers;
  readonly body: unknown;
}

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

interface OfferExtra {
  readonly partial?: boolean;
  readonly payment_requirements?: {
    readonly requires_instant_payment: boolean;
    readonly payment_required_by?: string;
  };
}

function offer(id: string, amount: string, extra: OfferExtra = {}) {
  return {
    id,
    total_amount: amount,
    total_currency: "USD",
    expires_at: "2026-12-01T00:00:00Z",
    owner: { name: "Duffel Airways" },
    slices: [
      {
        duration: "PT3H5M",
        segments: [
          {
            departing_at: "2026-12-04T08:00:00",
            arriving_at: "2026-12-04T09:10:00",
            marketing_carrier: { iata_code: "ZZ", name: "Duffel Airways" },
            marketing_carrier_flight_number: "101",
          },
          {
            departing_at: "2026-12-04T09:55:00",
            arriving_at: "2026-12-04T11:05:00",
            marketing_carrier: { iata_code: "ZZ", name: "Duffel Airways" },
            marketing_carrier_flight_number: "202",
          },
        ],
      },
    ],
    passengers: [{ id: "pas_1" }],
    conditions: { refund_before_departure: { allowed: false } },
    ...extra,
  };
}

function fake(answer: (seen: Seen) => object, clock = { now: 0, step: 0 }) {
  const seen: Seen[] = [];
  const port = createDuffelPort({
    env: { DUFFEL_API_TOKEN: "duffel_test_x" },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const text = await request.text();
      const entry: Seen = {
        method: request.method,
        url: new URL(request.url),
        headers: request.headers,
        body: text ? JSON.parse(text) : undefined,
      };
      seen.push(entry);
      clock.now += clock.step;
      return Response.json(answer(entry));
    },
    now: () => clock.now,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

const search = { from: "JFK", to: "ORD", departOn: "2026-12-04", adults: 1 };

describe("a Duffel flight search", () => {
  it("asks every airline for nine seconds and comes back with what answered, cheapest first", async () => {
    const { port, seen } = fake(() => ({
      data: { offers: [offer("off_b", "240.00"), offer("off_a", "199.99")] },
    }));
    const found = await port.search({ ...search, adults: 2, maxStops: 1 }, ctl);
    const [request] = seen;
    expect(request?.url.pathname).toBe("/air/offer_requests");
    expect(request?.url.searchParams.get("supplier_timeout")).toBe("9000");
    expect(request?.url.searchParams.get("return_offers")).toBe("true");
    expect(request?.headers.get("duffel-version")).toBe("v2");
    expect(request?.body).toEqual({
      data: {
        slices: [
          { origin: "JFK", destination: "ORD", departure_date: "2026-12-04" },
        ],
        passengers: [{ type: "adult" }, { type: "adult" }],
        cabin_class: "economy",
        max_connections: 1,
      },
    });
    expect(found.offers.map((item) => item.id)).toEqual(["off_a", "off_b"]);
    expect(found.offers[0]).toMatchObject({
      price: { amountMinor: 19_999, currency: "USD" },
      durationMinutes: 185,
      stops: 1,
      completion: "api",
      terms: "non-refundable",
      title: "Duffel Airways ZZ 101",
    });
    expect(found.partial).toBe(false);
  });

  it("says not every airline answered when the search ran as long as they were given", async () => {
    const { port } = fake(
      () => ({ data: { offers: [offer("off_a", "99.00")] } }),
      { now: 0, step: 9500 }
    );
    expect((await port.search(search, ctl)).partial).toBe(true);
  });

  it("shows a partial offer and never offers to book it as it stands", async () => {
    const { port } = fake(() => ({
      data: { offers: [offer("off_p", "80.00", { partial: true })] },
    }));
    expect((await port.search(search, ctl)).offers[0]).toMatchObject({
      partial: true,
      completion: "link",
    });
  });

  it("reads Duffel's durations", () => {
    expect(minutesOf("PT2H35M")).toBe(155);
    expect(minutesOf("P1DT1H")).toBe(1500);
    expect(minutesOf(null)).toBeUndefined();
  });
});

const traveller = {
  givenName: "Sam",
  familyName: "Sample",
  bornOn: "1990-01-01",
  title: "mr" as const,
  gender: "m" as const,
  email: "sam@example.invalid",
  phone: "+15555550100",
};

const booking = {
  offerId: "off_a",
  travellers: [traveller],
  approved: { amountMinor: 19_999, currency: "USD" },
  idempotencyKey: "approval-hash",
  payFromBalance: false,
};

const order = (awaiting: boolean) => ({
  data: {
    id: "ord_1",
    booking_reference: "SMPL01",
    total_amount: "199.99",
    total_currency: "USD",
    payment_status: {
      awaiting_payment: awaiting,
      payment_required_by: awaiting ? "2026-12-02T00:00:00Z" : null,
    },
  },
});

describe("a Duffel booking", () => {
  const holdable = offer("off_a", "199.99", {
    payment_requirements: {
      requires_instant_payment: false,
      payment_required_by: "2026-12-02T00:00:00Z",
    },
  });
  const payNow = offer("off_a", "199.99", {
    payment_requirements: { requires_instant_payment: true },
  });

  it("holds a fare that can be held, paying nothing, for exactly the approved price", async () => {
    const { port, seen } = fake((request) =>
      request.url.pathname === "/air/orders" ? order(true) : { data: holdable }
    );
    const receipt = await port.book(booking, ctl);
    expect(
      seen.map((request) => `${request.method} ${request.url.pathname}`)
    ).toEqual(["GET /air/offers/off_a", "POST /air/orders"]);
    expect(seen[1]?.body).toMatchObject({
      data: {
        type: "hold",
        selected_offers: ["off_a"],
        passengers: [{ id: "pas_1", given_name: "Sam", family_name: "Sample" }],
      },
    });
    expect(JSON.stringify(seen[1]?.body)).not.toContain("payments");
    expect(receipt).toEqual({
      orderId: "ord_1",
      reference: "SMPL01",
      status: "held",
      total: { amountMinor: 19_999, currency: "USD" },
      payBy: "2026-12-02T00:00:00Z",
      supplier: "Duffel Airways",
    });
  });

  it("books nothing when the price is not the one approved", async () => {
    const { port, seen } = fake(() => ({ data: holdable }));
    await expect(
      port.book(
        { ...booking, approved: { amountMinor: 18_000, currency: "USD" } },
        ctl
      )
    ).rejects.toMatchObject({ code: "booking.price_changed" });
    expect(seen).toHaveLength(1);
  });

  it("books nothing that must be paid at once where the market does not pay from a balance", async () => {
    const { port, seen } = fake(() => ({ data: payNow }));
    const attempt = port.book(booking, ctl);
    await expect(attempt).rejects.toBeInstanceOf(PortError);
    await expect(attempt).rejects.toMatchObject({
      code: "booking.needs_payment",
    });
    expect(seen).toHaveLength(1);
  });

  it("pays from the balance only where the market allows, for the approved total", async () => {
    const { port, seen } = fake((request) =>
      request.url.pathname === "/air/orders" ? order(false) : { data: payNow }
    );
    const receipt = await port.book({ ...booking, payFromBalance: true }, ctl);
    expect(seen[1]?.body).toMatchObject({
      data: {
        type: "instant",
        payments: [{ type: "balance", amount: "199.99", currency: "USD" }],
      },
    });
    expect(receipt.status).toBe("confirmed");
  });

  it("refuses a partial offer before anything is ordered", async () => {
    const { port, seen } = fake(() => ({
      data: offer("off_p", "80.00", { partial: true }),
    }));
    await expect(
      port.book({ ...booking, offerId: "off_p", payFromBalance: true }, ctl)
    ).rejects.toBeInstanceOf(PortUnsupportedError);
    expect(seen).toHaveLength(1);
  });
});
