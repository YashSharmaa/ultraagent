/**
 * Duffel's flights API for a booking's whole life (round 2, BT): search, re-read an offer, hold or
 * book it, pay a hold, read the order back, change it through order change requests, and cancel it
 * through order cancellations, each from Duffel's v2 reference (read 2026-11-14). A test token
 * (`duffel_test_`) reaches Duffel's test mode, where nothing real is booked; any other token is
 * refused unless the caller passed `allowLive`, which the definition passes only when the founders'
 * live switch in `config/settings.ts` is on (cold audit 91).
 */
import { z } from "zod";
import {
  PortError,
  PortUnsupportedError,
  RequiredParamMissingError,
} from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { FlightQuery } from "@core/ports/booking/verticals";
import { decimalOf, money, sameMoney } from "@core/ports/travel-partner";
import type {
  ChangeQuote,
  FlightPartnerPort,
  OrderRef,
  PartnerMode,
  RuleSide,
  TravelOffer,
  TravelOrderState,
  TravelRules,
} from "@core/ports/travel-partner";

const base = "https://api.duffel.com";
const supplierTimeoutMs = 9000;
const searchLimitMs = supplierTimeoutMs + 6000;
const readLimitMs = 15_000;
const writeLimitMs = 120_000;

const amount = z.string().regex(/^-?\d+(?:\.\d+)?$/u);
const currency = z.string().regex(/^[A-Z]{3}$/u);

const conditionSchema = z
  .looseObject({
    allowed: z.boolean(),
    penalty_amount: amount.nullable().optional(),
    penalty_currency: currency.nullable().optional(),
  })
  .nullable()
  .optional();

const conditionsSchema = z
  .looseObject({
    refund_before_departure: conditionSchema,
    change_before_departure: conditionSchema,
  })
  .nullable()
  .optional();

const segmentSchema = z.looseObject({
  departing_at: z.string(),
  arriving_at: z.string(),
  origin: z.looseObject({ iata_code: z.string() }).optional(),
  destination: z.looseObject({ iata_code: z.string() }).optional(),
  marketing_carrier: z
    .looseObject({ iata_code: z.string().optional(), name: z.string() })
    .optional(),
  marketing_carrier_flight_number: z.string().optional(),
});

const sliceSchema = z.looseObject({
  id: z.string().optional(),
  origin: z.looseObject({ iata_code: z.string() }).optional(),
  destination: z.looseObject({ iata_code: z.string() }).optional(),
  duration: z.string().nullable().optional(),
  segments: z.array(segmentSchema).min(1),
});

const offerSchema = z.looseObject({
  id: z.string(),
  total_amount: amount,
  total_currency: currency,
  expires_at: z.string().optional(),
  partial: z.boolean().optional(),
  owner: z
    .looseObject({
      name: z.string(),
      iata_code: z.string().nullable().optional(),
      logo_symbol_url: z.string().nullable().optional(),
    })
    .optional(),
  slices: z.array(sliceSchema).min(1),
  passengers: z.array(z.looseObject({ id: z.string() })).default([]),
  payment_requirements: z
    .looseObject({
      requires_instant_payment: z.boolean(),
      payment_required_by: z.string().nullable().optional(),
      price_guarantee_expires_at: z.string().nullable().optional(),
    })
    .optional(),
  conditions: conditionsSchema,
});

const orderSchema = z.looseObject({
  id: z.string(),
  booking_reference: z.string(),
  total_amount: amount,
  total_currency: currency,
  cancelled_at: z.string().nullable().optional(),
  live_mode: z.boolean().optional(),
  cabin_class: z.string().optional(),
  owner: z.looseObject({ name: z.string() }).optional(),
  slices: z.array(sliceSchema).default([]),
  conditions: conditionsSchema,
  payment_status: z
    .looseObject({
      awaiting_payment: z.boolean().optional(),
      payment_required_by: z.string().nullable().optional(),
    })
    .optional(),
});

const changeOfferSchema = z.looseObject({
  id: z.string(),
  expires_at: z.string().optional(),
  change_total_amount: amount,
  change_total_currency: currency,
  penalty_total_amount: amount.nullable().optional(),
  penalty_total_currency: currency.nullable().optional(),
  new_total_amount: amount,
  new_total_currency: currency,
  slices: z.looseObject({ add: z.array(sliceSchema).default([]) }).optional(),
  conditions: conditionsSchema,
});

const changeRequestSchema = z.looseObject({
  data: z.looseObject({
    id: z.string(),
    order_change_offers: z.array(changeOfferSchema).default([]),
  }),
});

