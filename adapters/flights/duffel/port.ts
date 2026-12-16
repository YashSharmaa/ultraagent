/**
 * Duffel's flights API. A search waits for each airline up to the supplier timeout and comes back
 * with whatever answered by then, so a slow airline costs us its offers and never the person's
 * wait. Booking re-reads the offer first, and refuses a price that is not the one approved. With
 * no leave to pay from our own balance, a booking only holds, where the airline lets it.
 */
import { z } from "zod";
import {
  PortError,
  PortUnsupportedError,
  RequiredParamMissingError,
} from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { BookRequest, Offer } from "@core/ports/booking/offers";
import type { FlightQuery, FlightsPort } from "@core/ports/booking/verticals";

const base = "https://api.duffel.com";
/** Each airline gets this long. Duffel takes 2 to 60 seconds, and waits 20 by default. */
const supplierTimeoutMs = 9000;
/** Ours, a little over the airlines', so Duffel answers with what it has rather than nothing. */
const searchLimitMs = supplierTimeoutMs + 6000;
const orderLimitMs = 120_000;

const moneyText = z.string().regex(/^\d+(?:\.\d+)?$/u);

const segmentSchema = z.looseObject({
  departing_at: z.string(),
  arriving_at: z.string(),
  marketing_carrier: z
    .looseObject({ iata_code: z.string().optional(), name: z.string() })
    .optional(),
  marketing_carrier_flight_number: z.string().optional(),
});

const offerSchema = z.looseObject({
  id: z.string(),
  total_amount: moneyText,
  total_currency: z.string().regex(/^[A-Z]{3}$/u),
  expires_at: z.string().optional(),
  partial: z.boolean().optional(),
  owner: z
    .looseObject({
      name: z.string(),
      iata_code: z.string().nullable().optional(),
      logo_symbol_url: z.string().nullable().optional(),
    })
    .optional(),
  slices: z
    .array(
      z.looseObject({
        duration: z.string().nullable().optional(),
        segments: z.array(segmentSchema).min(1),
      })
    )
    .min(1),
  passengers: z.array(z.looseObject({ id: z.string() })).default([]),
  payment_requirements: z
    .looseObject({
      requires_instant_payment: z.boolean(),
      payment_required_by: z.string().nullable().optional(),
    })
    .optional(),
  conditions: z
    .looseObject({
      refund_before_departure: z
        .looseObject({ allowed: z.boolean() })
        .nullable()
        .optional(),
      change_before_departure: z
        .looseObject({ allowed: z.boolean() })
        .nullable()
        .optional(),
    })
    .optional(),
});

const searchSchema = z.looseObject({
  data: z.looseObject({ offers: z.array(z.unknown()).default([]) }),
});
const offerResponseSchema = z.looseObject({ data: offerSchema });
const orderSchema = z.looseObject({
  data: z.looseObject({
    id: z.string(),
    booking_reference: z.string(),
    total_amount: moneyText,
    total_currency: z.string(),
    payment_status: z
      .looseObject({
        awaiting_payment: z.boolean().optional(),
        payment_required_by: z.string().nullable().optional(),
      })
      .optional(),
  }),
});

type DuffelOffer = z.infer<typeof offerSchema>;

/** Duffel writes amounts as decimal text. Minor units are what the rest of us count in. */
function minorOf(amount: string, currency: string) {
  const digits =
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  const [whole = "0", fraction = ""] = amount.split(".");
  return Number(`${whole}${fraction.padEnd(digits, "0").slice(0, digits)}`);
}

function textOfMinor(amountMinor: number, currency: string) {
  const digits =
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  return (amountMinor / 10 ** digits).toFixed(digits);
}

/** ISO 8601 durations as Duffel writes them, such as PT2H35M or P1DT1H. */
export function minutesOf(duration: string | null | undefined) {
  if (!duration) return undefined;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/u.exec(duration);
  if (!match) return undefined;
  const [, days = "0", hours = "0", minutes = "0"] = match;
  return Number(days) * 1440 + Number(hours) * 60 + Number(minutes);
}

