/**
 * Booking.com's Demand API 3.2 in its own wire format, in memory (round 2, BT), from its OpenAPI
 * description (read 2026-11-14): accommodations search and availability, orders preview (price,
 * cancellation schedule, payment timings, order token), create, details, modify (dates) and cancel.
 * Every request must carry `Authorization: Bearer` and `X-Affiliate-Id`. Made-up hotel and people.
 * Nothing here reaches Booking.com.
 */
import { z } from "zod";

const bodySchema = z.looseObject({
  checkin: z.string().optional(),
  checkout: z.string().optional(),
  order: z.string().optional(),
  order_token: z.string().optional(),
  orders: z.array(z.string()).optional(),
  accommodation: z
    .union([
      z.number(),
      z.looseObject({
        checkin: z.string().optional(),
        checkout: z.string().optional(),
      }),
    ])
    .optional(),
  payment: z.looseObject({ timing: z.string().optional() }).optional(),
  modification: z
    .looseObject({
      accommodation: z.looseObject({
        change: z.looseObject({ checkin: z.string(), checkout: z.string() }),
      }),
    })
    .optional(),
});

const nightsOf = (checkin: string, checkout: string) =>
  Math.max(
    1,
    Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86_400_000)
  );

const schedule = (checkin: string, total: number) => [
  { from: "booking", price: { accommodation_currency: 0, booker_currency: 0 } },
  {
    from: new Date(
      Date.parse(`${checkin}T00:00:00Z`) - 2 * 86_400_000
    ).toISOString(),
    price: { accommodation_currency: total, booker_currency: total },
  },
];

export interface FakeBookingDemandOptions {
  readonly now: () => number;
  readonly apiKey: string;
  readonly affiliateId: string;
  /** Whether the room may be paid at the property with no card. */
  readonly payAtProperty: boolean;
}

interface Order {
  id: string;
  reservation: string;
  checkin: string;
  checkout: string;
  status: string;
  total: number;
}

