/**
 * Amadeus's flight APIs as the Self-Service reference documented them (round 2, BT): Flight Offers
 * Search, Flight Offers Price with detailed fare rules, Flight Create Orders, and Flight Order
 * Management (read back, delete). An order here is a reservation with no ticket and no payment, held
 * until the offer's last ticketing date; ticketing needs a consolidator agreement, so a hold cannot
 * be paid and a fare cannot be changed from here. The Self-Service test environment closed on
 * 2026-07-17 (decision TV2-9), so the default base is that test host, reached only by our fake, and
 * an Enterprise endpoint is set as `AMADEUS_BASE_URL` once the founders hold a contract.
 */
import { z } from "zod";
import {
  PortError,
  PortUnsupportedError,
  RequiredParamMissingError,
} from "@core/ports/common";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { FlightQuery } from "@core/ports/booking/verticals";
import { money, sameMoney } from "@core/ports/travel-partner";
import type {
  FlightPartnerPort,
  RuleSide,
  TravelOffer,
  TravelRules,
} from "@core/ports/travel-partner";

const testBase = "https://test.api.amadeus.com";
const readLimitMs = 20_000;
const writeLimitMs = 60_000;

const segmentSchema = z.looseObject({
  departure: z.looseObject({ iataCode: z.string(), at: z.string() }),
  arrival: z.looseObject({ iataCode: z.string(), at: z.string() }),
  carrierCode: z.string(),
  number: z.string(),
});

const amenitySchema = z.looseObject({
  description: z.string().default(""),
  isChargeable: z.boolean().optional(),
});

const offerSchema = z.looseObject({
  id: z.string(),
  lastTicketingDate: z.string().optional(),
  numberOfBookableSeats: z.number().optional(),
  itineraries: z
    .array(
      z.looseObject({
        duration: z.string().optional(),
        segments: z.array(segmentSchema).min(1),
      })
    )
    .min(1),
  price: z.looseObject({
    currency: z.string().regex(/^[A-Z]{3}$/u),
    grandTotal: z.string(),
  }),
  travelerPricings: z
    .array(
      z.looseObject({
        travelerId: z.string(),
        fareDetailsBySegment: z
          .array(
            z.looseObject({ amenities: z.array(amenitySchema).optional() })
          )
          .default([]),
      })
    )
    .default([]),
});

const pricingSchema = z.looseObject({
  data: z.looseObject({ flightOffers: z.array(offerSchema).min(1) }),
  included: z
    .looseObject({
      "detailed-fare-rules": z
        .record(
          z.string(),
          z.looseObject({
            fareNotes: z
              .looseObject({
                descriptions: z
                  .array(
                    z.looseObject({
                      descriptionType: z.string(),
                      text: z.string(),
                    })
                  )
                  .default([]),
              })
              .optional(),
          })
        )
        .optional(),
    })
    .optional(),
});

const orderSchema = z.looseObject({
  data: z.looseObject({
    id: z.string(),
    associatedRecords: z
      .array(z.looseObject({ reference: z.string() }))
      .default([]),
    flightOffers: z.array(offerSchema).default([]),
    tickets: z.array(z.unknown()).optional(),
  }),
});

const errorSchema = z.looseObject({
  errors: z
    .array(
      z.looseObject({ code: z.union([z.number(), z.string()]).optional() })
    )
    .default([]),
});

/** Amadeus's refusal codes the lifecycle answers differently. */
const knownRefusals: ReadonlyMap<string, string> = new Map([
  ["37200", "booking.price_changed"],
  ["34651", "booking.unavailable"],
  ["4926", "booking.invalid"],
]);

type AmadeusOffer = z.infer<typeof offerSchema>;

/** An amenity's word for a refund or a change, chargeable or not: allowed, the fee unknown. */
function sideOf(offer: AmadeusOffer, word: RegExp): RuleSide {
  const amenities = offer.travelerPricings.flatMap((pricing) =>
    pricing.fareDetailsBySegment.flatMap((segment) => segment.amenities ?? [])
  );
  const named = amenities.filter((amenity) => word.test(amenity.description));
  if (named.length === 0) return { allowed: "unknown" };
  return { allowed: true };
}

