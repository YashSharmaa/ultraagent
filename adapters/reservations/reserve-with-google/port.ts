/**
 * Reserve with Google's booking protocol (decision BKR1). Google itself offers no booking
 * interface to an assistant: its Actions Center calls each booking provider's own server, which
 * speaks the published Booking Server API v3 (BatchAvailabilityLookup, CreateBooking,
 * UpdateBooking, GetBookingStatus, over HTTPS with basic auth). Every restaurant on Reserve with
 * Google is behind such a server, so this adapter speaks the same protocol to any provider that
 * gives us access to it under an agreement: one adapter for the whole Reserve with Google network,
 * one agreement per provider. OFF until the founders sign one and add `BOOKING_SERVER_URL`,
 * `BOOKING_SERVER_USER` and `BOOKING_SERVER_PASSWORD`.
 *
 * The protocol carries an idempotency token on every write but UpdateBooking, so a booking whose
 * answer was lost is sent again with the same token, and the provider answers with the one it
 * made. A place is `merchant_id/service_id`, as its feeds name them; a slot is its start in
 * seconds and its duration, two hours unless the provider's feed says otherwise.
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
  PartnerRefusal,
  PartnerSlot,
} from "@core/ports/booking-partner";

const limitMs = 15_000;
const slotSeconds = 2 * 3600;
const stepMinutes = 30;

/** Seconds since the epoch of a wall time in a zone, read twice so a change of clock lands right. */
function epochOf(local: string, zone: string) {
  const wall = Date.UTC(
    Number(local.slice(0, 4)),
    Number(local.slice(5, 7)) - 1,
    Number(local.slice(8, 10)),
    Number(local.slice(11, 13)),
    Number(local.slice(14, 16))
  );
  const offset = (at: number) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(at)
        .map((part) => [part.type, part.value])
    );
    return (
      Date.UTC(
        Number(parts.year),
        Number(parts.month) - 1,
        Number(parts.day),
        Number(parts.hour),
        Number(parts.minute),
        Number(parts.second)
      ) - at
    );
  };
  const first = wall - offset(wall);
  return Math.floor((wall - offset(first)) / 1000);
}

/** The wall time of seconds since the epoch, in a zone, YYYY-MM-DDTHH:MM. */
function localOf(seconds: number, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(seconds * 1000)
      .map((part) => [part.type, part.value])
  );
  return `${String(parts.year)}-${String(parts.month)}-${String(parts.day)}T${String(parts.hour)}:${String(parts.minute)}`;
}