export function createFakeBookingDemand(options: FakeBookingDemandOptions) {
  const orders = new Map<string, Order>();
  const tokens = new Map<
    string,
    { checkin: string; checkout: string; total: number }
  >();
  const seen: { path: string; body: z.infer<typeof bodySchema> }[] = [];
  let counter = 0;
  let nightly = 95;

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = bodySchema.parse(JSON.parse((await request.text()) || "{}"));
    seen.push({ path: url.pathname, body });
    if (
      request.headers.get("authorization") !== `Bearer ${options.apiKey}` ||
      request.headers.get("x-affiliate-id") !== options.affiliateId
    ) {
      return Response.json(
        { errors: [{ id: "unauthorized" }] },
        { status: 401 }
      );
    }
    const path = url.pathname.replace(/^\/3\.2/u, "");
    if (path === "/accommodations/search") {
      const checkin = body.checkin ?? "";
      const checkout = body.checkout ?? "";
      const total = nightly * nightsOf(checkin, checkout);
      return Response.json({
        request_id: "r1",
        data: [
          {
            id: 77001,
            currency: { accommodation: "USD", booker: "USD" },
            deep_link_url: "https://www.booking.com/hotel/test/harbour.html",
            products: [
              {
                id: "77001_1_0_1_0",
                policies: {
                  cancellation: {
                    free_cancellation_until: new Date(
                      Date.parse(`${checkin}T00:00:00Z`) - 2 * 86_400_000
                    ).toISOString(),
                    type: "free_cancellation",
                  },
                },
                price: {
                  total: {
                    accommodation_currency: total,
                    booker_currency: total,
                  },
                },
              },
            ],
          },
        ],
      });
    }
    if (path === "/orders/preview") {
      const accommodation =
        body.accommodation instanceof Object
          ? body.accommodation
          : { checkin: "", checkout: "" };
      const total =
        nightly *
        nightsOf(accommodation.checkin ?? "", accommodation.checkout ?? "");
      const token = `ot_${String(++counter)}`;
      tokens.set(token, {
        checkin: accommodation.checkin ?? "",
        checkout: accommodation.checkout ?? "",
        total,
      });
      return Response.json({
        request_id: "r2",
        data: {
          accommodation: {
            id: 77001,
            currency: { accommodation: "USD", booker: "USD" },
            general_policies: {
              payment: options.payAtProperty
                ? { pay_at_the_property: { dates: [], method_required: false } }
                : { pay_online_now: { dates: [], method_required: true } },
            },
            price: {
              total: { accommodation_currency: total, booker_currency: total },
            },
            products: [
              {
                id: "77001_1_0_1_0",
                policies: {
                  cancellation: schedule(accommodation.checkin ?? "", total),
                },
              },
            ],
          },
          order_token: token,
        },
      });
    }
    if (path === "/orders/create") {
      const token = tokens.get(body.order_token ?? "");
      if (!token)
        return Response.json(
          { errors: [{ id: "invalid_order_token" }] },
          { status: 400 }
        );
      if (
        !options.payAtProperty ||
        body.payment?.timing !== "pay_at_the_property"
      ) {
        return Response.json(
          { errors: [{ id: "payment_required" }] },
          { status: 400 }
        );
      }
      const id = String(9_000_000 + ++counter);
      orders.set(id, {
        id,
        reservation: String(4_100_000_000 + counter),
        checkin: token.checkin,
        checkout: token.checkout,
        status: "booked",
        total: token.total,
      });
      const made = orders.get(id);
      return Response.json({
        request_id: "r3",
        data: {
          order: id,
          accommodation: { reservation: made?.reservation, pincode: "1234" },
        },
      });
    }
    if (path === "/orders/details/accommodations") {
      const ids = body.orders ?? [];
      return Response.json({
        request_id: "r4",
        data: ids.flatMap((id) => {
          const order = orders.get(id);
          return order
            ? [
                {
                  id: order.id,
                  accommodation: 77001,
                  reservation: order.reservation,
                  status: order.status,
                  checkin: order.checkin,
                  checkout: order.checkout,
                  currency: { accommodation: "USD", booker: "USD" },
                  price: {
                    total: {
                      accommodation_currency: order.total,
                      booker_currency: order.total,
                    },
                  },
                  products: [
                    {
                      policies: {
                        cancellation: schedule(order.checkin, order.total),
                      },
                    },
                  ],
                },
              ]
            : [];
        }),
      });
    }
    if (path === "/accommodations/availability") {
      const total = nightly * nightsOf(body.checkin ?? "", body.checkout ?? "");
      return Response.json({
        request_id: "r5",
        data: {
          id: 77001,
          products: [
            {
              id: "77001_1_0_1_0",
              price: {
                total: {
                  accommodation_currency: total,
                  booker_currency: total,
                },
              },
            },
          ],
        },
      });
    }
    if (path === "/orders/modify") {
      const order = orders.get(body.order ?? "");
      const change = body.modification?.accommodation.change;
      if (!order || !change)
        return Response.json(
          { errors: [{ id: "not_found" }] },
          { status: 404 }
        );
      order.checkin = change.checkin;
      order.checkout = change.checkout;
      order.total = nightly * nightsOf(change.checkin, change.checkout);
      return Response.json({
        modification: {
          accommodation: { new_price: order.total, status: "successful" },
        },
      });
    }
    if (path === "/orders/cancel") {
      const order = orders.get(body.order ?? "");
      if (!order)
        return Response.json(
          { errors: [{ id: "not_found" }] },
          { status: 404 }
        );
      order.status = "cancelled_by_guest";
      return Response.json({
        request_id: "r6",
        data: { status: "successful" },
      });
    }
    return Response.json({ errors: [{ id: "not_found" }] }, { status: 404 });
  }

  return {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      handle(new Request(input, init)),
    seen,
    orders,
    reprice: (perNight: number) => {
      nightly = perNight;
    },
  };
}
