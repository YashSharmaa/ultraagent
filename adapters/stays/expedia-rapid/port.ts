/**
 * Expedia Group's Rapid API for stays (round 2, BT), from its public reference (read 2026-11-14):
 * properties in an area (geography), availability, price check, book, read back, a hard change of
 * dates (shop for change, price it, commit) and cancel a room. Every call is signed (`EAN APIKey,
 * Signature, timestamp`). Until the founders' partner account passes Expedia's site review, calls go
 * to `test.ean.com` with Rapid's `test` header, where nothing is booked.
 *
 * Rapid's own holds state no lapse, so they are not used: a stay is booked outright, paid from our
 * affiliate account (`affiliate_collect`), which needs `payFromBalance` (BK4) and is off. A card of
 * the person's is never sent (BK9).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  PortError,
  PortUnsupportedError,
  RequiredParamMissingError,
} from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { StayQuery } from "@core/ports/booking/verticals";
import type { FeeLine, Money } from "@core/ports/booking/offers";
import { money, sameMoney } from "@core/ports/travel-partner";
import type {
  OrderRef,
  PenaltyStep,
  StayPartnerPort,
  TravelOffer,
  TravelOrderState,
  TravelRules,
} from "@core/ports/travel-partner";

const testBase = "https://test.ean.com";
const liveBase = "https://api.ean.com";
const readLimitMs = 20_000;
const writeLimitMs = 60_000;
/** Half the side of the square searched around a point, in degrees: about 3 km. */
const searchSpan = 0.027;

const valueSchema = z.looseObject({ value: z.string(), currency: z.string() });
const pricingSchema = z.looseObject({
  totals: z.looseObject({
    inclusive: z.looseObject({ request_currency: valueSchema }),
    property_fees: z.looseObject({ request_currency: valueSchema }).optional(),
  }),
});

const penaltySchema = z.looseObject({
  currency: z.string().optional(),
  start: z.string(),
  end: z.string().optional(),
  amount: z.string().optional(),
  nights: z.string().optional(),
  percent: z.string().optional(),
});

const linkSchema = z.looseObject({
  method: z.string().optional(),
  href: z.string(),
});

const rateSchema = z.looseObject({
  id: z.string(),
  refundable: z.boolean().optional(),
  cancel_penalties: z.array(penaltySchema).default([]),
  bed_groups: z
    .record(
      z.string(),
      z.looseObject({ links: z.looseObject({ price_check: linkSchema }) })
    )
    .default({}),
  occupancy_pricing: z.record(z.string(), pricingSchema).default({}),
});

const availabilitySchema = z.array(
  z.looseObject({
    property_id: z.string(),
    rooms: z
      .array(
        z.looseObject({
          id: z.string(),
          room_name: z.string().optional(),
          rates: z.array(rateSchema).default([]),
        })
      )
      .default([]),
  })
);

const priceCheckSchema = z.looseObject({
  status: z.string(),
  occupancy_pricing: z.record(z.string(), pricingSchema).default({}),
  links: z.looseObject({ book: linkSchema.optional() }).optional(),
});

const itinerarySchema = z.looseObject({
  itinerary_id: z.string(),
  rooms: z
    .array(
      z.looseObject({
        id: z.string(),
        confirmation_id: z
          .looseObject({
            expedia: z.string().optional(),
            property: z.string().optional(),
          })
          .optional(),
        checkin: z.string().optional(),
        checkout: z.string().optional(),
        status: z.string(),
        rate: z
          .looseObject({
            refundable: z.boolean().optional(),
            cancel_refund: z
              .looseObject({ amount: z.string(), currency: z.string() })
              .optional(),
            cancel_penalties: z.array(penaltySchema).default([]),
            pricing: pricingSchema.optional(),
          })
          .optional(),
        links: z
          .looseObject({
            cancel: linkSchema.optional(),
            shop_for_change: linkSchema.optional(),
          })
          .optional(),
      })
    )
    .default([]),
});

const changePriceSchema = z.looseObject({
  status: z.string(),
  amount_owed: z.looseObject({ request_currency: valueSchema }).optional(),
  refund: z.looseObject({ request_currency: valueSchema }).optional(),
  penalty: z.looseObject({ request_currency: valueSchema }).optional(),
  links: z.looseObject({ commit: linkSchema }),
});

