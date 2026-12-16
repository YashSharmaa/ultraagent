/**
 * Duffel Stays. A search by radius gives each hotel's cheapest rate, and booking asks for a quote on
 * that rate first, so the price booked is the price approved or nothing is booked. The price is the
 * whole of it: what is paid now and what is due at the hotel, so a fee paid on arrival is in the
 * total they said yes to. A free-cancellation date they were shown has to still hold on the rate.
 * Paying comes from our Duffel balance, with `payment` left out as Duffel asks, so it only runs in
 * a market that allows that, and is refused everywhere else. Duffel needs the lead guest's email
 * and phone, and those, with the guests' names, are all it is sent, and only at booking.
 */
import { z } from "zod";
import { PortError, RequiredParamMissingError } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { BookRequest, Offer } from "@core/ports/booking/offers";
import type { StayQuery, StaysPort } from "@core/ports/booking/verticals";

const base = "https://api.duffel.com";
const searchLimitMs = 15_000;
const bookLimitMs = 120_000;
const radiusKm = 5;

const moneyText = z.string().regex(/^\d+(?:\.\d+)?$/u);

const resultSchema = z.looseObject({
  id: z.string(),
  cheapest_rate_total_amount: moneyText,
  cheapest_rate_currency: z.string().regex(/^[A-Z]{3}$/u),
  check_in_date: z.string().optional(),
  check_out_date: z.string().optional(),
  accommodation: z.looseObject({
    name: z.string(),
    rating: z.number().nullable().optional(),
    review_score: z.number().nullable().optional(),
    location: z
      .looseObject({
        address: z
          .looseObject({
            line_one: z.string().optional(),
            city_name: z.string().optional(),
          })
          .optional(),
      })
      .optional(),
  }),
});
const searchSchema = z.looseObject({
  data: z.looseObject({ results: z.array(z.unknown()).default([]) }),
});
const ratesSchema = z.looseObject({
  data: z.looseObject({
    accommodation: z.looseObject({
      rooms: z.array(
        z.looseObject({
          rates: z.array(
            z.looseObject({
              id: z.string(),
              total_amount: moneyText,
              total_currency: z.string(),
              due_at_accommodation_amount: moneyText.nullable().optional(),
              due_at_accommodation_currency: z.string().nullable().optional(),
              cancellation_timeline: z
                .array(
                  z.looseObject({
                    refund_amount: moneyText,
                    currency: z.string(),
                    before: z.string(),
                  })
                )
                .default([]),
            })
          ),
        })
      ),
    }),
  }),
});
const quoteSchema = z.looseObject({
  data: z.looseObject({
    id: z.string(),
    total_amount: moneyText,
    total_currency: z.string(),
    due_at_accommodation_amount: moneyText.nullable().optional(),
    due_at_accommodation_currency: z.string().nullable().optional(),
  }),
});

type Rate = z.infer<
  typeof ratesSchema
>["data"]["accommodation"]["rooms"][number]["rates"][number];

/** What is due at the hotel, in the rate's own currency, or nothing. A fee in another is refused. */
function dueThereMinor(
  amount: string | null | undefined,
  currency: string | null | undefined,
  totalCurrency: string
) {
  if (amount === null || amount === undefined) return 0;
  if ((currency ?? totalCurrency) !== totalCurrency) {
    throw new PortError(
      "booking.price_changed",
      "Part of the price is due in another currency, which cannot be said as one total."
    );
  }
  return minorOf(amount, totalCurrency);
}

/** The last moment a full refund holds on this rate, if any does. */
function fullRefundUntil(rate: Rate) {
  const total = minorOf(rate.total_amount, rate.total_currency);
  return rate.cancellation_timeline
    .filter(
      (step) =>
        step.currency === rate.total_currency &&
        minorOf(step.refund_amount, step.currency) >= total
    )
    .map((step) => step.before)
    .toSorted()
    .at(-1);
}
const bookingSchema = z.looseObject({
  data: z.looseObject({
    id: z.string(),
    reference: z.string().nullable().optional(),
    status: z.string().optional(),
  }),
});