const seconds = z.union([z.string(), z.number()]).transform(Number);
const slotWire = z.looseObject({
  merchant_id: z.string(),
  service_id: z.string(),
  start_sec: seconds,
  duration_sec: seconds,
  resources: z
    .looseObject({ party_size: z.number().int().optional() })
    .optional(),
});
const bookingWire = z.looseObject({
  booking_id: z.string(),
  slot: slotWire,
  status: z.string(),
  payment_information: z
    .looseObject({
      deposit: z
        .looseObject({
          deposit: z
            .looseObject({ price_micros: seconds, currency_code: z.string() })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});
const answerWire = z.looseObject({
  booking: bookingWire.optional(),
  booking_failure: z
    .looseObject({ cause: z.string(), description: z.string().optional() })
    .optional(),
});

const refusals = {
  SLOT_UNAVAILABLE: "slot_gone",
  SLOT_ALREADY_BOOKED_BY_USER: "double_booking",
  BOOKING_ALREADY_CANCELLED: "already_cancelled",
  BOOKING_NOT_CANCELLABLE: "too_late",
  OVERLAPPING_RESERVATION: "double_booking",
  PAYMENT_ERROR_CARD_TYPE_REJECTED: "not_allowed",
  PAYMENT_ERROR_CARD_DECLINED: "not_allowed",
  PAYMENT_OPTION_NOT_VALID: "not_allowed",
  PAYMENT_ERROR: "not_allowed",
  USER_CANNOT_USE_PAYMENT_OPTION: "not_allowed",
  USER_OVER_BOOKING_LIMIT: "not_allowed",
} as const satisfies Readonly<Record<string, PartnerRefusal>>;

/** A failure's cause as our refusal; one we do not know is `not_allowed`. */
function refusalOf(cause: string): PartnerRefusal {
  return (
    Object.entries(refusals).find(([known]) => known === cause)?.[1] ??
    "not_allowed"
  );
}

function statusOf(status: string): PartnerBooking["status"] {
  if (status === "CANCELED") return "cancelled";
  if (
    status === "FAILED" ||
    status === "DECLINED_BY_MERCHANT" ||
    status === "NO_SHOW"
  )
    return "refused";
  if (
    status === "PENDING_MERCHANT_CONFIRMATION" ||
    status === "PENDING_CLIENT_CONFIRMATION"
  )
    return "pending";
  return "confirmed";
}

const venueOf = (venueId: string) => {
  const [merchant = "", service = "dining"] = venueId.split("/");
  return { merchant, service };
};

export type BookingServerPort = ReservationsPort & {
  readonly partner: BookingPartnerPort;
};

export function createReserveWithGooglePort(
  deps: AdapterDeps
): BookingServerPort {
  const base = (deps.env.BOOKING_SERVER_URL ?? "").replace(/\/+$/u, "");
  const basic = `Basic ${btoa(`${deps.env.BOOKING_SERVER_USER ?? ""}:${deps.env.BOOKING_SERVER_PASSWORD ?? ""}`)}`;
  /** The zone each booking was made in, to read its seconds back as a wall time. */
  const zones = new Map<string, string>();

  async function call<T>(
    method: string,
    body: JsonObject,
    ctl: Ctl,
    schema: z.ZodType<T>
  ): Promise<T> {
    if (!base.startsWith("https://"))
      throw new PortError(
        "reservations.config",
        "The booking server's address must be https."
      );
    let response: Response;
    try {
      response = await deps.fetch(`${base}/v3/${method}/`, {
        method: "POST",
        headers: {
          authorization: basic,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      });
    } catch (cause) {
      throw new PortError(
        "reservations.unreachable",
        "The booking server did not answer.",
        { retryable: true, cause }
      );
    }
    if (response.status >= 500 || response.status === 429)
      throw new PortError(
        "reservations.unavailable",
        `The booking server answered ${String(response.status)}.`,
        { retryable: true }
      );
    if (response.status === 404)
      throw new PartnerRefusedError(
        "not_found",
        "The booking server has no such booking."
      );
    if (!response.ok)
      throw new PortError(
        "reservations.refused",
        `The booking server answered ${String(response.status)}.`
      );
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success)
      throw new PortError(
        "reservations.bad_answer",
        "The booking server answered in a shape we do not read."
      );
    return parsed.data;
  }

  function bookingOf(
    answer: z.infer<typeof answerWire>,
    zone: string
  ): PartnerBooking {
    if (answer.booking_failure) {
      throw new PartnerRefusedError(
        refusalOf(answer.booking_failure.cause),
        "The booking server said no."
      );
    }
    const booking = answer.booking;
    if (!booking)
      throw new PortError(
        "reservations.bad_answer",
        "The booking server answered with no booking."
      );
    zones.set(booking.booking_id, zone);
    const deposit = booking.payment_information?.deposit?.deposit;
    return {
      bookingId: booking.booking_id,
      confirmationCode: booking.booking_id,
      venueId: `${booking.slot.merchant_id}/${booking.slot.service_id}`,
      at: localOf(booking.slot.start_sec, zone),
      partySize: booking.slot.resources?.party_size ?? 0,
      status: statusOf(booking.status),
      policy: deposit
        ? {
            deposit: {
              amountMinor: Math.round(deposit.price_micros / 10_000),
              currency: deposit.currency_code,
            },
          }
        : {},
    };
  }

  const wireSlot = (slot: PartnerSlot, zone: string) => {
    const { merchant, service } = venueOf(slot.venueId);
    return {
      merchant_id: merchant,
      service_id: service,
      start_sec: epochOf(slot.at, zone),
      duration_sec: slotSeconds,
      resources: { party_size: slot.partySize },
    };
  };

  const partner: BookingPartnerPort = {
    partner: "reserve-with-google",
    supplier: "Reserve with Google",
    can: {
      availability: true,
      book: true,
      change: true,
      cancel: true,
      lookup: true,
      idempotentBook: true,
    },
    async availability(query, ctl) {
      const zone = query.timeZone ?? "UTC";
      const { merchant, service } = venueOf(query.venueId);
      const centre =
        Number(query.at.slice(11, 13)) * 60 + Number(query.at.slice(14, 16));
      // The asked time itself, and the half hours around it, as the provider's slots fall.
      const minutesSet = new Set<number>([centre]);
      const first =
        Math.ceil((centre - query.windowMinutes) / stepMinutes) * stepMinutes;
      for (
        let minutes = first;
        minutes <= centre + query.windowMinutes;
        minutes += stepMinutes
      )
        minutesSet.add(minutes);
      const candidates = [...minutesSet]
        .filter((minutes) => minutes >= 0 && minutes < 24 * 60)
        .toSorted((left, right) => left - right)
        .map(
          (minutes) =>
            `${query.at.slice(0, 10)}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`
        );
      const read = await call(
        "BatchAvailabilityLookup",
        {
          merchant_id: merchant,
          slot_time: candidates.map((at) => ({
            service_id: service,
            start_sec: epochOf(at, zone),
            duration_sec: slotSeconds,
            resource_ids: { party_size: query.partySize },
          })),
        },
        ctl,
        z.looseObject({
          slot_time_availability: z
            .array(
              z.looseObject({
                slot_time: z.looseObject({ start_sec: seconds }),
                available: z.boolean(),
              })
            )
            .default([]),
        })
      );
      return read.slot_time_availability
        .filter((one) => one.available)
        .map((one) => ({
          venueId: query.venueId,
          at: localOf(one.slot_time.start_sec, zone),
          partySize: query.partySize,
          timeZone: zone,
          policy: {},
        }));
    },
    async book(request, ctl) {
      const zone = request.slot.timeZone ?? "UTC";
      const user: JsonObject = {
        user_id: request.idempotencyKey,
        given_name: request.guest.givenName,
        family_name: request.guest.familyName,
      };
      if (request.guest.phone !== undefined)
        user.telephone = request.guest.phone;
      if (request.guest.email !== undefined) user.email = request.guest.email;
      const body: JsonObject = {
        slot: wireSlot(request.slot, zone),
        user_information: user,
        idempotency_token: request.idempotencyKey,
      };
      if (request.note !== undefined) body.additional_request = request.note;
      const booking = bookingOf(
        await call("CreateBooking", body, ctl, answerWire),
        zone
      );
      const deposit = booking.policy.deposit;
      if (
        deposit &&
        (!request.approvedDeposit ||
          request.approvedDeposit.currency !== deposit.currency ||
          request.approvedDeposit.amountMinor < deposit.amountMinor)
      ) {
        // Taken with a deposit they did not agree to: it is cancelled at once and said so, and
        // only a cancel the server confirms is "nothing was booked". Anything else may have left
        // it standing, so it is unclear and proved on a read (cold audit 21).
        const cancelled = await call(
          "UpdateBooking",
          {
            booking: { booking_id: booking.bookingId, status: "CANCELED" },
            update_mask: "status",
          },
          ctl,
          answerWire
        )
          .then((answer) => bookingOf(answer, zone))
          .catch(() => undefined);
        if (cancelled?.status !== "cancelled") {
          throw new PortError(
            "reservations.unclear",
            "A booking taken with a deposit they did not agree to could not be shown cancelled.",
            { retryable: true }
          );
        }
        throw new PartnerRefusedError(
          "deposit_changed",
          "The booking server asked for a deposit they did not agree to."
        );
      }
      return booking;
    },
    async lookup(bookingId, _venueId, ctl) {
      const read = await call(
        "GetBookingStatus",
        { booking_id: bookingId },
        ctl,
        z.looseObject({ booking_id: z.string(), booking_status: z.string() })
      );
      return {
        bookingId,
        confirmationCode: bookingId,
        venueId: _venueId,
        at: "",
        partySize: 0,
        status: statusOf(read.booking_status),
        policy: {},
      };
    },
    async change(request, ctl) {
      const zone =
        request.to.timeZone ?? zones.get(request.booking.bookingId) ?? "UTC";
      const slot = wireSlot(request.to, zone);
      const answer = await call(
        "UpdateBooking",
        {
          booking: { booking_id: request.booking.bookingId, slot },
          update_mask:
            "slot.start_sec,slot.duration_sec,slot.resources.party_size",
        },
        ctl,
        answerWire
      );
      return bookingOf(answer, zone);
    },
    async cancel(request, ctl) {
      const zone = zones.get(request.booking.bookingId) ?? "UTC";
      const answer = await call(
        "UpdateBooking",
        {
          booking: {
            booking_id: request.booking.bookingId,
            status: "CANCELED",
          },
          update_mask: "status",
        },
        ctl,
        answerWire
      );
      return bookingOf(answer, zone);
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
        supplier: "Reserve with Google",
        startsAt: slot.at,
        completion: "api",
      }));
      return { offers, partial: false, attributions: [] };
    },
    book() {
      return Promise.reject(
        new PortUnsupportedError(
          "reserve-with-google",
          "booking outside the lifecycle"
        )
      );
    },
  };
}