const cancellationSchema = z.looseObject({
  data: z.looseObject({
    id: z.string(),
    order_id: z.string(),
    refund_amount: amount.nullable().optional(),
    refund_currency: currency.nullable().optional(),
    refund_to: z.string().nullable().optional(),
    expires_at: z.string().nullable().optional(),
    confirmed_at: z.string().nullable().optional(),
  }),
});

const errorSchema = z.looseObject({
  errors: z
    .array(
      z.looseObject({
        code: z.string().optional(),
        type: z.string().optional(),
      })
    )
    .default([]),
});

/** Duffel's refusal codes the lifecycle answers differently, in its own words. */
const knownRefusals: ReadonlyMap<string, string> = new Map([
  ["past_payment_required_by_date", "booking.hold_expired"],
  ["price_changed", "booking.price_changed"],
  ["offer_no_longer_available", "booking.unavailable"],
  ["offer_expired", "booking.offer_expired"],
  ["already_paid", "booking.already_paid"],
  ["already_cancelled", "booking.already_cancelled"],
  ["schedule_changed", "booking.schedule_changed"],
]);

type DuffelOffer = z.infer<typeof offerSchema>;
type Conditions = z.infer<typeof conditionsSchema>;

function side(
  condition: z.infer<typeof conditionSchema>,
  until: string | undefined
): RuleSide {
  if (condition === null || condition === undefined) {
    return { allowed: "unknown" };
  }
  if (!condition.allowed) return { allowed: false };
  return {
    allowed: true,
    fee:
      condition.penalty_amount && condition.penalty_currency
        ? money(condition.penalty_amount, condition.penalty_currency)
        : undefined,
    until,
  };
}

function rulesOf(
  conditions: Conditions,
  departsAt: string | undefined,
  payment: { holdable: boolean; holdUntil?: string | undefined }
): TravelRules {
  const refund = side(conditions?.refund_before_departure, departsAt);
  return {
    refund,
    change: side(conditions?.change_before_departure, departsAt),
    // A refund with no penalty is free until departure.
    freeCancelUntil:
      refund.allowed === true && refund.fee?.amountMinor === 0
        ? departsAt
        : undefined,
    payment: payment.holdable ? "hold" : "now",
    holdUntil: payment.holdable ? payment.holdUntil : undefined,
  };
}

/** ISO 8601 durations as Duffel writes them, such as PT2H35M or P1DT1H. */
function minutesOf(duration: string | null | undefined) {
  if (!duration) return undefined;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/u.exec(duration);
  if (!match) return undefined;
  const [, days = "0", hours = "0", minutes = "0"] = match;
  return Number(days) * 1440 + Number(hours) * 60 + Number(minutes);
}

function asOffer(offer: DuffelOffer): TravelOffer {
  const first = offer.slices[0];
  const segments = first?.segments ?? [];
  const lead = segments[0];
  const last = offer.slices.at(-1)?.segments.at(-1);
  const carrier = lead?.marketing_carrier;
  const flight = [carrier?.iata_code, lead?.marketing_carrier_flight_number]
    .filter(Boolean)
    .join(" ");
  const holdable =
    offer.payment_requirements?.requires_instant_payment === false;
  const rules = rulesOf(offer.conditions, lead?.departing_at, {
    holdable,
    holdUntil: offer.payment_requirements?.payment_required_by ?? undefined,
  });
  const supplier = offer.owner?.name ?? "Duffel";
  return {
    id: offer.id,
    vertical: "flight",
    partner: "duffel-orders",
    title: [carrier?.name ?? supplier, flight].filter(Boolean).join(" "),
    supplier,
    logo: offer.owner?.logo_symbol_url ?? undefined,
    code: carrier?.iata_code ?? offer.owner?.iata_code ?? undefined,
    price: money(offer.total_amount, offer.total_currency),
    startsAt: lead?.departing_at,
    endsAt: last?.arriving_at,
    durationMinutes: minutesOf(first?.duration),
    stops: Math.max(0, segments.length - 1),
    completion: offer.partial ? "link" : "api",
    partial: offer.partial,
    expiresAt: offer.expires_at,
    cancelBy: rules.freeCancelUntil,
    rules,
    holdable,
    travellers: offer.passengers.length,
    handle: JSON.stringify({ passengers: offer.passengers.map((p) => p.id) }),
  };
}

const handleSchema = z.object({ passengers: z.array(z.string()) });