function termsOf(offer: DuffelOffer) {
  const refund = offer.conditions?.refund_before_departure?.allowed;
  const change = offer.conditions?.change_before_departure?.allowed;
  const parts = [
    refund === undefined ? undefined : refund ? "refundable" : "non-refundable",
    change === undefined
      ? undefined
      : change
        ? "changes allowed"
        : "no changes",
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(", ");
}

function asOffer(offer: DuffelOffer): Offer {
  const first = offer.slices[0];
  const segments = first?.segments ?? [];
  const lead = segments[0];
  const last = segments.at(-1);
  const carrier = lead?.marketing_carrier;
  const flight = [carrier?.iata_code, lead?.marketing_carrier_flight_number]
    .filter(Boolean)
    .join(" ");
  return {
    id: offer.id,
    vertical: "flight",
    title: [carrier?.name ?? offer.owner?.name ?? "Flight", flight]
      .filter(Boolean)
      .join(" "),
    supplier: offer.owner?.name ?? "Duffel",
    logo: offer.owner?.logo_symbol_url ?? undefined,
    code: carrier?.iata_code ?? offer.owner?.iata_code ?? undefined,
    price: {
      amountMinor: minorOf(offer.total_amount, offer.total_currency),
      currency: offer.total_currency,
    },
    startsAt: lead?.departing_at,
    endsAt: last?.arriving_at,
    durationMinutes: minutesOf(first?.duration),
    stops: Math.max(0, segments.length - 1),
    completion: offer.partial ? "link" : "api",
    partial: offer.partial,
    expiresAt: offer.expires_at,
    terms: termsOf(offer),
  };
}

/** A wire object with only the fields that have a value. */
function defined(fields: Readonly<Record<string, string | undefined>>) {
  const kept: JsonObject = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

/** An instant order is paid from the account balance, for exactly the approved total. */
function balancePayment(total: { amountMinor: number; currency: string }) {
  return {
    type: "balance",
    amount: textOfMinor(total.amountMinor, total.currency),
    currency: total.currency,
  };
}

export function createDuffelPort(deps: AdapterDeps): FlightsPort {
  const call = async <T>(
    path: string,
    init: { method: "GET" | "POST"; body?: JsonObject; limitMs: number },
    schema: z.ZodType<T>,
    ctl: Ctl
  ): Promise<T> => {
    const key = deps.env.DUFFEL_API_TOKEN;
    if (!key) throw new RequiredParamMissingError("duffel", "DUFFEL_API_TOKEN");
    const response = await deps
      .fetch(`${base}${path}`, {
        method: init.method,
        headers: {
          accept: "application/json",
          "accept-encoding": "gzip",
          "content-type": "application/json",
          "duffel-version": "v2",
          authorization: `Bearer ${key}`,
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
    if (!response.ok) {
      throw new PortError(
        "flights.status",
        `Duffel answered ${String(response.status)}.`,
        { retryable: response.status >= 500 || response.status === 429 }
      );
    }
    const read = schema.safeParse(await response.json());
    if (!read.success) {
      throw new PortError(
        "flights.unreadable",
        "Duffel answered something unreadable.",
        { retryable: init.method === "GET" }
      );
    }
    return read.data;
  };

  return {
    books: true,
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
        searchSchema,
        ctl
      );
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      const offers = read.data.offers.flatMap((raw) => {
        const offer = offerSchema.safeParse(raw);
        return offer.success ? [asOffer(offer.data)] : [];
      });
      return {
        offers: offers.toSorted(
          (a, b) => (a.price?.amountMinor ?? 0) - (b.price?.amountMinor ?? 0)
        ),
        // Taking as long as the airlines were given means some of them did not answer in it.
        partial: deps.now() - started >= supplierTimeoutMs,
        attributions: [],
      };
    },
    async book(request: BookRequest, ctl) {
      const current = await call(
        `/air/offers/${encodeURIComponent(request.offerId)}`,
        { method: "GET", limitMs: 15_000 },
        offerResponseSchema,
        ctl
      );
      const offer = current.data;
      if (offer.partial)
        throw new PortUnsupportedError("duffel", "a partial offer");
      const total = {
        amountMinor: minorOf(offer.total_amount, offer.total_currency),
        currency: offer.total_currency,
      };
      if (
        total.amountMinor !== request.approved.amountMinor ||
        total.currency !== request.approved.currency
      ) {
        throw new PortError(
          "booking.price_changed",
          "The price is not the one approved."
        );
      }
      const instant =
        offer.payment_requirements?.requires_instant_payment ?? true;
      if (instant && !request.payFromBalance) {
        throw new PortError(
          "booking.needs_payment",
          "This fare must be paid at once, and this market does not pay from a balance."
        );
      }
      if (offer.passengers.length !== request.travellers.length) {
        throw new PortError(
          "booking.travellers",
          "The travellers do not match the offer."
        );
      }
      const data: JsonObject = {
        type: instant ? "instant" : "hold",
        selected_offers: [offer.id],
        passengers: offer.passengers.map((passenger, index) => {
          const person = request.travellers[index];
          return defined({
            id: passenger.id,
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
      if (instant) data.payments = [balancePayment(total)];
      const order = await call(
        "/air/orders",
        { method: "POST", limitMs: orderLimitMs, body: { data } },
        orderSchema,
        ctl
      );
      const made = order.data;
      return {
        orderId: made.id,
        reference: made.booking_reference,
        status: made.payment_status?.awaiting_payment ? "held" : "confirmed",
        total: {
          amountMinor: minorOf(made.total_amount, made.total_currency),
          currency: made.total_currency,
        },
        payBy: made.payment_status?.payment_required_by ?? undefined,
        supplier: offer.owner?.name ?? "Duffel",
      };
    },
  };
}
