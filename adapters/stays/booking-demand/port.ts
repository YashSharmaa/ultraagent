/**
 * Booking.com's Demand API 3.2 for stays (round 2, BT), from its published OpenAPI description
 * (read 2026-11-14): search by coordinates, preview an order (its price, cancellation schedule and
 * payment timings), create it, read it back, change its dates and cancel it. Every request carries
 * the API key as a bearer token and `X-Affiliate-Id`. Until the founders hold a Managed Affiliate
 * Partner account the base is the sandbox, which makes no real orders, bookings or charges.
 *
 * Only a stay the person pays at the property, with no card asked for, is booked from here: nothing
 * of theirs is charged through us and no card is sent (BK9). A stay that must be paid online is
 * handed back as Booking.com's own page. The order's pin code is kept in the order handle only.
 */
import { z } from "zod";
import {
  PortError,
  PortUnsupportedError,
  RequiredParamMissingError,
} from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { StayQuery } from "@core/ports/booking/verticals";
import type { Money } from "@core/ports/booking/offers";
import { money, sameMoney } from "@core/ports/travel-partner";
import type {
  OrderRef,
  PenaltyStep,
  StayPartnerPort,
  TravelOffer,
  TravelRules,
} from "@core/ports/travel-partner";

const sandbox = "https://demandapi-sandbox.booking.com/3.2";
const production = "https://demandapi.booking.com/3.2";
const readLimitMs = 20_000;
const writeLimitMs = 60_000;

const priceSchema = z.looseObject({
  accommodation_currency: z.number().optional(),
  booker_currency: z.number(),
});

const cancellationStep = z.looseObject({
  from: z.string(),
  price: priceSchema,
});

const timingSchema = z
  .looseObject({ method_required: z.boolean().optional() })
  .optional();

const searchSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({
        id: z.number(),
        deep_link_url: z.string().optional(),
        url: z.string().optional(),
        currency: z
          .looseObject({ booker: z.string().nullable().optional() })
          .optional(),
        products: z
          .array(
            z.looseObject({
              id: z.string(),
              policies: z
                .looseObject({
                  cancellation: z
                    .looseObject({
                      free_cancellation_until: z.string().nullable().optional(),
                      type: z.string().optional(),
                    })
                    .optional(),
                })
                .optional(),
              price: z.looseObject({ total: priceSchema }),
            })
          )
          .default([]),
      })
    )
    .default([]),
});

const previewSchema = z.looseObject({
  data: z.looseObject({
    accommodation: z.looseObject({
      id: z.number(),
      currency: z
        .looseObject({ booker: z.string().nullable().optional() })
        .optional(),
      general_policies: z
        .looseObject({
          payment: z
            .looseObject({
              pay_at_the_property: timingSchema,
              pay_online_now: timingSchema,
              pay_online_later: timingSchema,
            })
            .optional(),
        })
        .optional(),
      price: z.looseObject({ total: priceSchema }),
      products: z
        .array(
          z.looseObject({
            id: z.string(),
            policies: z
              .looseObject({
                cancellation: z.array(cancellationStep).default([]),
              })
              .optional(),
          })
        )
        .default([]),
    }),
    order_token: z.string(),
  }),
});

const createSchema = z.looseObject({
  data: z.looseObject({
    order: z.string(),
    accommodation: z.looseObject({
      reservation: z.union([z.string(), z.number()]).transform(String),
      pincode: z.string().optional(),
    }),
  }),
});

const detailsSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({
        id: z.string(),
        reservation: z
          .union([z.string(), z.number()])
          .transform(String)
          .optional(),
        status: z.string(),
        checkin: z.string().optional(),
        checkout: z.string().optional(),
        currency: z
          .looseObject({ booker: z.string().nullable().optional() })
          .optional(),
        price: z.looseObject({ total: priceSchema }).optional(),
        products: z
          .array(
            z.looseObject({
              policies: z
                .looseObject({
                  cancellation: z.array(cancellationStep).default([]),
                })
                .optional(),
            })
          )
          .default([]),
      })
    )
    .default([]),
});