function defined(fields: Readonly<Record<string, string | undefined>>) {
  const kept: JsonObject = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

export function createDuffelOrdersPort(
  deps: AdapterDeps,
  options: { readonly allowLive: boolean } = { allowLive: false }
): FlightPartnerPort {
  const token = deps.env.DUFFEL_API_TOKEN?.trim() ?? "";
  const mode: PartnerMode = token.startsWith("duffel_test_") ? "test" : "live";

  const call = async <T>(
    path: string,
    init: { method: "GET" | "POST"; body?: JsonObject; limitMs: number },
    schema: z.ZodType<T>,
    ctl: Ctl
  ): Promise<T> => {
    if (!token) {
      throw new RequiredParamMissingError("duffel-orders", "DUFFEL_API_TOKEN");
    }
    if (mode === "live" && !options.allowLive) {
      throw new PortError(
        "travel.live_off",
        "Duffel live mode is switched off."
      );
    }
    const response = await deps
      .fetch(`${base}${path}`, {
        method: init.method,
        headers: {
          accept: "application/json",
          "accept-encoding": "gzip",
          "content-type": "application/json",
          "duffel-version": "v2",
          authorization: `Bearer ${token}`,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.any([
          ctl.signal,
          AbortSignal.timeout(init.limitMs),
        ]),
      })
      .catch((cause: unknown) => {
        throw new PortError("flights.unreachable", "Duffel did not answer.", {
          retryable: true,
          cause,
        });
      });
    if (response.status === 204) return schema.parse({});
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const code = errorSchema.safeParse(body).data?.errors[0]?.code ?? "";
      throw new PortError(
        knownRefusals.get(code) ?? "flights.status",
        `Duffel answered ${String(response.status)}${code ? ` (${code})` : ""}.`,
        { retryable: response.status >= 500 || response.status === 429 }
      );
    }
    const read = schema.safeParse(body);
    if (!read.success) {
      throw new PortError(
        "flights.unreadable",
        "Duffel answered something unreadable.",
        {
          retryable: init.method === "GET",
        }
      );
    }
    return read.data;
  };

  const getOffer = (id: string, ctl: Ctl) =>
    call(
      `/air/offers/${encodeURIComponent(id)}`,
      { method: "GET", limitMs: readLimitMs },
      z.looseObject({ data: offerSchema }),
      ctl
    );

  const getOrder = (id: string, ctl: Ctl) =>
    call(
      `/air/orders/${encodeURIComponent(id)}`,
      { method: "GET", limitMs: readLimitMs },
      z.looseObject({ data: orderSchema }),
      ctl
    );

  const stateOf = (order: z.infer<typeof orderSchema>): TravelOrderState => {
    const departsAt = order.slices[0]?.segments[0]?.departing_at;
    const payBy = order.payment_status?.payment_required_by ?? undefined;
    const awaiting = order.payment_status?.awaiting_payment === true;
    const lapsed =
      awaiting && payBy !== undefined && Date.parse(payBy) <= deps.now();
    const status = order.cancelled_at
      ? "cancelled"
      : lapsed
        ? "expired"
        : awaiting
          ? "held"
          : "confirmed";
    return {
      order: { orderId: order.id },
      reference: order.booking_reference,
      status,
      total: money(order.total_amount, order.total_currency),
      payBy: awaiting ? payBy : undefined,
      startsAt: departsAt,
      endsAt: order.slices.at(-1)?.segments.at(-1)?.arriving_at,
      rules: rulesOf(order.conditions, departsAt, {
        holdable: awaiting,
        holdUntil: payBy,
      }),
      partnerStatus: status,
      mode,
    };
  };

  const receiptOf = (order: z.infer<typeof orderSchema>) => {
    const state = stateOf(order);
    return {
      partner: "duffel-orders" as const,
      order: state.order,
      reference: state.reference,
      status: state.status,
      total: state.total ?? money(order.total_amount, order.total_currency),
      payBy: state.payBy,
      supplier: order.owner?.name ?? "Duffel",
      mode,
    };
  };

  return {
    partner: "duffel-orders",
    vertical: "flight",
    mode,
    books: false,
    can: { hold: true, payHold: true, change: true, cancel: true },

    async search(query: FlightQuery, ctl) {
      const slices = [
        {
          origin: query.from,
          destination: query.to,
          departure_date: query.departOn,
        },
        ...(query.returnOn
          ? [
              {
                origin: query.to,
                destination: query.from,
                departure_date: query.returnOn,
              },
            ]
          : []),
      ];
      const started = deps.now();
      const read = await call(
        `/air/offer_requests?return_offers=true&supplier_timeout=${String(supplierTimeoutMs)}`,
        {
          method: "POST",
          limitMs: searchLimitMs,
          body: {
            data: {
              slices,
              passengers: Array.from({ length: query.adults }, () => ({
                type: "adult",
              })),
              cabin_class: query.cabin ?? "economy",
              max_connections: query.maxStops ?? 1,
            },
          },
        },
        z.looseObject({
          data: z.looseObject({ offers: z.array(z.unknown()).default([]) }),
        }),
        ctl
      );
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      const offers = read.data.offers.flatMap((raw) => {
        const offer = offerSchema.safeParse(raw);
        return offer.success ? [asOffer(offer.data)] : [];
      });
      return {
        offers: offers.toSorted(
          (a, b) => a.price.amountMinor - b.price.amountMinor
        ),
        partial: deps.now() - started >= supplierTimeoutMs,
        attributions: [],
      };
    },

    async quote(offer: TravelOffer, ctl) {
      const read = await getOffer(offer.id, ctl);
      return { offer: asOffer(read.data), quotedAt: deps.now() };
    },

    book() {
      return Promise.reject(
        new PortUnsupportedError(
          "duffel-orders",
          "booking outside the travel desk"
        )
      );
    },

    async place(request, ctl) {
      const { offer } = request.quote;
      if (offer.partial)
        throw new PortUnsupportedError("duffel-orders", "a partial offer");
      if (!sameMoney(offer.price, request.approved)) {
        throw new PortError(
          "booking.price_changed",
          "The price is not the one approved."
        );
      }
      if (request.action === "hold" && !offer.holdable) {
        throw new PortError(
          "booking.needs_payment",
          "This fare must be paid at once."
        );
      }
      const passengers = handleSchema.parse(
        JSON.parse(offer.handle ?? "{}")
      ).passengers;
      if (passengers.length !== request.travellers.length) {
        throw new PortError(
          "booking.travellers",
          "The travellers do not match the offer."
        );
      }
      const data: JsonObject = {
        type: request.action === "hold" ? "hold" : "instant",
        selected_offers: [offer.id],
        passengers: passengers.map((id, index) => {
          const person = request.travellers[index];
          return defined({
            id,
            given_name: person?.givenName,
            family_name: person?.familyName,
            born_on: person?.bornOn,
            title: person?.title,
            gender: person?.gender,
            email: person?.email,
            phone_number: person?.phone,
          });
        }),
        metadata: { idempotency: request.idempotencyKey.slice(0, 50) },
      };
      if (request.action === "book") {
        data.payments = [
          {
            type: "balance",
            amount: decimalOf(
              request.approved.amountMinor,
              request.approved.currency
            ),
            currency: request.approved.currency,
          },
        ];
      }
      const made = await call(
        "/air/orders",
        { method: "POST", limitMs: writeLimitMs, body: { data } },
        z.looseObject({ data: orderSchema }),
        ctl
      );
      return receiptOf(made.data);
    },

    async payHold(request, ctl) {
      const current = (await getOrder(request.order.orderId, ctl)).data;
      if (
        !sameMoney(
          money(current.total_amount, current.total_currency),
          request.approved
        )
      ) {
        throw new PortError(
          "booking.price_changed",
          "The price is not the one approved."
        );
      }
      const paid = await call(
        "/air/payments",
        {
          method: "POST",
          limitMs: writeLimitMs,
          body: {
            data: {
              order_id: request.order.orderId,
              payment: {
                type: "balance",
                amount: decimalOf(
                  request.approved.amountMinor,
                  request.approved.currency
                ),
                currency: request.approved.currency,
              },
            },
          },
        },
        z.looseObject({ data: z.looseObject({ status: z.string() }) }),
        ctl
      );
      if (paid.data.status === "failed" || paid.data.status === "cancelled") {
        throw new PortError(
          "booking.payment_failed",
          "Duffel did not take the payment."
        );
      }
      return receiptOf((await getOrder(request.order.orderId, ctl)).data);
    },

    async retrieve(order: OrderRef, ctl) {
      return stateOf((await getOrder(order.orderId, ctl)).data);
    },

    async quoteChange(order, change, ctl) {
      const current = (await getOrder(order.orderId, ctl)).data;
      const dates = [change.departOn, change.returnOn];
      const remove: JsonObject[] = [];
      const add: JsonObject[] = [];
      current.slices.forEach((slice, index) => {
        const date = dates[index];
        if (date === undefined || slice.id === undefined) return;
        const origin =
          slice.origin?.iata_code ?? slice.segments[0]?.origin?.iata_code;
        const destination =
          slice.destination?.iata_code ??
          slice.segments.at(-1)?.destination?.iata_code;
        if (origin === undefined || destination === undefined) return;
        remove.push({ slice_id: slice.id });
        add.push({
          origin,
          destination,
          departure_date: date,
          cabin_class: current.cabin_class ?? "economy",
        });
      });
      if (add.length === 0) {
        throw new PortUnsupportedError(
          "duffel-orders",
          "a change with no new dates"
        );
      }
      const request = await call(
        "/air/order_change_requests",
        {
          method: "POST",
          limitMs: writeLimitMs,
          body: { data: { order_id: order.orderId, slices: { remove, add } } },
        },
        changeRequestSchema,
        ctl
      );
      let offers = request.data.order_change_offers;
      if (offers.length === 0) {
        const listed = await call(
          `/air/order_change_offers?order_change_request_id=${encodeURIComponent(request.data.id)}`,
          { method: "GET", limitMs: readLimitMs },
          z.looseObject({ data: z.array(changeOfferSchema).default([]) }),
          ctl
        );
        offers = listed.data;
      }
      const chosen = offers.toSorted(
        (a, b) =>
          money(a.change_total_amount, a.change_total_currency).amountMinor -
          money(b.change_total_amount, b.change_total_currency).amountMinor
      )[0];
      if (chosen === undefined) {
        throw new PortError(
          "booking.no_change_offer",
          "The airline offered no change on those dates."
        );
      }
      const departsAt = chosen.slices?.add[0]?.segments[0]?.departing_at;
      const quote: ChangeQuote = {
        id: chosen.id,
        order: { orderId: order.orderId },
        change,
        penalty:
          chosen.penalty_total_amount && chosen.penalty_total_currency
            ? money(chosen.penalty_total_amount, chosen.penalty_total_currency)
            : undefined,
        difference: money(
          chosen.change_total_amount,
          chosen.change_total_currency
        ),
        newTotal: money(chosen.new_total_amount, chosen.new_total_currency),
        newStartsAt: departsAt,
        newEndsAt: chosen.slices?.add.at(-1)?.segments.at(-1)?.arriving_at,
        expiresAt: chosen.expires_at,
        rules: chosen.conditions
          ? rulesOf(chosen.conditions, departsAt, { holdable: false })
          : undefined,
      };
      return quote;
    },

    async confirmChange(request, ctl) {
      const { quote } = request;
      if (!sameMoney(quote.difference, request.approved)) {
        throw new PortError(
          "booking.price_changed",
          "The change is not the one approved."
        );
      }
      const pending = await call(
        "/air/order_changes",
        {
          method: "POST",
          limitMs: writeLimitMs,
          body: { data: { selected_order_change_offer: quote.id } },
        },
        z.looseObject({ data: z.looseObject({ id: z.string() }) }),
        ctl
      );
      const confirm: JsonObject =
        quote.difference.amountMinor > 0
          ? {
              payment: {
                type: "balance",
                amount: decimalOf(
                  quote.difference.amountMinor,
                  quote.difference.currency
                ),
                currency: quote.difference.currency,
              },
            }
          : {};
      await call(
        `/air/order_changes/${encodeURIComponent(pending.data.id)}/actions/confirm`,
        { method: "POST", limitMs: writeLimitMs, body: { data: confirm } },
        z.looseObject({
          data: z.looseObject({
            confirmed_at: z.string().nullable().optional(),
          }),
        }),
        ctl
      );
      return receiptOf((await getOrder(quote.order.orderId, ctl)).data);
    },

    async quoteCancel(order, ctl) {
      const made = await call(
        "/air/order_cancellations",
        {
          method: "POST",
          limitMs: writeLimitMs,
          body: { data: { order_id: order.orderId } },
        },
        cancellationSchema,
        ctl
      );
      const quote = made.data;
      return {
        id: quote.id,
        order: { orderId: order.orderId },
        refund:
          quote.refund_amount && quote.refund_currency
            ? money(quote.refund_amount, quote.refund_currency)
            : undefined,
        refundTo:
          quote.refund_to === "awaiting_payment"
            ? undefined
            : (quote.refund_to ?? undefined),
        nothingPaid: quote.refund_to === "awaiting_payment",
        expiresAt: quote.expires_at ?? undefined,
      };
    },

    async confirmCancel(quote, ctl) {
      const done = await call(
        `/air/order_cancellations/${encodeURIComponent(quote.id)}/actions/confirm`,
        { method: "POST", limitMs: writeLimitMs },
        cancellationSchema,
        ctl
      );
      return {
        order: quote.order,
        status: done.data.confirmed_at ? "cancelled" : "unknown",
        refund: quote.refund,
        refundTo: quote.refundTo,
      };
    },
  };
}
