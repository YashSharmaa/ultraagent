/**
 * SevenRooms' partner interface (decision BKR1): a token from the client's id and secret, a
 * venue's availability by shift, a booking against an access rule, read, moved and cancelled by
 * the reservation's id. SevenRooms keeps its reference behind partner accounts, so the paths and
 * fields here are those integrators describe for its `2_4` version, and are confirmed when
 * SevenRooms grants us access. OFF until the founders sign SevenRooms' partner agreement and add
 * `SEVENROOMS_CLIENT_ID` and `SEVENROOMS_CLIENT_SECRET`. No idempotency key is documented, so a
 * lost answer is never sent again (BKR6).
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { Offer } from "@core/ports/booking/offers";
import type { ReservationsPort } from "@core/ports/booking/verticals";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import type {
  BookingPartnerPort,
  PartnerBooking,
} from "@core/ports/booking-partner";

const base = "https://api.sevenrooms.com/2_4";
const limitMs = 15_000;

const timeSchema = z.looseObject({
  time_iso: z.string(),
  access_persistent_id: z.string().nullable().optional(),
  type: z.string().optional(),
  cost: z.number().nullable().optional(),
  currency_code: z.string().nullable().optional(),
});
const reservationSchema = z.looseObject({
  id: z.string(),
  reference_code: z.string().nullable().optional(),
  venue_id: z.string().optional(),
  date: z.string(),
  arrival_time: z.string(),
  max_guests: z.number().int(),
  status: z.string(),
});

/** "2026-11-20 19:30:00" or "2026-11-20T19:30:00" to "2026-11-20T19:30". */
const local = (value: string) => value.replace(" ", "T").slice(0, 16);

/** A body read by its schema at the boundary. */
async function parsedFrom<T>(
  response: Response,
  schema: z.ZodType<T>
): Promise<T> {
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success)
    throw new PortError(
      "reservations.bad_answer",
      "SevenRooms answered in a shape we do not read."
    );
  return parsed.data;
}

async function bookingFrom(
  response: Response,
  venueId: string
): Promise<PartnerBooking> {
  const one = (
    await parsedFrom(response, z.looseObject({ data: reservationSchema }))
  ).data;
  const word = one.status.toUpperCase();
  return {
    bookingId: one.id,
    confirmationCode: one.reference_code ?? one.id,
    venueId: one.venue_id ?? venueId,
    at: `${one.date}T${one.arrival_time.slice(0, 5)}`,
    partySize: one.max_guests,
    status: word.includes("CANCEL")
      ? "cancelled"
      : word.includes("PENDING") || word.includes("REQUEST")
        ? "pending"
        : "confirmed",
    policy: {},
  };
}

export type SevenRoomsPort = ReservationsPort & {
  readonly partner: BookingPartnerPort;
};

