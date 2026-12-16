/**
 * TheFork's B2B partner interface (decision BKR1), from its published OpenAPI document
 * (`api.thefork.io/manager/openapi.json`, read 2026-11-14): time slots, a reservation made, read,
 * moved (`PATCH`) and cancelled (`PATCH .../cancel`), all by the reservation's id, behind a client
 * credentials token. OFF until the founders sign TheFork's partner API licence and add
 * `THEFORK_CLIENT_ID` and `THEFORK_CLIENT_SECRET`. TheFork takes no idempotency key and answers a
 * second booking of the same diner at the same time with 409 `DOUBLE_BOOKING`, which the
 * lifecycle reads as a refusal, never as a booking.
 *
 * A slot's payment guarantee (`imprint`, a card kept for a no-show charge, or `prepayment`) is
 * shown as a fee or a deposit the person must agree to first. Its amount is in the restaurant's
 * currency, which the time slot does not name: euro is assumed, and a restaurant in another
 * currency answers in it at booking, where a mismatch is refused (fail closed).
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { Money, Offer, Traveller } from "@core/ports/booking/offers";
import type { ReservationsPort } from "@core/ports/booking/verticals";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import type {
  BookingPartnerPort,
  BookingPolicy,
  PartnerBooking,
} from "@core/ports/booking-partner";

const tokenUrl = "https://auth.thefork.io/oauth/token";
const base = "https://api.thefork.io/manager";
const audience = "https://api.thefork.io";
const limitMs = 15_000;
const assumedCurrency = "EUR";

const guaranteeSchema = z.looseObject({
  guaranteeType: z.enum(["imprint", "prepayment"]),
  amount: z.number(),
  currency: z.string().optional(),
  minimumCancellationHours: z.number().int().optional(),
  minimumPartySize: z.number().int().optional(),
});

const timeslotSchema = z.looseObject({
  datetime: z.string().nullable(),
  hasNormalStock: z.boolean(),
  hasPaymentGuaranteeRequirement: z.boolean().optional(),
  guaranteeRequirementList: z.array(guaranteeSchema).optional(),
});

const reservationSchema = z.looseObject({
  reservationUuid: z.string(),
  restaurantUuid: z.string(),
  mealDate: z.string(),
  partySize: z.number().int(),
  status: z.enum(["RECORDED", "CANCELED", "NO_SHOW", "REQUESTED", "REFUSED"]),
  creditCardGuaranteeDetails: guaranteeSchema.nullable().optional(),
  paymentMethodRequest: z
    .looseObject({
      paymentLink: z.string().optional(),
      amount: z.number().optional(),
      currency: z.string().optional(),
    })
    .nullable()
    .optional(),
});

const local = (value: string) => value.slice(0, 16);
const minor = (amount: number) => Math.round(amount * 100);

function hoursBefore(at: string, hours: number | undefined) {
  if (hours === undefined) return undefined;
  const offset = /([+-]\d{2}:\d{2}|Z)$/u.exec(at)?.[1] ?? "Z";
  const moment = Date.parse(at.length <= 16 ? `${at}:00${offset}` : at);
  return Number.isFinite(moment)
    ? new Date(moment - hours * 3_600_000).toISOString()
    : undefined;
}

function policyOf(
  guarantee: z.infer<typeof guaranteeSchema> | null | undefined,
  at: string
): BookingPolicy {
  if (!guarantee) return {};
  const money: Money = {
    amountMinor: minor(guarantee.amount),
    currency: guarantee.currency ?? assumedCurrency,
  };
  return guarantee.guaranteeType === "prepayment"
    ? {
        deposit: money,
        cancelBy: hoursBefore(at, guarantee.minimumCancellationHours),
        terms: "Prepaid; refunded if cancelled in time",
      }
    : {
        noShowFee: money,
        cancelBy: hoursBefore(at, guarantee.minimumCancellationHours),
        terms: "Card kept for a no-show charge",
      };
}

/** A body read by its schema at the boundary. */
async function parsedFrom<T>(
  response: Response,
  schema: z.ZodType<T>
): Promise<T> {
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success)
    throw new PortError(
      "reservations.bad_answer",
      "TheFork answered in a shape we do not read."
    );
  return parsed.data;
}

