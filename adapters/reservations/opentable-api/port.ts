/**
 * OpenTable's partner booking interface (decision BKR1): availability, a slot lock, then the
 * reservation, read back, moved and cancelled by its confirmation number, as OpenTable's partner
 * reference names them. OFF until the founders sign OpenTable's partner agreement and add
 * `OPENTABLE_CLIENT_ID` and `OPENTABLE_CLIENT_SECRET`; tested against a fake of the same
 * interface. OpenTable takes no idempotency key, so a reservation whose answer was lost is never
 * sent again: the lifecycle reads it back by its number or leaves it unclear (BKR6).
 *
 * The exact field names are those its partner reference and the integrators who wrote about it
 * use; they are confirmed at onboarding, when OpenTable's QA signs the integration off.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { Offer } from "@core/ports/booking/offers";
import type { ReservationsPort } from "@core/ports/booking/verticals";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import type {
  BookingPartnerPort,
  PartnerBooking,
  PartnerSlot,
} from "@core/ports/booking-partner";

const tokenUrl = "https://oauth.opentable.com/api/v2/oauth/token";
const base = "https://platform.opentable.com";
const limitMs = 15_000;

const money = z.looseObject({
  amount: z.number().int(),
  currency: z.string().regex(/^[A-Z]{3}$/u),
});

const slotSchema = z.looseObject({
  date_time: z.string(),
  party_size: z.number().int().optional(),
  deposit: money.nullable().optional(),
  cancellation_cutoff: z.string().nullable().optional(),
  attributes: z.array(z.string()).optional(),
});

const reservationSchema = z.looseObject({
  confirmation_number: z.union([z.string(), z.number()]).transform(String),
  rid: z.union([z.string(), z.number()]).transform(String).optional(),
  date_time: z.string(),
  party_size: z.number().int(),
  status: z.string(),
  manage_reservation_url: z.string().nullable().optional(),
  deposit: money.nullable().optional(),
  cancellation_cutoff: z.string().nullable().optional(),
});

const local = (value: string) => value.slice(0, 16);

function statusOf(status: string): PartnerBooking["status"] {
  const word = status.toLowerCase();
  if (word.includes("cancel")) return "cancelled";
  if (word.includes("pending")) return "pending";
  if (word.includes("declin") || word.includes("reject")) return "refused";
  return "confirmed";
}

type Reservation = z.infer<typeof reservationSchema>;

function bookingOf(one: Reservation, venueId: string): PartnerBooking {
  return {
    bookingId: one.confirmation_number,
    confirmationCode: one.confirmation_number,
    venueId: one.rid ?? venueId,
    at: local(one.date_time),
    partySize: one.party_size,
    status: statusOf(one.status),
    policy: {
      deposit: one.deposit
        ? { amountMinor: one.deposit.amount, currency: one.deposit.currency }
        : undefined,
      cancelBy: one.cancellation_cutoff ?? undefined,
    },
    manageLink: one.manage_reservation_url ?? undefined,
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
      "OpenTable answered in a shape we do not read."
    );
  return parsed.data;
}

export type OpenTablePort = ReservationsPort & {
  readonly partner: BookingPartnerPort;
};

export function createOpenTablePort(deps: AdapterDeps): OpenTablePort {
  const clientId = deps.env.OPENTABLE_CLIENT_ID ?? "";
  const clientSecret = deps.env.OPENTABLE_CLIENT_SECRET ?? "";
  let token: { value: string; until: number } | undefined;

  async function accessToken(ctl: Ctl) {
    if (token && token.until > deps.now() + 60_000) return token.value;
    let response: Response;
    try {
      response = await deps.fetch(`${tokenUrl}?grant_type=client_credentials`, {
        method: "POST",
        headers: {
          authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
          accept: "application/json",
        },
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      });
    } catch (cause) {
      throw new PortError(
        "reservations.unreachable",
        "OpenTable's sign-in did not answer.",
        { retryable: true, cause }
      );
    }
    if (!response.ok)
      throw new PortError(
        "reservations.auth",
        `OpenTable refused our credentials (${String(response.status)}).`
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

  /** One request. Null for a booking or a place OpenTable does not have. */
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
    let response: Response;
    try {
      response = await deps.fetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      });
    } catch (cause) {
      throw new PortError(
        "reservations.unreachable",
        "OpenTable did not answer.",
        { retryable: true, cause }
      );
    }
    if (response.status === 404) return null;
    if (response.status === 409) {
      const text = await response.text();
      throw new PartnerRefusedError(
        /cancel/iu.test(text) ? "already_cancelled" : "slot_gone",
        "OpenTable said the slot or booking is no longer as it was."
      );
    }
    if (response.status === 422)
      throw new PartnerRefusedError(
        "slot_gone",
        "OpenTable said that time can no longer be booked."
      );
    if (response.status >= 500 || response.status === 429) {
      throw new PortError(
        "reservations.unavailable",
        `OpenTable answered ${String(response.status)}.`,
        { retryable: true }
      );
    }
    if (!response.ok)
      throw new PortError(
        "reservations.refused",
        `OpenTable answered ${String(response.status)}.`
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
        "OpenTable has no such booking or place."
      );
    return response;
  }

  async function lock(slot: PartnerSlot, ctl: Ctl) {
    const response = await found(
      "POST",
      `/v2/booking/${encodeURIComponent(slot.venueId)}/slot_locks`,
      ctl,
      {
        party_size: slot.partySize,
        date_time: slot.at,
        reservation_attribute: slot.kind ?? "default",
      }
    );
    const parsed = z
      .looseObject({
        reservation_token: z.string(),
        expires_at: z.string().optional(),
      })
      .safeParse(await response.json());
    if (!parsed.success)
      throw new PartnerRefusedError(
        "slot_gone",
        "OpenTable would not hold that slot."
      );
    return parsed.data.reservation_token;
  }

  const partner: BookingPartnerPort = {
    partner: "opentable-api",
    supplier: "OpenTable",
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
        start_date_time: query.at,
        party_size: String(query.partySize),
        forward_minutes: String(query.windowMinutes),
        backward_minutes: String(query.windowMinutes),
      });
      const response = await call(
        "GET",
        `/v2/availability/${encodeURIComponent(query.venueId)}?${params.toString()}`,
        ctl
      );
      if (response === null) return [];
      const read = await parsedFrom(
        response,
        z.looseObject({ times_available: z.array(slotSchema).default([]) })
      );
      return read.times_available.map((slot) => ({
        venueId: query.venueId,
        at: local(slot.date_time),
        partySize: slot.party_size ?? query.partySize,
        kind: slot.attributes?.[0],
        policy: {
          deposit: slot.deposit
            ? {
                amountMinor: slot.deposit.amount,
                currency: slot.deposit.currency,
              }
            : undefined,
          cancelBy: slot.cancellation_cutoff ?? undefined,
        },
      }));
    },
    async book(request, ctl) {
      const deposit = request.slot.policy.deposit;
      if (
        deposit &&
        (!request.approvedDeposit ||
          request.approvedDeposit.currency !== deposit.currency ||
          request.approvedDeposit.amountMinor < deposit.amountMinor)
      ) {
        throw new PartnerRefusedError(
          "deposit_changed",
          "The slot asks for a deposit they did not agree to."
        );
      }
      const reservationToken = await lock(request.slot, ctl);
      const body: JsonObject = {
        reservation_token: reservationToken,
        first_name: request.guest.givenName,
        last_name: request.guest.familyName,
      };
      if (request.guest.email !== undefined)
        body.email_address = request.guest.email;
      if (request.guest.phone !== undefined)
        body.phone = { number: request.guest.phone };
      if (request.note !== undefined) body.special_request = request.note;
      const response = await found(
        "POST",
        `/v2/booking/${encodeURIComponent(request.slot.venueId)}/reservations`,
        ctl,
        body
      );
      return bookingOf(
        await parsedFrom(response, reservationSchema),
        request.slot.venueId
      );
    },
    async lookup(bookingId, venueId, ctl) {
      const response = await call(
        "GET",
        `/v2/booking/${encodeURIComponent(venueId)}/reservations/${encodeURIComponent(bookingId)}`,
        ctl
      );
      return response === null
        ? null
        : bookingOf(await parsedFrom(response, reservationSchema), venueId);
    },
    async change(request, ctl) {
      const reservationToken = await lock(request.to, ctl);
      const response = await found(
        "PUT",
        `/v2/booking/${encodeURIComponent(request.booking.venueId)}/reservations/${encodeURIComponent(request.booking.bookingId)}`,
        ctl,
        {
          reservation_token: reservationToken,
          party_size: request.to.partySize,
          date_time: request.to.at,
        }
      );
      return bookingOf(
        await parsedFrom(response, reservationSchema),
        request.booking.venueId
      );
    },
    async cancel(request, ctl) {
      const response = await found(
        "DELETE",
        `/v2/booking/${encodeURIComponent(request.booking.venueId)}/reservations/${encodeURIComponent(request.booking.bookingId)}`,
        ctl
      );
      return bookingOf(
        await parsedFrom(response, reservationSchema),
        request.booking.venueId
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
        supplier: "OpenTable",
        startsAt: slot.at,
        completion: "api",
        price: slot.policy.deposit,
        cancelBy: slot.policy.cancelBy,
      }));
      return {
        offers,
        partial: false,
        attributions: [{ text: "Availability from OpenTable" }],
      };
    },
    book() {
      // A table goes through the booking lifecycle, which proves, remembers and reminds.
      return Promise.reject(
        new PortUnsupportedError(
          "opentable-api",
          "booking outside the lifecycle"
        )
      );
    },
  };
}