export function createSevenRoomsPort(deps: AdapterDeps): SevenRoomsPort {
  let token: { value: string; until: number } | undefined;

  async function fetchOnce(url: string, init: RequestInit, ctl: Ctl) {
    try {
      return await deps.fetch(url, {
        ...init,
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      });
    } catch (cause) {
      throw new PortError(
        "reservations.unreachable",
        "SevenRooms did not answer.",
        { retryable: true, cause }
      );
    }
  }

  async function auth(ctl: Ctl) {
    if (token && token.until > deps.now() + 60_000) return token.value;
    const response = await fetchOnce(
      `${base}/auth`,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          client_id: deps.env.SEVENROOMS_CLIENT_ID ?? "",
          client_secret: deps.env.SEVENROOMS_CLIENT_SECRET ?? "",
        }).toString(),
      },
      ctl
    );
    if (!response.ok)
      throw new PortError(
        "reservations.auth",
        `SevenRooms refused our credentials (${String(response.status)}).`
      );
    const read = await parsedFrom(
      response,
      z.looseObject({ data: z.looseObject({ token: z.string() }) })
    );
    // Its tokens last a day; ours is renewed after an hour.
    token = { value: read.data.token, until: deps.now() + 3_600_000 };
    return token.value;
  }

  /** One request, a form where it sends one. Null for a booking or a venue SevenRooms does not have. */
  async function call(
    method: string,
    path: string,
    ctl: Ctl,
    form?: URLSearchParams
  ) {
    const headers = new Headers({
      authorization: await auth(ctl),
      accept: "application/json",
    });
    if (form !== undefined)
      headers.set("content-type", "application/x-www-form-urlencoded");
    const response = await fetchOnce(
      `${base}${path}`,
      { method, headers, body: form?.toString() },
      ctl
    );
    if (response.status === 404) return null;
    if (response.status === 400 || response.status === 409) {
      const text = await response.text();
      throw new PartnerRefusedError(
        /cancel/iu.test(text) ? "already_cancelled" : "slot_gone",
        "SevenRooms said that is no longer possible."
      );
    }
    if (response.status >= 500 || response.status === 429)
      throw new PortError(
        "reservations.unavailable",
        `SevenRooms answered ${String(response.status)}.`,
        { retryable: true }
      );
    if (!response.ok)
      throw new PortError(
        "reservations.refused",
        `SevenRooms answered ${String(response.status)}.`
      );
    return response;
  }

  /** A request that must find what it names. */
  async function found(
    method: string,
    path: string,
    ctl: Ctl,
    form?: URLSearchParams
  ) {
    const response = await call(method, path, ctl, form);
    if (response === null)
      throw new PartnerRefusedError(
        "not_found",
        "SevenRooms has no such booking or venue."
      );
    return response;
  }

  const partner: BookingPartnerPort = {
    partner: "sevenrooms-api",
    supplier: "SevenRooms",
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
        party_size: String(query.partySize),
        time: query.at.slice(11, 16),
      });
      const response = await call(
        "GET",
        `/venues/${encodeURIComponent(query.venueId)}/availability?${params.toString()}`,
        ctl
      );
      if (response === null) return [];
      const read = await parsedFrom(
        response,
        z.looseObject({
          data: z.looseObject({
            availability: z
              .array(z.looseObject({ times: z.array(timeSchema).default([]) }))
              .default([]),
          }),
        })
      );
      const wanted =
        Number(query.at.slice(11, 13)) * 60 + Number(query.at.slice(14, 16));
      return read.data.availability.flatMap((shift) =>
        shift.times.flatMap((time) => {
          const at = local(time.time_iso);
          const minutes =
            Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
          if (time.type !== undefined && time.type !== "book") return [];
          if (
            !time.access_persistent_id ||
            Math.abs(minutes - wanted) > query.windowMinutes
          )
            return [];
          return [
            {
              venueId: query.venueId,
              at,
              partySize: query.partySize,
              token: time.access_persistent_id,
              policy: time.cost
                ? {
                    deposit: {
                      amountMinor: Math.round(time.cost * 100),
                      currency: time.currency_code ?? "USD",
                    },
                  }
                : {},
            },
          ];
        })
      );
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
      const response = await found(
        "PUT",
        `/venues/${encodeURIComponent(request.slot.venueId)}/book`,
        ctl,
        new URLSearchParams({
          date: request.slot.at.slice(0, 10),
          time: request.slot.at.slice(11, 16),
          party_size: String(request.slot.partySize),
          first_name: request.guest.givenName,
          last_name: request.guest.familyName,
          email: request.guest.email ?? "",
          phone: request.guest.phone ?? "",
          access_persistent_id: request.slot.token ?? "",
          notes: request.note ?? "",
          external_reference_code: request.idempotencyKey,
        })
      );
      return bookingFrom(response, request.slot.venueId);
    },
    async lookup(bookingId, venueId, ctl) {
      const response = await call(
        "GET",
        `/reservations/${encodeURIComponent(bookingId)}`,
        ctl
      );
      return response === null ? null : bookingFrom(response, venueId);
    },
    async change(request, ctl) {
      const response = await found(
        "PUT",
        `/reservations/${encodeURIComponent(request.booking.bookingId)}`,
        ctl,
        new URLSearchParams({
          date: request.to.at.slice(0, 10),
          arrival_time: request.to.at.slice(11, 16),
          party_size: String(request.to.partySize),
          access_persistent_id: request.to.token ?? "",
        })
      );
      return bookingFrom(response, request.booking.venueId);
    },
    async cancel(request, ctl) {
      return bookingFrom(
        await found(
          "PUT",
          `/reservations/${encodeURIComponent(request.booking.bookingId)}/cancel`,
          ctl,
          new URLSearchParams()
        ),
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
        supplier: "SevenRooms",
        startsAt: slot.at,
        completion: "api",
        price: slot.policy.deposit,
      }));
      return { offers, partial: false, attributions: [] };
    },
    book() {
      return Promise.reject(
        new PortUnsupportedError(
          "sevenrooms-api",
          "booking outside the lifecycle"
        )
      );
    },
  };
}
