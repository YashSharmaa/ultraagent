/**
 * Duffel's v2 flights API in its own wire format, in memory, for a booking's whole life (round 2,
 * BT): offer requests, offers, orders (hold and instant), payments for holds, order change requests,
 * change offers and changes, and order cancellations, as Duffel's reference describes them (read
 * 2026-11-14). It keeps its own clock, so a hold past `payment_required_by` is refused with
 * Duffel's `past_payment_required_by_date`, and a payment for any other amount with `price_changed`.
 * Made-up airline (Duffel's own test airline, ZZ), routes and people. Nothing here reaches Duffel.
 */
import { z } from "zod";

const bodySchema = z
  .looseObject({
    data: z
      .looseObject({
        type: z.string().optional(),
        order_id: z.string().optional(),
        selected_offers: z.array(z.string()).optional(),
        selected_order_change_offer: z.string().optional(),
        passengers: z.array(z.json()).optional(),
        payments: z.array(z.looseObject({ amount: z.string() })).optional(),
        payment: z
          .looseObject({
            amount: z.string().optional(),
            currency: z.string().optional(),
          })
          .optional(),
        // An offer request sends a list of slices; a change request sends what to remove and add.
        slices: z
          .union([
            z.array(z.json()),
            z.looseObject({
              add: z
                .array(z.looseObject({ departure_date: z.string() }))
                .optional(),
            }),
          ])
          .optional(),
      })
      .default({}),
  })
  .default({ data: {} });

const refuse = (status: number, code: string) =>
  Response.json({ errors: [{ code, type: "validation_error" }] }, { status });

export interface FakeDuffelOptions {
  /** Epoch ms, read on every request. */
  readonly now: () => number;
}

interface Offer {
  id: string;
  total_amount: string;
  total_currency: string;
  expires_at: string;
  instant: boolean;
  payment_required_by: string;
  refund: { allowed: boolean; penalty_amount?: string } | null;
  change: { allowed: boolean; penalty_amount?: string } | null;
  departDate: string;
  passengers: number;
}

interface Order {
  id: string;
  booking_reference: string;
  offer: Offer;
  total_amount: string;
  awaiting_payment: boolean;
  payment_required_by: string | null;
  cancelled_at: string | null;
  departDate: string;
  passengers: readonly unknown[];
}

const iso = (ms: number) => new Date(ms).toISOString();

function slice(id: string, date: string) {
  return {
    id,
    origin: { iata_code: "JFK" },
    destination: { iata_code: "ORD" },
    duration: "PT2H30M",
    segments: [
      {
        departing_at: `${date}T08:00:00Z`,
        arriving_at: `${date}T10:30:00Z`,
        origin: { iata_code: "JFK" },
        destination: { iata_code: "ORD" },
        marketing_carrier: { iata_code: "ZZ", name: "Duffel Airways" },
        marketing_carrier_flight_number: "101",
      },
    ],
  };
}

function conditions(offer: Offer) {
  const side = (rule: Offer["refund"]) =>
    rule === null
      ? null
      : {
          allowed: rule.allowed,
          penalty_amount: rule.penalty_amount ?? null,
          penalty_currency: rule.penalty_amount ? offer.total_currency : null,
        };
  return {
    refund_before_departure: side(offer.refund),
    change_before_departure: side(offer.change),
  };
}

function decimal(text: string) {
  return Math.round(Number(text) * 100);
}

function money(cents: number) {
  return (cents / 100).toFixed(2);
}