const errorSchema = z.looseObject({ type: z.string().optional() });

const knownRefusals: ReadonlyMap<string, string> = new Map([
  ["price.mismatch", "booking.price_changed"],
  ["rooms.unavailable", "booking.unavailable"],
  ["sold_out", "booking.unavailable"],
  ["no_change", "booking.no_change"],
]);

const handleSchema = z.object({
  priceCheck: z.string(),
  book: z.string().optional(),
  nights: z.number(),
  rooms: z.number(),
  rules: z.unknown(),
});

const orderHandleSchema = z.object({ retrieve: z.string() });

function totalOf(
  pricing: Readonly<Record<string, z.infer<typeof pricingSchema>>>
): { total: Money; fees: FeeLine[]; inclusive: Money } | undefined {
  let currency: string | undefined;
  let inclusive = 0;
  let atProperty = 0;
  for (const room of Object.values(pricing)) {
    const paid = room.totals.inclusive.request_currency;
    currency ??= paid.currency;
    inclusive += money(paid.value, paid.currency).amountMinor;
    const fee = room.totals.property_fees?.request_currency;
    if (fee) atProperty += money(fee.value, fee.currency).amountMinor;
  }
  if (currency === undefined) return undefined;
  return {
    total: { amountMinor: inclusive + atProperty, currency },
    inclusive: { amountMinor: inclusive, currency },
    fees:
      atProperty > 0
        ? [
            {
              label: "Paid at the hotel",
              amount: { amountMinor: atProperty, currency },
            },
          ]
        : [],
  };
}

function nightsBetween(checkIn: string, checkOut: string) {
  return Math.max(
    1,
    Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000)
  );
}

/**
 * Rapid's penalties as amounts: an amount, a number of nights, or a percent of what is paid to
 * Rapid. Nights and percents are of the room's own price, not the fees paid at the hotel.
 */
function stepsOf(
  penalties: readonly z.infer<typeof penaltySchema>[],
  total: Money,
  nights: number
): PenaltyStep[] {
  return penalties
    .map((penalty) => {
      const currency = penalty.currency ?? total.currency;
      let fee: number | undefined;
      if (penalty.amount !== undefined)
        fee = money(penalty.amount, currency).amountMinor;
      else if (penalty.nights !== undefined) {
        fee = Math.round((total.amountMinor / nights) * Number(penalty.nights));
      } else if (penalty.percent !== undefined) {
        fee = Math.round(
          (total.amountMinor * Number.parseFloat(penalty.percent)) / 100
        );
      }
      return fee === undefined
        ? undefined
        : {
            from: penalty.start,
            fee: { amountMinor: Math.min(fee, total.amountMinor), currency },
          };
    })
    .filter((step): step is PenaltyStep => step !== undefined)
    .toSorted((a, b) => Date.parse(a.from) - Date.parse(b.from));
}

function rulesOf(
  rate: {
    refundable?: boolean | undefined;
    cancel_penalties: readonly z.infer<typeof penaltySchema>[];
  },
  total: Money,
  nights: number,
  checkIn: string
): TravelRules {
  const penalties = stepsOf(rate.cancel_penalties, total, nights);
  const refundable = rate.refundable === true;
  return {
    refund: refundable
      ? { allowed: true, until: checkIn }
      : rate.refundable === false
        ? { allowed: false }
        : { allowed: "unknown" },
    // Rapid prices a change of dates only once booked, and states no change terms on a rate.
    change: { allowed: "unknown" },
    freeCancelUntil: refundable ? (penalties[0]?.from ?? checkIn) : undefined,
    penalties: penalties.length > 0 ? penalties : undefined,
    payment: "now",
  };
}

/** The country code of an E.164 number: the North American plan, Russia, else two digits. */
function phoneParts(phone: string | undefined) {
  const digits = phone?.replaceAll(/\D/gu, "") ?? "";
  if (digits === "") return undefined;
  const length = digits.startsWith("1") || digits.startsWith("7") ? 1 : 2;
  return {
    country_code: digits.slice(0, length),
    number: digits.slice(length),
  };
}