function digitsOf(currency: string) {
  return (
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

function minorOf(amount: string, currency: string) {
  const digits = digitsOf(currency);
  const [whole = "0", fraction = ""] = amount.split(".");
  return Number(`${whole}${fraction.padEnd(digits, "0").slice(0, digits)}`);
}

export function createDuffelStaysPort(deps: AdapterDeps): StaysPort {
  const call = async <T>(
    path: string,
    body: JsonObject,
    limitMs: number,
    schema: z.ZodType<T>,
    ctl: Ctl
  ): Promise<T> => {
    const key = deps.env.DUFFEL_API_TOKEN;
    if (!key)
      throw new RequiredParamMissingError("duffel-stays", "DUFFEL_API_TOKEN");
    const response = await deps
      .fetch(`${base}${path}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "accept-encoding": "gzip",
          "content-type": "application/json",
          "duffel-version": "v2",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("stays.unreachable", "Duffel did not answer.", {
          retryable: true,
          cause,
        });
      });
    if (!response.ok) {
      throw new PortError(
        "stays.status",
        `Duffel answered ${String(response.status)}.`,
        {
          retryable: response.status >= 500 || response.status === 429,
        }
      );
    }
    const read = schema.safeParse(await response.json());
    if (!read.success) {
      throw new PortError(
        "stays.unreadable",
        "Duffel answered something unreadable.",
        { retryable: path === "/stays/search" }
      );
    }
    return read.data;
  };

  return {
    books: true,
    async search(query: StayQuery, ctl) {
      // A radius search needs a point. Without one, the next adapter in the chain has a link.
      if (!query.point) {
        throw new PortError(
          "stays.no_point",
          "A hotel search here needs a point.",
          {
            retryable: true,
          }
        );
      }
      const read = await call(
        "/stays/search",
        {
          data: {
            rooms: query.rooms,
            guests: Array.from({ length: query.guests }, () => ({
              type: "adult",
            })),
            check_in_date: query.checkIn,
            check_out_date: query.checkOut,
            location: {
              radius: radiusKm,
              geographic_coordinates: {
                latitude: query.point.latitude,
                longitude: query.point.longitude,
              },
            },
          },
        },
        searchLimitMs,
        searchSchema,
        ctl
      );
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      const offers = read.data.results.flatMap((raw): Offer[] => {
        const result = resultSchema.safeParse(raw);
        if (!result.success) return [];
        const stay = result.data;
        const address = stay.accommodation.location?.address;
        return [
          {
            id: stay.id,
            vertical: "stay",
            title: stay.accommodation.name,
            supplier: "Duffel",
            price: {
              amountMinor: minorOf(
                stay.cheapest_rate_total_amount,
                stay.cheapest_rate_currency
              ),
              currency: stay.cheapest_rate_currency,
            },
            startsAt: stay.check_in_date ?? query.checkIn,
            endsAt: stay.check_out_date ?? query.checkOut,
            rating:
              stay.accommodation.review_score === null ||
              stay.accommodation.review_score === undefined
                ? undefined
                : stay.accommodation.review_score / 2,
            where: [address?.line_one, address?.city_name]
              .filter(Boolean)
              .join(", "),
            completion: "api",
          },
        ];
      });
      return { offers, partial: false, attributions: [] };
    },
    async book(request: BookRequest, ctl) {
      if (!request.payFromBalance) {
        throw new PortError(
          "booking.needs_payment",
          "A stay is paid at booking, and this market does not pay from a balance."
        );
      }
      const rates = await call(
        `/stays/search_results/${encodeURIComponent(request.offerId)}/actions/fetch_all_rates`,
        {},
        searchLimitMs,
        ratesSchema,
        ctl
      );
      const lead = request.travellers[0];
      if (!lead?.email || !lead.phone) {
        throw new PortError(
          "booking.travellers",
          "Duffel needs the lead guest's email and phone to book a stay."
        );
      }
      const cheapest = rates.data.accommodation.rooms
        .flatMap((room) => room.rates)
        .map((rate) => ({
          id: rate.id,
          rate,
          minor:
            minorOf(rate.total_amount, rate.total_currency) +
            dueThereMinor(
              rate.due_at_accommodation_amount,
              rate.due_at_accommodation_currency,
              rate.total_currency
            ),
        }))
        .toSorted((a, b) => a.minor - b.minor)[0];
      if (!cheapest)
        throw new PortError("stays.no_rate", "No rate is left for that stay.");
      const refundUntil = fullRefundUntil(cheapest.rate);
      if (
        request.approvedCancelBy !== undefined &&
        (refundUntil === undefined ||
          Date.parse(refundUntil) < Date.parse(request.approvedCancelBy))
      ) {
        throw new PortError(
          "booking.terms_changed",
          "The rate no longer gives a full refund until the time they were shown."
        );
      }
      const quote = await call(
        "/stays/quotes",
        { data: { rate_id: cheapest.id } },
        searchLimitMs,
        quoteSchema,
        ctl
      );
      const dueThere = dueThereMinor(
        quote.data.due_at_accommodation_amount,
        quote.data.due_at_accommodation_currency,
        quote.data.total_currency
      );
      const total = {
        amountMinor:
          minorOf(quote.data.total_amount, quote.data.total_currency) +
          dueThere,
        currency: quote.data.total_currency,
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
      const data: JsonObject = {
        quote_id: quote.data.id,
        guests: request.travellers.map((guest) => ({
          given_name: guest.givenName,
          family_name: guest.familyName,
        })),
        email: lead.email,
        phone_number: lead.phone,
      };
      const booking = await call(
        "/stays/bookings",
        { data },
        bookLimitMs,
        bookingSchema,
        ctl
      );
      return {
        orderId: booking.data.id,
        reference: booking.data.reference ?? booking.data.id,
        status: "confirmed",
        total,
        supplier: "Duffel",
        fees:
          dueThere > 0
            ? [
                {
                  label: "paid at the hotel",
                  amount: {
                    amountMinor: dueThere,
                    currency: quote.data.total_currency,
                  },
                },
              ]
            : undefined,
        cancelBy: refundUntil,
      };
    },
  };
}