const handleSchema = z.object({
  accommodation: z.number(),
  product: z.string(),
  checkin: z.string(),
  checkout: z.string(),
  adults: z.number(),
  country: z.string(),
  currency: z.string(),
  orderToken: z.string().optional(),
  link: z.string().optional(),
});

const orderHandleSchema = z.object({
  reservation: z.string(),
  accommodation: z.number(),
  product: z.string(),
  adults: z.number(),
  country: z.string(),
  currency: z.string(),
  pincode: z.string().optional(),
});

const errorSchema = z.looseObject({
  errors: z
    .array(
      z.looseObject({
        id: z.string().optional(),
        message: z.string().optional(),
      })
    )
    .default([]),
});

function stepsOf(
  steps: readonly z.infer<typeof cancellationStep>[],
  currency: string
): PenaltyStep[] {
  return steps
    .map((step) => ({
      from: step.from,
      fee: money(step.price.booker_currency, currency),
    }))
    .toSorted((a, b) =>
      a.from === "booking"
        ? -1
        : b.from === "booking"
          ? 1
          : Date.parse(a.from) - Date.parse(b.from)
    );
}

/** A cancellation schedule as rules. A schedule charging from booking is non-refundable at full price. */
function rulesOf(
  steps: readonly PenaltyStep[],
  total: Money,
  payment: TravelRules["payment"],
  checkIn: string
): TravelRules {
  const dated = steps.map((step) =>
    step.from === "booking"
      ? { ...step, from: new Date(0).toISOString() }
      : step
  );
  const freeFirst = dated[0]?.fee.amountMinor === 0;
  const charged = dated.find((step) => step.fee.amountMinor > 0);
  const fullFromStart =
    dated[0] !== undefined && dated[0].fee.amountMinor >= total.amountMinor;
  return {
    refund:
      dated.length === 0
        ? { allowed: "unknown" }
        : fullFromStart
          ? { allowed: false }
          : {
              allowed: true,
              fee: freeFirst
                ? { amountMinor: 0, currency: total.currency }
                : dated[0]?.fee,
              until: checkIn,
            },
    change: { allowed: "unknown" },
    freeCancelUntil: freeFirst ? (charged?.from ?? checkIn) : undefined,
    penalties: dated.length > 0 ? dated : undefined,
    payment,
  };
}