async function bookingFrom(response: Response): Promise<PartnerBooking> {
  const one = await parsedFrom(response, reservationSchema);
  const status: PartnerBooking["status"] =
    one.status === "CANCELED"
      ? "cancelled"
      : one.status === "REFUSED"
        ? "refused"
        : one.status === "REQUESTED" || one.paymentMethodRequest
          ? "pending"
          : "confirmed";
  return {
    bookingId: one.reservationUuid,
    confirmationCode: one.reservationUuid,
    venueId: one.restaurantUuid,
    at: local(one.mealDate),
    partySize: one.partySize,
    status,
    policy: policyOf(one.creditCardGuaranteeDetails, one.mealDate),
    guaranteeLink: one.paymentMethodRequest?.paymentLink,
  };
}

/** TheFork's civility for the guest's title; `mx` where none was given. */
function civilityOf(title: Traveller["title"]) {
  switch (title) {
    case "mrs":
      return "mrs";
    case "ms":
    case "miss":
      return "ms";
    case "dr":
      return "doctor";
    case "mr":
      return "mr";
    default:
      return "mx";
  }
}

export type TheForkPort = ReservationsPort & {
  readonly partner: BookingPartnerPort;
};

export function createTheForkPort(deps: AdapterDeps): TheForkPort {
  const clientId = deps.env.THEFORK_CLIENT_ID ?? "";
  const clientSecret = deps.env.THEFORK_CLIENT_SECRET ?? "";
  let token: { value: string; until: number } | undefined;
  /** Each slot's offset as TheFork gave it, so a booking is sent on the restaurant's own clock. */
  const offsets = new Map<string, string>();

  async function fetchOnce(url: string, init: RequestInit, ctl: Ctl) {
    try {
      return await deps.fetch(url, {
        ...init,
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      });
    } catch (cause) {
      throw new PortError(
        "reservations.unreachable",
        "TheFork did not answer.",
        { retryable: true, cause }
      );
    }
  }

  async function accessToken(ctl: Ctl) {
    if (token && token.until > deps.now() + 60_000) return token.value;
    const response = await fetchOnce(
      tokenUrl,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          audience,
          grant_type: "client_credentials",
          client_id: clientId,
          client_secret: clientSecret,
        }).toString(),
      },
      ctl
    );
    if (!response.ok)
      throw new PortError(
        "reservations.auth",
        `TheFork refused our credentials (${String(response.status)}).`
      );
    const read = await parsedFrom(
      response,
      z.looseObject({ access_token: z.string(), expires_in: z.number() })
    );
    token = {
      value: read.access_token,
      until: deps.now() + read.expires_in * 1000,
    };
    return token.value;
  }

  /** One request. Null for a booking or a place TheFork does not have. */
  async function call(
    method: string,
    path: string,
    ctl: Ctl,
    body?: JsonObject
  ) {
    const headers = new Headers({
      accept: "application/json",
      authorization: `Bearer ${await accessToken(ctl)}`,
    });
    if (body !== undefined) headers.set("content-type", "application/json");
    const response = await fetchOnce(
      `${base}${path}`,
      {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      ctl
    );
    if (response.status === 404) return null;
    if (response.status === 409) {
      const text = await response.text();
      if (/DOUBLE_BOOKING/u.test(text))
        throw new PartnerRefusedError(
          "double_booking",
          "TheFork already holds a booking for this diner then."
        );
      throw new PartnerRefusedError(
        method === "PATCH" && path.endsWith("/cancel")
          ? "already_cancelled"
          : "slot_gone",
        "TheFork said that is no longer possible."
      );
    }
    if (response.status === 400)
      throw new PartnerRefusedError(
        "slot_gone",
        "TheFork would not take that time."
      );
    if (response.status >= 500 || response.status === 429)
      throw new PortError(
        "reservations.unavailable",
        `TheFork answered ${String(response.status)}.`,
        { retryable: true }
      );
    if (!response.ok)
      throw new PortError(
        "reservations.refused",
        `TheFork answered ${String(response.status)}.`
      );
    return response;
  }

  /** A request that must find what it names. */
  async function found(
    method: string,
    path: string,
    ctl: Ctl,
    body?: JsonObject
  ) {
    const response = await call(method, path, ctl, body);
    if (response === null)
      throw new PartnerRefusedError(
        "not_found",
        "TheFork has no such booking or restaurant."
      );
    return response;
  }

  const sentAt = (venueId: string, at: string) =>
    `${at}:00${offsets.get(`${venueId}|${at}`) ?? "Z"}`;

  const partner: BookingPartnerPort = {
    partner: "thefork-api",
    supplier: "TheFork",
    can: {
      availability: true,
      book: true,
      change: true,
      cancel: true,
      lookup: true,
      idempotentBook: false,
    },
    async availability(query, ctl) {
      const params = new URLSearchParams({
        date: query.at.slice(0, 10),
        partySize: String(query.partySize),
      });
      const response = await call(
        "GET",
        `/v1/restaurants/${encodeURIComponent(query.venueId)}/timeslots?${params.toString()}`,
        ctl
      );
      if (response === null) return [];
      const slots = await parsedFrom(response, z.array(timeslotSchema));
      const wanted =
        Number(query.at.slice(11, 13)) * 60 + Number(query.at.slice(14, 16));
      return slots.flatMap((slot) => {
        if (!slot.datetime || !slot.hasNormalStock) return [];
        const at = local(slot.datetime);
        const minutes =
          Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
        if (Math.abs(minutes - wanted) > query.windowMinutes) return [];
        offsets.set(
          `${query.venueId}|${at}`,
          /([+-]\d{2}:\d{2}|Z)$/u.exec(slot.datetime)?.[1] ?? "Z"
        );
        const guarantee = (slot.guaranteeRequirementList ?? []).find(
          (one) => (one.minimumPartySize ?? 0) <= query.partySize
        );
        return [
          {
            venueId: query.venueId,
            at,
            partySize: query.partySize,
            policy: policyOf(guarantee, slot.datetime),
          },
        ];
      });
    },
    async book(request, ctl) {
      const deposit =
        request.slot.policy.deposit ?? request.slot.policy.noShowFee;
      if (
        deposit &&
        (!request.approvedDeposit ||
          request.approvedDeposit.currency !== deposit.currency ||
          request.approvedDeposit.amountMinor < deposit.amountMinor)
      ) {
        throw new PartnerRefusedError(
          "deposit_changed",
          "The slot asks for a guarantee they did not agree to."
        );
      }
      const customer: JsonObject = {
        email: request.guest.email ?? "",
        firstName: request.guest.givenName,
        lastName: request.guest.familyName,
        locale: "en_GB",
        civility: civilityOf(request.guest.title),
      };
      if (request.guest.phone !== undefined)
        customer.phone = request.guest.phone;
      const body: JsonObject = {
        mealDate: sentAt(request.slot.venueId, request.slot.at),
        partySize: request.slot.partySize,
        customer,
      };
      if (request.note !== undefined) body.customerNote = request.note;
      return bookingFrom(
        await found(
          "POST",
          `/v1/restaurants/${encodeURIComponent(request.slot.venueId)}/reservations`,
          ctl,
          body
        )
      );
    },
    async lookup(bookingId, _venueId, ctl) {
      const response = await call(
        "GET",
        `/v1/reservations/${encodeURIComponent(bookingId)}`,
        ctl
      );
      return response === null ? null : bookingFrom(response);
    },
    async change(request, ctl) {
      return bookingFrom(
        await found(
          "PATCH",
          `/v1/reservations/${encodeURIComponent(request.booking.bookingId)}`,
          ctl,
          {
            mealDate: sentAt(request.to.venueId, request.to.at),
            partySize: request.to.partySize,
          }
        )
      );
    },
    async cancel(request, ctl) {
      return bookingFrom(
        await found(
          "PATCH",
          `/v1/reservations/${encodeURIComponent(request.booking.bookingId)}/cancel`,
          ctl
        )
      );
    },
  };

  return {
    books: true,
    partner,
    async search(query, ctl) {
      if (query.placeId === undefined)
        return { offers: [], partial: true, attributions: [] };
      const slots = await partner.availability(
        {
          venueId: query.placeId,
          at: query.at,
          partySize: query.partySize,
          windowMinutes: 90,
        },
        ctl
      );
      const offers: Offer[] = slots.map((slot) => ({
        id: JSON.stringify(slot),
        vertical: "table",
        title: query.name,
        supplier: "TheFork",
        startsAt: slot.at,
        completion: "api",
        cancelBy: slot.policy.cancelBy,
        terms: slot.policy.terms,
      }));
      return {
        offers,
        partial: false,
        attributions: [{ text: "Availability from TheFork" }],
      };
    },
    book() {
      return Promise.reject(
        new PortUnsupportedError("thefork-api", "booking outside the lifecycle")
      );
    },
  };
}