export function createFakeDuffelOrders(options: FakeDuffelOptions) {
  const offers = new Map<string, Offer>();
  const orders = new Map<string, Order>();
  const changeOffers = new Map<
    string,
    {
      orderId: string;
      newDate: string;
      change: number;
      penalty: number;
      expires_at: string;
    }
  >();
  const pendingChanges = new Map<string, string>();
  const cancellations = new Map<
    string,
    { orderId: string; refund: string; refundTo: string; confirmed: boolean }
  >();
  const seen: {
    method: string;
    path: string;
    body: z.infer<typeof bodySchema>;
    auth: string | null;
  }[] = [];
  let counter = 0;
  const next = (prefix: string) =>
    `${prefix}_${String(++counter).padStart(4, "0")}`;

  const offerJson = (offer: Offer) => ({
    id: offer.id,
    total_amount: offer.total_amount,
    total_currency: offer.total_currency,
    expires_at: offer.expires_at,
    owner: { name: "Duffel Airways", iata_code: "ZZ" },
    slices: [slice("sli_out", offer.departDate)],
    passengers: Array.from({ length: offer.passengers }, (_, index) => ({
      id: `pas_${String(index + 1)}`,
    })),
    payment_requirements: {
      requires_instant_payment: offer.instant,
      payment_required_by: offer.instant ? null : offer.payment_required_by,
      price_guarantee_expires_at: null,
    },
    conditions: conditions(offer),
  });

  const orderJson = (order: Order) => ({
    id: order.id,
    booking_reference: order.booking_reference,
    total_amount: order.total_amount,
    total_currency: order.offer.total_currency,
    cancelled_at: order.cancelled_at,
    live_mode: false,
    cabin_class: "economy",
    owner: { name: "Duffel Airways" },
    slices: [slice("sli_ord", order.departDate)],
    passengers: order.passengers,
    conditions: conditions(order.offer),
    payment_status: {
      awaiting_payment: order.awaiting_payment,
      payment_required_by: order.payment_required_by,
    },
  });

  /** Plant the offers a search answers with. */
  const plant = () => {
    const now = options.now();
    const hold: Offer = {
      id: next("off"),
      total_amount: "199.00",
      total_currency: "USD",
      expires_at: iso(now + 30 * 60_000),
      instant: false,
      payment_required_by: iso(now + 6 * 3_600_000),
      refund: { allowed: true, penalty_amount: "50.00" },
      change: { allowed: true, penalty_amount: "25.00" },
      departDate: "2026-12-04",
      passengers: 1,
    };
    const instant: Offer = {
      id: next("off"),
      total_amount: "149.00",
      total_currency: "USD",
      expires_at: iso(now + 30 * 60_000),
      instant: true,
      payment_required_by: iso(now),
      refund: { allowed: false },
      change: null,
      departDate: "2026-12-04",
      passengers: 1,
    };
    offers.set(hold.id, hold);
    offers.set(instant.id, instant);
  };

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const text = await request.text();
    const body = bodySchema.parse(text ? JSON.parse(text) : undefined);
    seen.push({
      method: request.method,
      path: url.pathname + url.search,
      body,
      auth: request.headers.get("authorization"),
    });
    const now = options.now();
    const { data } = body;
    const path = url.pathname;
    let match: RegExpExecArray | null;

    if (request.method === "POST" && path === "/air/offer_requests") {
      plant();
      return Response.json({
        data: { id: next("orq"), offers: [...offers.values()].map(offerJson) },
      });
    }
    if (
      request.method === "GET" &&
      (match = /^\/air\/offers\/(.+)$/u.exec(path))
    ) {
      const offer = offers.get(decodeURIComponent(match[1] ?? ""));
      if (!offer) return refuse(404, "not_found");
      return Response.json({ data: offerJson(offer) });
    }
    if (request.method === "POST" && path === "/air/orders") {
      const offer = offers.get(data.selected_offers?.[0] ?? "");
      if (!offer) return refuse(422, "offer_no_longer_available");
      if (Date.parse(offer.expires_at) <= now)
        return refuse(422, "offer_expired");
      const instant = data.type === "instant";
      if (instant) {
        const payment = data.payments?.[0];
        if (payment?.amount !== offer.total_amount)
          return refuse(422, "price_changed");
      } else if (offer.instant) {
        return refuse(422, "unsupported_order_type");
      }
      const order: Order = {
        id: next("ord"),
        booking_reference: `ZZ${String(counter).padStart(4, "0")}`,
        offer,
        total_amount: offer.total_amount,
        awaiting_payment: !instant,
        payment_required_by: instant ? null : offer.payment_required_by,
        cancelled_at: null,
        departDate: offer.departDate,
        passengers: data.passengers ?? [],
      };
      orders.set(order.id, order);
      return Response.json({ data: orderJson(order) }, { status: 201 });
    }
    if (
      request.method === "GET" &&
      (match = /^\/air\/orders\/(.+)$/u.exec(path))
    ) {
      const order = orders.get(decodeURIComponent(match[1] ?? ""));
      if (!order) return refuse(404, "not_found");
      return Response.json({ data: orderJson(order) });
    }
    if (request.method === "POST" && path === "/air/payments") {
      const order = orders.get(data.order_id ?? "");
      if (!order) return refuse(404, "not_found");
      if (order.cancelled_at) return refuse(422, "already_cancelled");
      if (!order.awaiting_payment) return refuse(422, "already_paid");
      if (
        order.payment_required_by &&
        Date.parse(order.payment_required_by) <= now
      ) {
        return refuse(422, "past_payment_required_by_date");
      }
      const { payment } = data;
      if (payment?.amount !== order.total_amount)
        return refuse(422, "price_changed");
      order.awaiting_payment = false;
      order.payment_required_by = null;
      return Response.json(
        {
          data: {
            id: next("pay"),
            order_id: order.id,
            status: "succeeded",
            amount: payment.amount,
            currency: payment.currency,
          },
        },
        { status: 201 }
      );
    }
    if (request.method === "POST" && path === "/air/order_change_requests") {
      const order = orders.get(data.order_id ?? "");
      if (!order) return refuse(404, "not_found");
      if (order.offer.change?.allowed !== true)
        return refuse(422, "order_change_not_possible");
      const add = Array.isArray(data.slices)
        ? undefined
        : data.slices?.add?.[0];
      if (!add) return refuse(422, "validation_error");
      const id = next("oco");
      const penalty = decimal(order.offer.change.penalty_amount ?? "0");
      const fareDifference = 30_00;
      changeOffers.set(id, {
        orderId: order.id,
        newDate: add.departure_date,
        change: penalty + fareDifference,
        penalty,
        expires_at: iso(now + 20 * 60_000),
      });
      const offer = changeOffers.get(id);
      return Response.json(
        {
          data: {
            id: next("ocr"),
            order_id: order.id,
            live_mode: false,
            order_change_offers: offer
              ? [
                  {
                    id,
                    expires_at: offer.expires_at,
                    change_total_amount: money(offer.change),
                    change_total_currency: "USD",
                    penalty_total_amount: money(offer.penalty),
                    penalty_total_currency: "USD",
                    new_total_amount: money(
                      decimal(order.total_amount) + offer.change
                    ),
                    new_total_currency: "USD",
                    slices: {
                      add: [slice("sli_new", offer.newDate)],
                      remove: [],
                    },
                    conditions: conditions(order.offer),
                  },
                ]
              : [],
          },
        },
        { status: 201 }
      );
    }
    if (request.method === "POST" && path === "/air/order_changes") {
      const offerId = data.selected_order_change_offer ?? "";
      const offer = changeOffers.get(offerId);
      if (!offer) return refuse(404, "not_found");
      const id = next("oce");
      pendingChanges.set(id, offerId);
      return Response.json(
        { data: { id, order_id: offer.orderId, expires_at: offer.expires_at } },
        { status: 201 }
      );
    }
    if (
      request.method === "POST" &&
      (match = /^\/air\/order_changes\/(.+)\/actions\/confirm$/u.exec(path))
    ) {
      const offerId = pendingChanges.get(decodeURIComponent(match[1] ?? ""));
      const offer =
        offerId === undefined ? undefined : changeOffers.get(offerId);
      const order = offer === undefined ? undefined : orders.get(offer.orderId);
      if (!offer || !order) return refuse(404, "not_found");
      if (Date.parse(offer.expires_at) <= now)
        return refuse(422, "order_change_offer_expired");
      if (offer.change > 0 && data.payment?.amount !== money(offer.change)) {
        return refuse(422, "price_changed");
      }
      order.total_amount = money(decimal(order.total_amount) + offer.change);
      order.departDate = offer.newDate;
      order.booking_reference = `ZZ${String(++counter).padStart(4, "0")}`;
      return Response.json({ data: { id: match[1], confirmed_at: iso(now) } });
    }
    if (request.method === "POST" && path === "/air/order_cancellations") {
      const order = orders.get(data.order_id ?? "");
      if (!order) return refuse(404, "not_found");
      if (order.cancelled_at) return refuse(422, "already_cancelled");
      const id = next("ore");
      const refund = order.awaiting_payment
        ? "0.00"
        : order.offer.refund?.allowed
          ? money(
              decimal(order.total_amount) -
                decimal(order.offer.refund.penalty_amount ?? "0")
            )
          : "0.00";
      const refundTo = order.awaiting_payment ? "awaiting_payment" : "balance";
      cancellations.set(id, {
        orderId: order.id,
        refund,
        refundTo,
        confirmed: false,
      });
      return Response.json(
        {
          data: {
            id,
            order_id: order.id,
            refund_amount: refund,
            refund_currency: "USD",
            refund_to: refundTo,
            expires_at: iso(now + 10 * 60_000),
            confirmed_at: null,
            live_mode: false,
          },
        },
        { status: 201 }
      );
    }
    if (
      request.method === "POST" &&
      (match = /^\/air\/order_cancellations\/(.+)\/actions\/confirm$/u.exec(
        path
      ))
    ) {
      const id = decodeURIComponent(match[1] ?? "");
      const cancellation = cancellations.get(id);
      const order =
        cancellation === undefined
          ? undefined
          : orders.get(cancellation.orderId);
      if (!cancellation || !order) return refuse(404, "not_found");
      cancellation.confirmed = true;
      order.cancelled_at = iso(now);
      return Response.json({
        data: {
          id,
          order_id: order.id,
          refund_amount: cancellation.refund,
          refund_currency: "USD",
          refund_to: cancellation.refundTo,
          confirmed_at: iso(now),
          live_mode: false,
        },
      });
    }
    return refuse(404, "not_found");
  }

  return {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      handle(new Request(input, init)),
    seen,
    offers,
    orders,
  };
}
