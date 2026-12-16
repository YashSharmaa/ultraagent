/**
 * Square's Bookings API, for a seller on Square Appointments who has authorised our app with
 * buyer-level permissions (APPOINTMENTS_READ, APPOINTMENTS_WRITE, CUSTOMERS_WRITE, and
 * APPOINTMENTS_BUSINESS_SETTINGS_READ for its policy): find a slot, book it, read it back, move
 * it and cancel it, each write with our idempotency key, which Square honours. The seller's
 * cancellation window and fee come from its business booking profile and are shown before the yes.
 * Sandbox unless `SQUARE_APPOINTMENTS_ENVIRONMENT` says production. OFF until a key is added.
 */
import { z } from "zod";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import type {
  BookingPolicy,
  PartnerBookingStatus,
} from "@core/ports/booking-partner";
import {
  instantAtPlace,
  instantToWall,
  wallToInstant,
} from "@core/ports/booking/appointments";
import type {
  AppointmentBooking,
  AppointmentPartnerPort,
  AppointmentSlot,
} from "@core/ports/booking/appointments";

const squareVersion = "2025-10-16";
const limitMs = 8000;
/** How long one read of the seller's business profile (its window and fee) is kept before it is read again. */
const policyKeptMs = 10 * 60_000;

const moneySchema = z.looseObject({ amount: z.number(), currency: z.string() });
const segmentSchema = z.looseObject({
  duration_minutes: z.number().optional(),
  service_variation_id: z.string(),
  team_member_id: z.string(),
  service_variation_version: z.union([z.number(), z.string()]).optional(),
});
const bookingSchema = z.looseObject({
  id: z.string(),
  version: z.number().optional(),
  status: z.string(),
  start_at: z.string(),
  location_id: z.string(),
  appointment_segments: z.array(segmentSchema).optional(),
});
const errorsSchema = z.looseObject({
  errors: z
    .array(z.looseObject({ code: z.string(), category: z.string().optional() }))
    .optional(),
});

function statusOf(status: string): PartnerBookingStatus {
  switch (status) {
    case "ACCEPTED":
      return "confirmed";
    case "PENDING":
      return "pending";
    case "DECLINED":
      return "refused";
    default:
      return "cancelled";
  }
}

/** The slot's segments as Square gave them, sent back unchanged to book that slot. */
function segmentsOf(slot: AppointmentSlot): JsonValue[] {
  if (slot.token === undefined) return [];
  return z.array(jsonObjectSchema).safeParse(JSON.parse(slot.token)).data ?? [];
}