export function createExpediaRapidPort(
  deps: AdapterDeps,
  options: { readonly allowLive: boolean } = { allowLive: false }
): StayPartnerPort {
  const mode =
    deps.env.EXPEDIA_RAPID_ENV?.trim() === "production" ? "live" : "test";
  const base = mode === "live" ? liveBase : testBase;

  const authorization = () => {
    const key = deps.env.EXPEDIA_RAPID_API_KEY;
    const secret = deps.env.EXPEDIA_RAPID_SHARED_SECRET;
    if (!key)
      throw new RequiredParamMissingError(
        "expedia-rapid",
        "EXPEDIA_RAPID_API_KEY"
      );
    if (!secret) {
      throw new RequiredParamMissingError(
        "expedia-rapid",
        "EXPEDIA_RAPID_SHARED_SECRET"
      );
    }
    if (mode === "live" && !options.allowLive) {
      throw new PortError(
        "travel.live_off",
        "Rapid live mode is switched off."
      );
    }
    const timestamp = String(Math.floor(deps.now() / 1000));
    const signature = createHash("sha512")
      .update(`${key}${secret}${timestamp}`)
      .digest("hex");
    return `EAN APIKey=${key},Signature=${signature},timestamp=${timestamp}`;
  };

  /** A link Rapid gave is followed on Rapid's own host only. */
  const own = (href: string) => {
    const url = new URL(href, base);
    if (url.origin !== base) {
      throw new PortError("stays.link", "Rapid gave a link to another host.");
    }
    return url;
  };

  const call = async <T>(
    url: URL,
    init: {
      method: "GET" | "POST" | "PUT" | "DELETE";
      body?: JsonObject | JsonObject[];
      limitMs: number;
    },
    schema: z.ZodType<T>,
    ctl: Ctl
  ): Promise<T | undefined> => {
    const headers = new Headers({
      accept: "application/json",
      "accept-encoding": "gzip",
      authorization: authorization(),
      "user-agent": "travel-desk/1.0",
    });
    if (init.body !== undefined)
      headers.set("content-type", "application/json");
    // Rapid's test header: on its test host nothing is booked, and it names the scenario.
    if (mode === "test") headers.set("test", "standard");
    const response = await deps
      .fetch(url.toString(), {
        method: init.method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.any([
          ctl.signal,
          AbortSignal.timeout(init.limitMs),
        ]),
      })
      .catch((cause: unknown) => {
        throw new PortError("stays.unreachable", "Rapid did not answer.", {
          retryable: true,
          cause,
        });
      });
    if (response.status === 202 || response.status === 204) return undefined;
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const type = errorSchema.safeParse(body).data?.type ?? "";
      throw new PortError(
        knownRefusals.get(type) ??
          (response.status === 404 ? "stays.not_found" : "stays.status"),
        `Rapid answered ${String(response.status)}${type ? ` (${type})` : ""}.`,
        { retryable: response.status >= 500 || response.status === 429 }
      );
    }
    const read = schema.safeParse(body);
    if (!read.success) {
      throw new PortError(
        "stays.unreadable",
        "Rapid answered something unreadable.",
        {
          retryable: init.method === "GET",
        }
      );
    }
    return read.data;
  };

  const readItinerary = async (order: OrderRef, ctl: Ctl) => {
    const handle = orderHandleSchema.parse(JSON.parse(order.handle ?? "{}"));
    const read = await call(
      own(handle.retrieve),
      { method: "GET", limitMs: readLimitMs },
      itinerarySchema,
      ctl
    );
    if (read === undefined)
      throw new PortError(
        "stays.unreadable",
        "Rapid answered with no itinerary."
      );
    return read;
  };

  const stateOf = (
    order: OrderRef,
    read: z.infer<typeof itinerarySchema>
  ): TravelOrderState => {
    const rooms = read.rooms;
    const booked = rooms.some((room) => room.status === "booked");
    const cancelled =
      rooms.length > 0 && rooms.every((room) => room.status === "canceled");
    const priced = rooms.flatMap((room) =>
      room.rate?.pricing ? [room.rate.pricing] : []
    );
    const totals =
      priced.length === rooms.length && rooms.length > 0
        ? totalOf(Object.fromEntries(priced.map((p, i) => [String(i), p])))
        : undefined;
    const first = rooms[0];
    return {
      order,
      reference: first?.confirmation_id?.expedia ?? read.itinerary_id,
      status: cancelled ? "cancelled" : booked ? "confirmed" : "unknown",
      total: totals?.total,
      startsAt: first?.checkin,
      endsAt: first?.checkout,
      partnerStatus: rooms.map((room) => room.status).join(",") || "none",
      mode,
    };
  };

  return {
    partner: "expedia-rapid",
    vertical: "stay",
    mode,
    books: false,
    can: { hold: false, payHold: false, change: true, cancel: true },

    async search(query: StayQuery, ctl) {
      if (query.point === undefined) {
        throw new PortUnsupportedError(
          "expedia-rapid",
          "a stay search with no point"
        );
      }
      const { latitude, longitude } = query.point;
      const ring = [
        [longitude - searchSpan, latitude - searchSpan],
        [longitude + searchSpan, latitude - searchSpan],
        [longitude + searchSpan, latitude + searchSpan],
        [longitude - searchSpan, latitude + searchSpan],
        [longitude - searchSpan, latitude - searchSpan],
      ];
      const area = await call(
        new URL(
          `${base}/v3/properties/geography?include=property_ids&supply_source=expedia`
        ),
        {
          method: "POST",
          limitMs: readLimitMs,
          body: { type: "Polygon", coordinates: [ring] },
        },
        z.record(z.string(), z.unknown()),
        ctl
      );
      const ids = Object.keys(area ?? {}).slice(0, 50);
      if (ids.length === 0)
        return { offers: [], partial: false, attributions: [] };
      const perRoom = Math.max(
        1,
        Math.ceil(query.guests / Math.max(1, query.rooms))
      );
      const params = new URLSearchParams({
        checkin: query.checkIn,
        checkout: query.checkOut,
        currency: query.currency ?? "USD",
        country_code: "US",
        language: "en-US",
        rate_plan_count: "1",
        sales_channel: "mobile_app",
        sales_environment: "hotel_only",
      });
      for (let room = 0; room < Math.max(1, query.rooms); room++) {
        params.append("occupancy", String(perRoom));
      }
      for (const id of ids) params.append("property_id", id);
      const [found, content] = await Promise.all([
        call(
          new URL(`${base}/v3/properties/availability?${params.toString()}`),
          { method: "GET", limitMs: readLimitMs },
          availabilitySchema,
          ctl
        ),
        call(
          new URL(
            `${base}/v3/properties/content?language=en-US&supply_source=expedia&${ids
              .map((id) => `property_id=${encodeURIComponent(id)}`)
              .join("&")}`
          ),
          { method: "GET", limitMs: readLimitMs },
          z.record(z.string(), z.looseObject({ name: z.string().optional() })),
          ctl
        ).catch(() => undefined),
      ]);
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      const nights = nightsBetween(query.checkIn, query.checkOut);
      const offers = (found ?? []).flatMap((property): TravelOffer[] => {
        const room = property.rooms[0];
        const rate = room?.rates[0];
        const bed =
          rate === undefined ? undefined : Object.values(rate.bed_groups)[0];
        const priced =
          rate === undefined ? undefined : totalOf(rate.occupancy_pricing);
        if (
          room === undefined ||
          rate === undefined ||
          bed === undefined ||
          priced === undefined
        ) {
          return [];
        }
        const rules = rulesOf(rate, priced.inclusive, nights, query.checkIn);
        const name =
          content?.[property.property_id]?.name ??
          `Hotel ${property.property_id}`;
        return [
          {
            id: `${property.property_id}:${room.id}:${rate.id}`,
            vertical: "stay",
            partner: "expedia-rapid",
            title: room.room_name ? `${name}, ${room.room_name}` : name,
            supplier: "Expedia Group",
            price: priced.total,
            fees: priced.fees.length > 0 ? priced.fees : undefined,
            startsAt: query.checkIn,
            endsAt: query.checkOut,
            completion: "api",
            cancelBy: rules.freeCancelUntil,
            rules,
            holdable: false,
            travellers: Math.max(1, query.rooms),
            handle: JSON.stringify({
              priceCheck: bed.links.price_check.href,
              nights,
              rooms: Math.max(1, query.rooms),
              rules,
            }),
          },
        ];
      });
      return {
        offers: offers.toSorted(
          (a, b) => a.price.amountMinor - b.price.amountMinor
        ),
        partial: false,
        attributions: [{ text: "Stays from Expedia Group" }],
      };
    },

    async quote(offer: TravelOffer, ctl) {
      const handle = handleSchema.parse(JSON.parse(offer.handle ?? "{}"));
      const read = await call(
        own(handle.priceCheck),
        { method: "GET", limitMs: readLimitMs },
        priceCheckSchema,
        ctl
      );
      if (read === undefined || read.status === "sold_out") {
        throw new PortError(
          "booking.unavailable",
          "Rapid says the room is gone."
        );
      }
      const priced = totalOf(read.occupancy_pricing);
      const book = read.links?.book?.href;
      if (priced === undefined || book === undefined) {
        throw new PortError(
          "stays.unreadable",
          "Rapid priced something unreadable."
        );
      }
      return {
        offer: {
          ...offer,
          price: priced.total,
          fees: priced.fees.length > 0 ? priced.fees : undefined,
          handle: JSON.stringify({ ...handle, book }),
        },
        quotedAt: deps.now(),
      };
    },

    book() {
      return Promise.reject(
        new PortUnsupportedError(
          "expedia-rapid",
          "booking outside the travel desk"
        )
      );
    },

    async place(request, ctl) {
      const { offer } = request.quote;
      if (request.action !== "book") {
        throw new PortUnsupportedError(
          "expedia-rapid",
          "a hold with no stated lapse"
        );
      }
      if (!sameMoney(offer.price, request.approved)) {
        throw new PortError(
          "booking.price_changed",
          "The price is not the one approved."
        );
      }
      const handle = handleSchema.parse(JSON.parse(offer.handle ?? "{}"));
      if (handle.book === undefined)
        throw new PortError("booking.unpriced", "Price the room first.");
      const lead = request.travellers[0];
      if (lead === undefined || request.travellers.length !== handle.rooms) {
        throw new PortError(
          "booking.travellers",
          "One guest per room is needed."
        );
      }
      const phone = phoneParts(lead.phone);
      if (lead.email === undefined || phone === undefined) {
        throw new PortError(
          "booking.travellers",
          "Rapid needs the guest's email and phone."
        );
      }
      const made = await call(
        own(handle.book),
        {
          method: "POST",
          limitMs: writeLimitMs,
          body: {
            affiliate_reference_id: request.idempotencyKey.slice(0, 28),
            hold: false,
            email: lead.email,
            phone,
            rooms: request.travellers.map((guest) => ({
              given_name: guest.givenName,
              family_name: guest.familyName,
              smoking: false,
            })),
            payments: [
              {
                type: "affiliate_collect",
                billing_contact: {
                  given_name: lead.givenName,
                  family_name: lead.familyName,
                },
              },
            ],
          },
        },
        z.looseObject({
          itinerary_id: z.string(),
          links: z.looseObject({ retrieve: linkSchema }),
        }),
        ctl
      );
      if (made === undefined)
        throw new PortError(
          "stays.unreadable",
          "Rapid answered with no itinerary."
        );
      const order = {
        orderId: made.itinerary_id,
        handle: JSON.stringify({ retrieve: made.links.retrieve.href }),
      };
      return {
        partner: "expedia-rapid",
        order,
        // The confirmation number a guest quotes is only on the itinerary, read back next.
        reference: "",
        status: "confirmed",
        total: offer.price,
        fees: offer.fees,
        supplier: offer.supplier,
        mode,
      };
    },

    payHold() {
      return Promise.reject(
        new PortUnsupportedError("expedia-rapid", "paying a hold")
      );
    },

    async retrieve(order, ctl) {
      return stateOf(order, await readItinerary(order, ctl));
    },

    async quoteChange(order, change, ctl) {
      if (change.checkIn === undefined || change.checkOut === undefined) {
        throw new PortUnsupportedError(
          "expedia-rapid",
          "a change with no new dates"
        );
      }
      const read = await readItinerary(order, ctl);
      const room = read.rooms[0];
      const shop = room?.links?.shop_for_change?.href;
      if (room === undefined || shop === undefined) {
        throw new PortError(
          "booking.not_changeable",
          "Rapid says this booking cannot be changed."
        );
      }
      const shopUrl = own(shop);
      shopUrl.searchParams.set("checkin", change.checkIn);
      shopUrl.searchParams.set("checkout", change.checkOut);
      shopUrl.searchParams.set("sales_channel", "mobile_app");
      const offered = await call(
        shopUrl,
        { method: "GET", limitMs: readLimitMs },
        availabilitySchema,
        ctl
      );
      const rate = offered?.[0]?.rooms[0]?.rates[0];
      const pricing =
        rate === undefined
          ? undefined
          : Object.values(rate.bed_groups)[0]?.links.price_check.href;
      if (pricing === undefined) {
        throw new PortError(
          "booking.no_change_offer",
          "Rapid has no room on those dates."
        );
      }
      const priced = await call(
        own(pricing),
        { method: "GET", limitMs: readLimitMs },
        changePriceSchema,
        ctl
      );
      if (priced?.status !== "available") {
        throw new PortError(
          "booking.no_change_offer",
          "Rapid has no room on those dates."
        );
      }
      const current = stateOf(order, read).total;
      const owed = priced.amount_owed?.request_currency;
      const back = priced.refund?.request_currency;
      const penalty = priced.penalty?.request_currency;
      const currency =
        owed?.currency ?? back?.currency ?? current?.currency ?? "USD";
      const difference = owed
        ? money(owed.value, owed.currency)
        : back
          ? {
              amountMinor: -money(back.value, back.currency).amountMinor,
              currency: back.currency,
            }
          : { amountMinor: 0, currency };
      if (current === undefined) {
        throw new PortError(
          "stays.unreadable",
          "Rapid did not say what the booking costs now."
        );
      }
      return {
        id: priced.links.commit.href,
        order,
        change,
        penalty: penalty ? money(penalty.value, penalty.currency) : undefined,
        difference,
        newTotal: {
          amountMinor: current.amountMinor + difference.amountMinor,
          currency: current.currency,
        },
        newStartsAt: change.checkIn,
        newEndsAt: change.checkOut,
        handle: JSON.stringify({ commit: priced.links.commit.href }),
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
      const commit = z
        .object({ commit: z.string() })
        .parse(JSON.parse(quote.handle ?? "{}")).commit;
      await call(
        own(commit),
        {
          method: "PUT",
          limitMs: writeLimitMs,
          body:
            quote.difference.amountMinor > 0
              ? { payments: [{ type: "affiliate_collect" }] }
              : {},
        },
        z.unknown(),
        ctl
      );
      const state = stateOf(quote.order, await readItinerary(quote.order, ctl));
      return {
        partner: "expedia-rapid",
        order: quote.order,
        reference: state.reference,
        status: state.status,
        total: state.total ?? quote.newTotal,
        supplier: "Expedia Group",
        mode,
      };
    },

    async quoteCancel(order, ctl) {
      const read = await readItinerary(order, ctl);
      const room = read.rooms[0];
      const cancel = room?.links?.cancel?.href;
      if (room === undefined || cancel === undefined) {
        throw new PortError(
          "booking.not_cancellable",
          "Rapid gives no way to cancel this booking."
        );
      }
      const refund = room.rate?.cancel_refund;
      const total = stateOf(order, read).total;
      const back = refund ? money(refund.amount, refund.currency) : undefined;
      return {
        id: cancel,
        order,
        refund: back,
        fee:
          back !== undefined &&
          total !== undefined &&
          total.currency === back.currency
            ? {
                amountMinor: Math.max(0, total.amountMinor - back.amountMinor),
                currency: back.currency,
              }
            : undefined,
        nothingPaid: false,
        handle: JSON.stringify({ cancel }),
      };
    },

    async confirmCancel(quote, ctl) {
      const cancel = z
        .object({ cancel: z.string() })
        .parse(JSON.parse(quote.handle ?? "{}")).cancel;
      await call(
        own(cancel),
        { method: "DELETE", limitMs: writeLimitMs },
        z.unknown(),
        ctl
      );
      return { order: quote.order, status: "cancelled", refund: quote.refund };
    },
  };
}