/** The last ticketing date is a day; the hold is taken to lapse at its start, in UTC. */
function holdUntilOf(offer: AmadeusOffer) {
  return offer.lastTicketingDate === undefined
    ? undefined
    : `${offer.lastTicketingDate.slice(0, 10)}T00:00:00.000Z`;
}

function rulesOf(offer: AmadeusOffer, words?: string): TravelRules {
  return {
    refund: sideOf(offer, /\bREFUND/iu),
    change: sideOf(offer, /\bCHANGE/iu),
    payment: "hold",
    holdUntil: holdUntilOf(offer),
    partnerWords: words,
  };
}

function asOffer(
  offer: AmadeusOffer,
  raw: JsonValue | undefined,
  words?: string
): TravelOffer {
  const first = offer.itineraries[0];
  const lead = first?.segments[0];
  const last = offer.itineraries.at(-1)?.segments.at(-1);
  const rules = rulesOf(offer, words);
  return {
    id: offer.id,
    vertical: "flight",
    partner: "amadeus",
    title: [lead?.carrierCode, lead?.number].filter(Boolean).join(" "),
    supplier: lead?.carrierCode ?? "Amadeus",
    code: lead?.carrierCode,
    price: money(offer.price.grandTotal, offer.price.currency),
    startsAt: lead?.departure.at,
    endsAt: last?.arrival.at,
    stops: Math.max(0, (first?.segments.length ?? 1) - 1),
    completion: "api",
    expiresAt: rules.holdUntil,
    rules,
    holdable: true,
    travellers: offer.travelerPricings.length,
    handle: JSON.stringify(raw),
  };
}

const cabins = {
  economy: "ECONOMY",
  premium_economy: "PREMIUM_ECONOMY",
  business: "BUSINESS",
  first: "FIRST",
} as const;