export function createBookingDemandPort(
  deps: AdapterDeps,
  options: { readonly allowLive: boolean } = { allowLive: false }
): StayPartnerPort {
  const mode =
    deps.env.BOOKING_DEMAND_ENV?.trim() === "production" ? "live" : "test";
  const base = mode === "live" ? production : sandbox;

  const call = async <T>(
    path: string,
    body: JsonObject,
    limitMs: number,
    schema: z.ZodType<T>,
    ctl: Ctl
  ): Promise<T> => {
    const key = deps.env.BOOKING_DEMAND_API_KEY;
    const affiliate = deps.env.BOOKING_DEMAND_AFFILIATE_ID;
    if (!key)
      throw new RequiredParamMissingError(
        "booking-demand",
        "BOOKING_DEMAND_API_KEY"
      );
    if (!affiliate) {
      throw new RequiredParamMissingError(
        "booking-demand",
        "BOOKING_DEMAND_AFFILIATE_ID"
      );
    }
    if (mode === "live" && !options.allowLive) {
      throw new PortError(
        "travel.live_off",
        "Booking.com live mode is switched off."
      );
    }
    const response = await deps
      .fetch(`${base}${path}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
          "x-affiliate-id": affiliate,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "stays.unreachable",
          "Booking.com did not answer.",
          {
            retryable: true,
            cause,
          }
        );
      });
    const read: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const id = errorSchema.safeParse(read).data?.errors[0]?.id ?? "";
      throw new PortError(
        id === "sold_out" ? "booking.unavailable" : "stays.status",
        `Booking.com answered ${String(response.status)}${id ? ` (${id})` : ""}.`,
        { retryable: response.status >= 500 || response.status === 429 }
      );
    }
    const parsed = schema.safeParse(read);
    if (!parsed.success) {
      throw new PortError(
        "stays.unreadable",
        "Booking.com answered something unreadable."
      );
    }
    return parsed.data;
  };

  const preview = async (handle: z.infer<typeof handleSchema>, ctl: Ctl) =>
    call(
      "/orders/preview",
      {
        currency: handle.currency,
        accommodation: {
          id: handle.accommodation,
          booker: { country: handle.country, platform: "mobile" },
          checkin: handle.checkin,
          checkout: handle.checkout,
          products: [
            {
              id: handle.product,
              allocation: { number_of_adults: handle.adults },
            },
          ],
        },
      },
      readLimitMs,
      previewSchema,
      ctl
    );

  const details = async (order: OrderRef, ctl: Ctl) => {
    const read = await call(
      "/orders/details/accommodations",
      { orders: [order.orderId], extras: ["policies"] },
      readLimitMs,
      detailsSchema,
      ctl
    );
    return read.data.find((item) => item.id === order.orderId);
  };

  return {
    partner: "booking-demand",
    vertical: "stay",
    mode,
    books: false,
    can: { hold: false, payHold: false, change: true, cancel: true },

    async search(query: StayQuery, ctl) {
      if (query.point === undefined) {
        throw new PortUnsupportedError(
          "booking-demand",
          "a stay search with no point"
        );
      }
      const country = ctl.market.length === 2 ? ctl.market : "us";
      const currency = query.currency ?? "USD";
      const adults = Math.max(1, query.guests);
      const read = await call(
        "/accommodations/search",
        {
          booker: { country, platform: "mobile" },
          checkin: query.checkIn,
          checkout: query.checkOut,
          coordinates: {
            latitude: query.point.latitude,
            longitude: query.point.longitude,
            radius: 3,
          },
          currency,
          guests: {
            number_of_adults: adults,
            number_of_rooms: Math.max(1, query.rooms),
          },
          rows: 20,
          extras: ["extra_charges", "products"],
        },
        readLimitMs,
        searchSchema,
        ctl
      );
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      const offers = read.data.flatMap((place): TravelOffer[] => {
        const product = place.products[0];
        if (product === undefined) return [];
        const total = money(
          product.price.total.booker_currency,
          place.currency?.booker ?? currency
        );
        const free =
          product.policies?.cancellation?.free_cancellation_until ?? undefined;
        const rules: TravelRules = {
          refund:
            product.policies?.cancellation?.type === "non_refundable"
              ? { allowed: false }
              : free
                ? {
                    allowed: true,
                    fee: { amountMinor: 0, currency: total.currency },
                    until: free,
                  }
                : { allowed: "unknown" },
          change: { allowed: "unknown" },
          freeCancelUntil: free,
          // Confirmed by the preview, which says how it may be paid.
          payment: "at_property",
        };
        return [
          {
            id: `${String(place.id)}:${product.id}`,
            vertical: "stay",
            partner: "booking-demand",
            title: `Stay ${String(place.id)}`,
            supplier: "Booking.com",
            price: total,
            startsAt: query.checkIn,
            endsAt: query.checkOut,
            link: place.deep_link_url ?? place.url,
            completion: "api",
            cancelBy: free,
            rules,
            holdable: false,
            travellers: 1,
            handle: JSON.stringify({
              accommodation: place.id,
              product: product.id,
              checkin: query.checkIn,
              checkout: query.checkOut,
              adults,
              country,
              currency,
              link: place.deep_link_url ?? place.url,
            }),
          },
        ];
      });
      return {
        offers: offers.toSorted(
          (a, b) => a.price.amountMinor - b.price.amountMinor
        ),
        partial: false,
        attributions: [{ text: "Stays from Booking.com" }],
      };
    },

    async quote(offer: TravelOffer, ctl) {
      const handle = handleSchema.parse(JSON.parse(offer.handle ?? "{}"));
      const read = await preview(handle, ctl);
      const place = read.data.accommodation;
      const currency = place.currency?.booker ?? handle.currency;
      const total = money(place.price.total.booker_currency, currency);
      const atProperty = place.general_policies?.payment?.pay_at_the_property;
      // Paid at the property with no card asked for, or it is not booked from here.
      const payment: TravelRules["payment"] =
        atProperty !== undefined && atProperty.method_required !== true
          ? "at_property"
          : "now";
      const product = place.products.find((item) => item.id === handle.product);
      const rules = rulesOf(
        stepsOf(product?.policies?.cancellation ?? [], currency),
        total,
        payment,
        handle.checkin
      );
      return {
        offer: {
          ...offer,
          price: total,
          rules,
          cancelBy: rules.freeCancelUntil,
          handle: JSON.stringify({
            ...handle,
            orderToken: read.data.order_token,
          }),
        },
        quotedAt: deps.now(),
      };
    },

    book() {
      return Promise.reject(
        new PortUnsupportedError(
          "booking-demand",
          "booking outside the travel desk"
        )
      );
    },

    async place(request, ctl) {
      const { offer } = request.quote;
      if (request.action !== "book" || offer.rules.payment !== "at_property") {
        throw new PortError(
          "booking.needs_payment",
          "This stay must be paid online."
        );
      }
      if (!sameMoney(offer.price, request.approved)) {
        throw new PortError(
          "booking.price_changed",
          "The price is not the one approved."
        );
      }
      const handle = handleSchema.parse(JSON.parse(offer.handle ?? "{}"));
      const booker = request.travellers[0];
      if (handle.orderToken === undefined)
        throw new PortError("booking.unpriced", "Preview the order first.");
      if (booker?.email === undefined || booker.phone === undefined) {
        throw new PortError(
          "booking.travellers",
          "Booking.com needs the booker's email and phone."
        );
      }
      const made = await call(
        "/orders/create",
        {
          order_token: handle.orderToken,
          booker: {
            name: {
              first_name: booker.givenName,
              last_name: booker.familyName,
            },
            email: booker.email,
            telephone: booker.phone,
            address: { country: handle.country },
          },
          payment: { timing: "pay_at_the_property" },
          accommodation: { label: request.idempotencyKey.slice(0, 50) },
        },
        writeLimitMs,
        createSchema,
        ctl
      );
      const order: OrderRef = {
        orderId: made.data.order,
        handle: JSON.stringify({
          reservation: made.data.accommodation.reservation,
          accommodation: handle.accommodation,
          product: handle.product,
          adults: handle.adults,
          country: handle.country,
          currency: handle.currency,
          pincode: made.data.accommodation.pincode,
        }),
      };
      return {
        partner: "booking-demand",
        order,
        reference: made.data.accommodation.reservation,
        status: "confirmed",
        total: offer.price,
        supplier: offer.supplier,
        mode,
      };
    },

    payHold() {
      return Promise.reject(
        new PortUnsupportedError("booking-demand", "paying a hold")
      );
    },

    async retrieve(order, ctl) {
      const found = await details(order, ctl);
      if (found === undefined) {
        return {
          order,
          reference: "",
          status: "unknown",
          partnerStatus: "not_found",
          mode,
        };
      }
      const currency = found.currency?.booker ?? "USD";
      const cancelled = found.status.startsWith("cancelled");
      return {
        order,
        reference: found.reservation ?? "",
        status: cancelled
          ? "cancelled"
          : found.status === "booked"
            ? "confirmed"
            : "unknown",
        total: found.price
          ? money(found.price.total.booker_currency, currency)
          : undefined,
        startsAt: found.checkin,
        endsAt: found.checkout,
        partnerStatus: found.status,
        mode,
      };
    },

    async quoteChange(order, change, ctl) {
      if (change.checkIn === undefined || change.checkOut === undefined) {
        throw new PortUnsupportedError(
          "booking-demand",
          "a change with no new dates"
        );
      }
      const handle = orderHandleSchema.parse(JSON.parse(order.handle ?? "{}"));
      const [current, offered] = await Promise.all([
        details(order, ctl),
        call(
          "/accommodations/availability",
          {
            accommodation: handle.accommodation,
            booker: { country: handle.country, platform: "mobile" },
            checkin: change.checkIn,
            checkout: change.checkOut,
            currency: handle.currency,
            guests: { number_of_adults: handle.adults, number_of_rooms: 1 },
          },
          readLimitMs,
          z.looseObject({
            data: z.looseObject({
              products: z
                .array(
                  z.looseObject({
                    id: z.string(),
                    price: z.looseObject({ total: priceSchema }),
                  })
                )
                .default([]),
            }),
          }),
          ctl
        ),
      ]);
      const product =
        offered.data.products.find((item) => item.id === handle.product) ??
        offered.data.products[0];
      if (current?.price === undefined || product === undefined) {
        throw new PortError(
          "booking.no_change_offer",
          "Booking.com has no room on those dates."
        );
      }
      const was = money(current.price.total.booker_currency, handle.currency);
      const now = money(product.price.total.booker_currency, handle.currency);
      return {
        id: `${order.orderId}:${change.checkIn}:${change.checkOut}`,
        order,
        change,
        difference: {
          amountMinor: now.amountMinor - was.amountMinor,
          currency: was.currency,
        },
        newTotal: now,
        newStartsAt: change.checkIn,
        newEndsAt: change.checkOut,
      };
    },

    async confirmChange(request, ctl) {
      const { quote } = request;
      if (!sameMoney(quote.difference, request.approved)) {
        throw new PortError(
          "booking.price_changed",
          "The change is not the one approved."
        );
      }
      const handle = orderHandleSchema.parse(
        JSON.parse(quote.order.handle ?? "{}")
      );
      const done = await call(
        "/orders/modify",
        {
          order: quote.order.orderId,
          modification: {
            accommodation: {
              reservation: handle.reservation,
              type: "dates",
              change: {
                checkin: quote.change.checkIn ?? "",
                checkout: quote.change.checkOut ?? "",
              },
            },
          },
        },
        writeLimitMs,
        z.looseObject({
          modification: z.looseObject({
            accommodation: z.looseObject({
              status: z.string(),
              new_price: z.number().optional(),
            }),
          }),
        }),
        ctl
      );
      if (done.modification.accommodation.status !== "successful") {
        throw new PortError(
          "booking.change_failed",
          "Booking.com did not make the change."
        );
      }
      const newPrice = done.modification.accommodation.new_price;
      return {
        partner: "booking-demand",
        order: quote.order,
        reference: handle.reservation,
        status: "confirmed",
        total:
          newPrice === undefined
            ? quote.newTotal
            : money(newPrice, quote.newTotal.currency),
        supplier: "Booking.com",
        mode,
      };
    },

    async quoteCancel(order, ctl) {
      const found = await details(order, ctl);
      if (found === undefined)
        throw new PortError(
          "booking.already_cancelled",
          "Booking.com has no such order."
        );
      const currency = found.currency?.booker ?? "USD";
      const steps = stepsOf(
        found.products[0]?.policies?.cancellation ?? [],
        currency
      );
      let fee: Money | undefined;
      for (const step of steps) {
        if (step.from === "booking" || Date.parse(step.from) <= deps.now())
          fee = step.fee;
      }
      // Paid at the property: nothing has been charged, and a late cancel is charged by the hotel.
      return { id: order.orderId, order, fee, nothingPaid: true };
    },

    async confirmCancel(quote, ctl) {
      const handle = orderHandleSchema.parse(
        JSON.parse(quote.order.handle ?? "{}")
      );
      const done = await call(
        "/orders/cancel",
        {
          order: quote.order.orderId,
          accommodation: {
            reservation: handle.reservation,
            reason: "Cancelled by the guest",
          },
        },
        writeLimitMs,
        z.looseObject({ data: z.looseObject({ status: z.string() }) }),
        ctl
      );
      return {
        order: quote.order,
        status: done.data.status === "successful" ? "cancelled" : "unknown",
      };
    },
  };
}