export function createSquareAppointmentsPort(
  deps: AdapterDeps
): AppointmentPartnerPort {
  const host =
    deps.env.SQUARE_APPOINTMENTS_ENVIRONMENT === "production"
      ? "https://connect.squareup.com"
      : "https://connect.squareupsandbox.com";
  const zones = new Map<string, string>();
  /**
   * One read of the seller's profile, shared by every caller while it is under ten minutes old. A
   * failed read is dropped, so the next caller reads again (cold audit 10, decision B2D1).
   */
  let policyRead:
    | {
        readonly read: Promise<BookingPolicy & { windowSeconds?: number }>;
        readonly at: number;
      }
    | undefined;

  async function call(
    method: string,
    path: string,
    ctl: Ctl,
    body?: JsonObject,
    /** True for a read several callers share: one caller's hang-up must not fail it for the rest. */
    shared = false
  ): Promise<JsonValue> {
    const token = deps.env.SQUARE_APPOINTMENTS_ACCESS_TOKEN;
    if (!token) {
      throw new PortError(
        "appointments.missing_key",
        "SQUARE_APPOINTMENTS_ACCESS_TOKEN is not set.",
        {
          retryable: true,
        }
      );
    }
    const response = await deps
      .fetch(`${host}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "square-version": squareVersion,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: shared
          ? AbortSignal.timeout(limitMs)
          : AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "appointments.unreachable",
          "Square did not answer.",
          {
            retryable: true,
            cause,
          }
        );
      });
    ctl.account?.({ kind: "search", calls: 1, state: "finished" });
    const json =
      jsonValueSchema.safeParse(await response.json().catch(() => ({}))).data ??
      {};
    if (response.status === 404)
      throw new PartnerRefusedError("not_found", "Square has no such booking.");
    if (response.status >= 400 && response.status < 500) {
      const codes =
        errorsSchema.safeParse(json).data?.errors?.map((one) => one.code) ?? [];
      if (
        response.status === 409 ||
        codes.some((code) =>
          /CONFLICT|UNAVAILABLE|VERSION_MISMATCH/u.test(code)
        )
      ) {
        throw new PartnerRefusedError(
          "slot_gone",
          "Square says that time is gone."
        );
      }
      throw new PartnerRefusedError(
        "not_allowed",
        `Square refused it (${codes.join(", ") || String(response.status)}).`
      );
    }
    if (!response.ok) {
      throw new PortError(
        "appointments.status",
        `Square answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    return json;
  }

  async function zoneOf(locationId: string, ctl: Ctl) {
    const known = zones.get(locationId);
    if (known) return known;
    const read = z
      .looseObject({ location: z.looseObject({ timezone: z.string() }) })
      .safeParse(
        await call(
          "GET",
          `/v2/locations/${encodeURIComponent(locationId)}`,
          ctl
        )
      );
    const zone = read.data?.location.timezone ?? "UTC";
    zones.set(locationId, zone);
    return zone;
  }

  function policy(ctl: Ctl) {
    const now = deps.now();
    if (policyRead !== undefined && now - policyRead.at < policyKeptMs)
      return policyRead.read;
    const read = call(
      "GET",
      "/v2/bookings/business-booking-profile",
      ctl,
      undefined,
      true
    ).then((json) => {
      const settings = z
        .looseObject({
          business_booking_profile: z.looseObject({
            allow_user_cancel: z.boolean().optional(),
            business_appointment_settings: z
              .looseObject({
                cancellation_window_seconds: z.number().optional(),
                cancellation_fee_money: moneySchema.optional(),
                cancellation_policy_text: z.string().optional(),
              })
              .optional(),
          }),
        })
        .safeParse(json).data?.business_booking_profile;
      const appointment = settings?.business_appointment_settings;
      return {
        windowSeconds: appointment?.cancellation_window_seconds,
        noShowFee: appointment?.cancellation_fee_money
          ? {
              amountMinor: appointment.cancellation_fee_money.amount,
              currency: appointment.cancellation_fee_money.currency,
            }
          : undefined,
        terms:
          [
            appointment?.cancellation_policy_text,
            settings?.allow_user_cancel === false
              ? "Cancel or move it with the business itself."
              : undefined,
          ]
            .filter(Boolean)
            .join(" ") || undefined,
      };
    });
    const kept = { read, at: now };
    policyRead = kept;
    read.catch(() => {
      if (policyRead === kept) policyRead = undefined;
    });
    return read;
  }

  /** The seller's window before this start, on the seller's own clock. */
  async function policyAt(
    startAt: string,
    zone: string,
    ctl: Ctl
  ): Promise<BookingPolicy> {
    const { windowSeconds, ...rest } = await policy(ctl);
    return {
      ...rest,
      cancelBy:
        windowSeconds === undefined
          ? undefined
          : instantAtPlace(
              new Date(
                Date.parse(startAt) - windowSeconds * 1000
              ).toISOString(),
              zone
            ),
    };
  }

  /**
   * `shown` is given after a write Square has made (book, move, cancel): the policy the person saw
   * before the yes. A failed profile read then falls back to it, so a made booking is never
   * reported as failed (cold audit 10). A read (lookup) has no fallback, and its failure is the
   * read's.
   */
  async function bookingOf(
    json: JsonValue,
    ctl: Ctl,
    shown?: BookingPolicy
  ): Promise<AppointmentBooking> {
    const read = z.looseObject({ booking: bookingSchema }).safeParse(json);
    if (!read.success) {
      throw new PortError(
        "appointments.unreadable",
        "Square answered something unreadable.",
        {
          retryable: false,
        }
      );
    }
    const booking = read.data.booking;
    const zone = await zoneOf(booking.location_id, ctl);
    const segment = booking.appointment_segments?.[0];
    return {
      bookingId: booking.id,
      confirmationCode: booking.id,
      locationId: booking.location_id,
      serviceId: segment?.service_variation_id,
      staffId: segment?.team_member_id,
      at: instantToWall(booking.start_at, zone),
      status: statusOf(booking.status),
      policy:
        shown === undefined
          ? await policyAt(booking.start_at, zone, ctl)
          : await policyAt(booking.start_at, zone, ctl).catch(() => shown),
      version: booking.version,
    };
  }

  return {
    partner: "square-appointments",
    // A Square customer needs only a name; an email or a phone goes where the person gives it.
    needs: { required: [], optional: ["email", "phone"] },
    supplier: "Square Appointments",
    can: {
      availability: true,
      book: true,
      change: true,
      cancel: true,
      lookup: true,
      idempotentBook: true,
    },
    async availability(query, ctl) {
      const zone = await zoneOf(query.locationId, ctl);
      const filter: JsonObject = {
        start_at_range: {
          start_at: wallToInstant(query.from, zone),
          end_at: wallToInstant(query.to, zone),
        },
        location_id: query.locationId,
      };
      if (query.serviceId) {
        const segment: JsonObject = { service_variation_id: query.serviceId };
        if (query.staffId)
          segment.team_member_id_filter = { any: [query.staffId] };
        filter.segment_filters = [segment];
      }
      const json = await call("POST", "/v2/bookings/availability/search", ctl, {
        query: { filter },
      });
      const read = z
        .looseObject({
          availabilities: z
            .array(
              z.looseObject({
                start_at: z.string(),
                location_id: z.string(),
                appointment_segments: z.array(segmentSchema),
              })
            )
            .optional(),
        })
        .safeParse(json);
      const slots: AppointmentSlot[] = [];
      for (const one of read.data?.availabilities ?? []) {
        const segment = one.appointment_segments[0];
        slots.push({
          locationId: one.location_id,
          serviceId: segment?.service_variation_id,
          staffId: segment?.team_member_id,
          at: instantToWall(one.start_at, zone),
          startsAt: one.start_at,
          durationMinutes: one.appointment_segments.reduce(
            (sum, part) => sum + (part.duration_minutes ?? 0),
            0
          ),
          token: JSON.stringify(one.appointment_segments),
          // oxlint-disable-next-line eslint/no-await-in-loop -- The profile is read once and kept.
          policy: await policyAt(one.start_at, zone, ctl),
        });
      }
      return slots;
    },
    async book(request, ctl) {
      let customerId = request.client.providerClientId;
      if (!customerId) {
        const customer: JsonObject = {
          idempotency_key: `${request.idempotencyKey}:customer`,
          given_name: request.client.givenName,
          family_name: request.client.familyName,
        };
        if (request.client.email) customer.email_address = request.client.email;
        if (request.client.phone) customer.phone_number = request.client.phone;
        const created = z
          .looseObject({ customer: z.looseObject({ id: z.string() }) })
          .safeParse(await call("POST", "/v2/customers", ctl, customer));
        customerId = created.data?.customer.id;
        if (!customerId)
          throw new PortError(
            "appointments.unreadable",
            "Square made no customer.",
            { retryable: false }
          );
      }
      const zone = await zoneOf(request.slot.locationId, ctl);
      const booking: JsonObject = {
        start_at: request.slot.startsAt ?? wallToInstant(request.slot.at, zone),
        location_id: request.slot.locationId,
        customer_id: customerId,
        appointment_segments: segmentsOf(request.slot),
      };
      if (request.note) booking.customer_note = request.note;
      return bookingOf(
        await call("POST", "/v2/bookings", ctl, {
          idempotency_key: request.idempotencyKey,
          booking,
        }),
        ctl,
        request.slot.policy
      );
    },
    async lookup(bookingId, ctl) {
      try {
        return await bookingOf(
          await call(
            "GET",
            `/v2/bookings/${encodeURIComponent(bookingId)}`,
            ctl
          ),
          ctl
        );
      } catch (error) {
        if (
          error instanceof PartnerRefusedError &&
          error.refusal === "not_found"
        )
          return null;
        throw error;
      }
    },
    async change(request, ctl) {
      const zone = await zoneOf(request.to.locationId, ctl);
      const booking: JsonObject = {
        start_at: request.to.startsAt ?? wallToInstant(request.to.at, zone),
        appointment_segments: segmentsOf(request.to),
      };
      if (request.booking.version !== undefined)
        booking.version = request.booking.version;
      return bookingOf(
        await call(
          "PUT",
          `/v2/bookings/${encodeURIComponent(request.booking.bookingId)}`,
          ctl,
          {
            idempotency_key: request.idempotencyKey,
            booking,
          }
        ),
        ctl,
        request.to.policy
      );
    },
    async cancel(request, ctl) {
      // The seller's clock is read before the write, as book and change do, so a failed read
      // stops the cancel instead of failing after Square has made it (cold audit 10).
      await zoneOf(request.booking.locationId, ctl);
      const body: JsonObject = { idempotency_key: request.idempotencyKey };
      if (request.booking.version !== undefined)
        body.booking_version = request.booking.version;
      return bookingOf(
        await call(
          "POST",
          `/v2/bookings/${encodeURIComponent(request.booking.bookingId)}/cancel`,
          ctl,
          body
        ),
        ctl,
        request.booking.policy
      );
    },
  };
}