export function createAmadeusPort(
  deps: AdapterDeps,
  options: { readonly allowLive: boolean } = { allowLive: false }
): FlightPartnerPort {
  const configured = deps.env.AMADEUS_BASE_URL?.trim() ?? "";
  const base = (configured === "" ? testBase : configured).replace(/\/$/u, "");
  const mode = base === testBase ? "test" : "live";
  // One token per port instance, which the composition root owns.
  let token: { value: string; until: number } | undefined;

  const authorise = async (ctl: Ctl) => {
    const id = deps.env.AMADEUS_CLIENT_ID;
    const secret = deps.env.AMADEUS_CLIENT_SECRET;
    if (!id)
      throw new RequiredParamMissingError("amadeus", "AMADEUS_CLIENT_ID");
    if (!secret)
      throw new RequiredParamMissingError("amadeus", "AMADEUS_CLIENT_SECRET");
    if (mode === "live" && !options.allowLive) {
      throw new PortError(
        "travel.live_off",
        "Amadeus live mode is switched off."
      );
    }
    if (token !== undefined && token.until > deps.now()) return token.value;
    const response = await deps
      .fetch(`${base}/v1/security/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: id,
          client_secret: secret,
        }).toString(),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(readLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("flights.unreachable", "Amadeus did not answer.", {
          retryable: true,
          cause,
        });
      });
    const read = z
      .looseObject({ access_token: z.string(), expires_in: z.number() })
      .safeParse(await response.json().catch(() => undefined));
    if (!response.ok || !read.success) {
      throw new PortError("flights.auth", "Amadeus refused the credentials.");
    }
    token = {
      value: read.data.access_token,
      until: deps.now() + Math.max(0, read.data.expires_in - 60) * 1000,
    };
    return token.value;
  };

  const call = async <T>(
    path: string,
    init: {
      method: "GET" | "POST" | "DELETE";
      body?: JsonObject;
      limitMs: number;
    },
    schema: z.ZodType<T>,
    ctl: Ctl
  ): Promise<T | undefined> => {
    const bearer = await authorise(ctl);
    const response = await deps
      .fetch(`${base}${path}`, {
        method: init.method,
        headers: {
          accept: "application/vnd.amadeus+json",
          "content-type": "application/vnd.amadeus+json",
          authorization: `Bearer ${bearer}`,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.any([
          ctl.signal,
          AbortSignal.timeout(init.limitMs),
        ]),
      })
      .catch((cause: unknown) => {
        throw new PortError("flights.unreachable", "Amadeus did not answer.", {
          retryable: true,
          cause,
        });
      });
    if (response.status === 204) return undefined;
    if (response.status === 404 && init.method === "GET") return undefined;
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const code = String(
        errorSchema.safeParse(body).data?.errors[0]?.code ?? ""
      );
      throw new PortError(
        knownRefusals.get(code) ?? "flights.status",
        `Amadeus answered ${String(response.status)}${code ? ` (${code})` : ""}.`,
        { retryable: response.status >= 500 || response.status === 429 }
      );
    }
    const read = schema.safeParse(body);
    if (!read.success) {
      throw new PortError(
        "flights.unreadable",
        "Amadeus answered something unreadable.",
        {
          retryable: init.method === "GET",
        }
      );
    }
    return read.data;
  };

  const readOrder = (orderId: string, ctl: Ctl) =>
    call(
      `/v1/booking/flight-orders/${encodeURIComponent(orderId)}`,
      { method: "GET", limitMs: readLimitMs },
      orderSchema,
      ctl
    );

  return {
    partner: "amadeus",
    vertical: "flight",
    mode,
    books: false,
    can: { hold: true, payHold: false, change: false, cancel: true },

    async search(query: FlightQuery, ctl) {
      const params = new URLSearchParams({
        originLocationCode: query.from,
        destinationLocationCode: query.to,
        departureDate: query.departOn,
        adults: String(query.adults),
        travelClass: cabins[query.cabin ?? "economy"],
        max: "20",
      });
      if (query.returnOn) params.set("returnDate", query.returnOn);
      if (query.maxStops === 0) params.set("nonStop", "true");
      const read = await call(
        `/v2/shopping/flight-offers?${params.toString()}`,
        { method: "GET", limitMs: readLimitMs },
        z.looseObject({ data: z.array(jsonValueSchema).default([]) }),
        ctl
      );
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      const offers = (read?.data ?? []).flatMap((raw) => {
        const offer = offerSchema.safeParse(raw);
        return offer.success ? [asOffer(offer.data, raw)] : [];
      });
      return {
        offers: offers.toSorted(
          (a, b) => a.price.amountMinor - b.price.amountMinor
        ),
        partial: false,
        attributions: [],
      };
    },

    async quote(offer: TravelOffer, ctl) {
      const raw = jsonValueSchema.parse(JSON.parse(offer.handle ?? "null"));
      const read = await call(
        "/v1/shopping/flight-offers/pricing?include=detailed-fare-rules",
        {
          method: "POST",
          limitMs: readLimitMs,
          body: {
            data: { type: "flight-offers-pricing", flightOffers: [raw] },
          },
        },
        z.looseObject({
          data: z.looseObject({
            flightOffers: z.array(jsonValueSchema).min(1),
          }),
        }),
        ctl
      );
      // The priced offer goes back to Amadeus as it came, so it is kept raw beside its reading.
      const pricedRaw = read?.data.flightOffers[0];
      const parsed = pricingSchema.safeParse(read);
      const priced = parsed.data?.data.flightOffers[0];
      if (!parsed.success || priced === undefined) {
        throw new PortError(
          "flights.unreadable",
          "Amadeus priced something unreadable."
        );
      }
      const penalties = Object.values(
        parsed.data.included?.["detailed-fare-rules"] ?? {}
      )
        .flatMap((rule) => rule.fareNotes?.descriptions ?? [])
        .filter((note) => note.descriptionType === "PENALTIES")
        .map((note) => note.text)
        .join(" ");
      return {
        offer: asOffer(priced, pricedRaw, penalties || undefined),
        quotedAt: deps.now(),
      };
    },

    book() {
      return Promise.reject(
        new PortUnsupportedError("amadeus", "booking outside the travel desk")
      );
    },

    async place(request, ctl) {
      const { offer } = request.quote;
      if (request.action !== "hold") {
        throw new PortUnsupportedError(
          "amadeus",
          "paying for a fare without a consolidator"
        );
      }
      if (!sameMoney(offer.price, request.approved)) {
        throw new PortError(
          "booking.price_changed",
          "The price is not the one approved."
        );
      }
      const priced = offerSchema.parse(JSON.parse(offer.handle ?? "null"));
      if (priced.travelerPricings.length !== request.travellers.length) {
        throw new PortError(
          "booking.travellers",
          "The travellers do not match the offer."
        );
      }
      const travelers = priced.travelerPricings.map((pricing, index) => {
        const person = request.travellers[index];
        if (person?.bornOn === undefined || person.gender === undefined) {
          throw new PortError(
            "booking.travellers",
            "Amadeus needs a birth date and gender for each traveller."
          );
        }
        const traveller: JsonObject = {
          id: pricing.travelerId,
          dateOfBirth: person.bornOn,
          name: { firstName: person.givenName, lastName: person.familyName },
          gender: person.gender === "f" ? "FEMALE" : "MALE",
        };
        if (person.email !== undefined)
          traveller.contact = { emailAddress: person.email };
        return traveller;
      });
      const made = await call(
        "/v1/booking/flight-orders",
        {
          method: "POST",
          limitMs: writeLimitMs,
          body: {
            data: {
              type: "flight-order",
              flightOffers: [
                jsonValueSchema.parse(JSON.parse(offer.handle ?? "null")),
              ],
              travelers,
            },
          },
        },
        orderSchema,
        ctl
      );
      if (made === undefined) {
        throw new PortError(
          "flights.unreadable",
          "Amadeus answered with no order."
        );
      }
      const priceNow = made.data.flightOffers[0]?.price;
      return {
        partner: "amadeus",
        order: { orderId: made.data.id },
        reference: made.data.associatedRecords[0]?.reference ?? "",
        status: "held",
        total: priceNow
          ? money(priceNow.grandTotal, priceNow.currency)
          : offer.price,
        payBy: offer.rules.holdUntil,
        supplier: offer.supplier,
        mode,
      };
    },

    payHold() {
      return Promise.reject(
        new PortUnsupportedError("amadeus", "ticketing without a consolidator")
      );
    },

    async retrieve(order, ctl) {
      const read = await readOrder(order.orderId, ctl);
      if (read === undefined) {
        return {
          order,
          reference: "",
          status: "cancelled",
          partnerStatus: "not_found",
          mode,
        };
      }
      const offer = read.data.flightOffers[0];
      const ticketed = (read.data.tickets?.length ?? 0) > 0;
      const payBy = offer === undefined ? undefined : holdUntilOf(offer);
      const lapsed =
        !ticketed && payBy !== undefined && Date.parse(payBy) <= deps.now();
      const status = ticketed ? "confirmed" : lapsed ? "expired" : "held";
      return {
        order,
        reference: read.data.associatedRecords[0]?.reference ?? "",
        status,
        total: offer
          ? money(offer.price.grandTotal, offer.price.currency)
          : undefined,
        payBy: ticketed ? undefined : payBy,
        startsAt: offer?.itineraries[0]?.segments[0]?.departure.at,
        endsAt: offer?.itineraries.at(-1)?.segments.at(-1)?.arrival.at,
        rules: offer ? rulesOf(offer) : undefined,
        partnerStatus: ticketed ? "ticketed" : "reserved",
        mode,
      };
    },

    quoteChange() {
      return Promise.reject(
        new PortUnsupportedError("amadeus", "changing a flight order")
      );
    },

    confirmChange() {
      return Promise.reject(
        new PortUnsupportedError("amadeus", "changing a flight order")
      );
    },

    async quoteCancel(order, ctl) {
      const read = await readOrder(order.orderId, ctl);
      if (read === undefined) {
        throw new PortError(
          "booking.already_cancelled",
          "Amadeus has no such order."
        );
      }
      const ticketed = (read.data.tickets?.length ?? 0) > 0;
      // Nothing is paid on a reservation with no ticket. A ticketed one's refund is the consolidator's.
      return { id: order.orderId, order, nothingPaid: !ticketed };
    },

    async confirmCancel(quote, ctl) {
      await call(
        `/v1/booking/flight-orders/${encodeURIComponent(quote.order.orderId)}`,
        { method: "DELETE", limitMs: writeLimitMs },
        z.unknown(),
        ctl
      );
      return { order: quote.order, status: "cancelled" };
    },
  };
}
