/**
 * Zocdoc for Developers, a partner REST API for agents and apps (decision APT3): a provider at a
 * location's open times for one visit reason, a booking with the patient's details as Zocdoc's
 * form requires them, read back by its id, rescheduled and cancelled. Health data: what goes is
 * exactly the fields Zocdoc marks required (name, date of birth, sex at birth, phone, email and
 * address), insurance only where the person chose to give it, a visit reason by Zocdoc's own id,
 * and never a note (APT4). Zocdoc's own rule for agents is the person's explicit consent before
 * booking, changing or cancelling, which the lifecycle's yes is.
 *
 * Sandbox unless `ZOCDOC_ENVIRONMENT` says production. OFF until the founders are a Zocdoc
 * Developer Partner and add a token. A location id here is Zocdoc's `pr_…|lo_…` provider location.
 * Response shapes the public pages do not show are read loosely and checked in the sandbox first.
 */
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import type { PartnerBookingStatus } from "@core/ports/booking-partner";
import type {
  AppointmentBooking,
  AppointmentClient,
  AppointmentPartnerPort,
  AppointmentSlot,
} from "@core/ports/booking/appointments";

const limitMs = 8000;

const appointmentSchema = z.looseObject({
  appointment_id: z.string(),
  appointment_status: z.string(),
  start_time: z.string(),
  provider_location_id: z.string(),
  visit_reason_id: z.string().optional(),
});

function statusOf(status: string): PartnerBookingStatus {
  switch (status) {
    case "confirmed":
    case "rescheduled":
      return "confirmed";
    case "booking_failed":
      return "refused";
    case "cancelled":
      return "cancelled";
    default:
      return "pending";
  }
}

function idOf(json: JsonValue) {
  return (
    z
      .looseObject({ data: z.looseObject({ appointment_id: z.string() }) })
      .safeParse(json).data?.data.appointment_id ??
    z.looseObject({ appointment_id: z.string() }).safeParse(json).data
      ?.appointment_id
  );
}

/** The patient as Zocdoc's form takes them: its required fields, and insurance only if given. */
function patientOf(
  client: AppointmentClient & {
    bornOn: string;
    sexAtBirth: string;
    phone: string;
    email: string;
    address: NonNullable<AppointmentClient["address"]>;
  }
) {
  const patient: JsonObject = {
    first_name: client.givenName,
    last_name: client.familyName,
    date_of_birth: client.bornOn,
    sex_at_birth: client.sexAtBirth,
    phone_number: client.phone.replace(/\D/gu, "").slice(-10),
    email_address: client.email,
    patient_address: {
      address1: client.address.line1,
      city: client.address.city,
      state: client.address.region,
      zip_code: client.address.postcode,
    },
  };
  if (client.insurance) {
    const insurance: JsonObject = {};
    if (client.insurance.planId)
      insurance.insurance_plan_id = client.insurance.planId;
    if (client.insurance.memberId)
      insurance.insurance_member_id = client.insurance.memberId;
    if (client.insurance.selfPay) insurance.is_self_pay = true;
    patient.insurance = insurance;
  }
  return patient;
}

export function createZocdocPort(deps: AdapterDeps): AppointmentPartnerPort {
  const host =
    deps.env.ZOCDOC_ENVIRONMENT === "production"
      ? "https://api-developer.zocdoc.com"
      : "https://api-developer-sandbox.zocdoc.com";

  async function call(
    method: string,
    path: string,
    ctl: Ctl,
    body?: JsonObject
  ): Promise<JsonValue> {
    const token = deps.env.ZOCDOC_ACCESS_TOKEN;
    if (!token) {
      throw new PortError(
        "appointments.missing_key",
        "ZOCDOC_ACCESS_TOKEN is not set.",
        { retryable: true }
      );
    }
    const response = await deps
      .fetch(`${host}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "appointments.unreachable",
          "Zocdoc did not answer.",
          { retryable: true, cause }
        );
      });
    ctl.account?.({ kind: "search", calls: 1, state: "finished" });
    const json =
      jsonValueSchema.safeParse(await response.json().catch(() => ({}))).data ??
      {};
    if (response.status === 404)
      throw new PartnerRefusedError(
        "not_found",
        "Zocdoc has no such appointment."
      );
    if (response.status === 409)
      throw new PartnerRefusedError(
        "slot_gone",
        "Zocdoc says that time is gone."
      );
    if (response.status >= 400 && response.status < 500) {
      throw new PartnerRefusedError(
        "not_allowed",
        `Zocdoc refused it (${String(response.status)}).`
      );
    }
    if (!response.ok) {
      throw new PortError(
        "appointments.status",
        `Zocdoc answered ${String(response.status)}.`,
        { retryable: true }
      );
    }
    return json;
  }

  async function read(
    appointmentId: string,
    ctl: Ctl
  ): Promise<AppointmentBooking | null> {
    let json: JsonValue;
    try {
      json = await call(
        "GET",
        `/v1/appointments/${encodeURIComponent(appointmentId)}`,
        ctl
      );
    } catch (error) {
      if (error instanceof PartnerRefusedError && error.refusal === "not_found")
        return null;
      throw error;
    }
    const one = z.looseObject({ data: appointmentSchema }).safeParse(json)
      .data?.data;
    if (!one) return null;
    return {
      bookingId: one.appointment_id,
      confirmationCode: one.appointment_id,
      locationId: one.provider_location_id,
      serviceId: one.visit_reason_id,
      at: one.start_time.slice(0, 16),
      status: statusOf(one.appointment_status),
      policy: {},
    };
  }

  async function after(json: JsonValue, ctl: Ctl) {
    const id = idOf(json);
    if (!id)
      throw new PortError(
        "appointments.unreadable",
        "Zocdoc answered with no appointment id.",
        { retryable: false }
      );
    const booking = await read(id, ctl);
    if (!booking)
      throw new PortError(
        "appointments.unreadable",
        "Zocdoc could not read it back.",
        { retryable: false }
      );
    return booking;
  }

  return {
    partner: "zocdoc",
    // Zocdoc's own form: these are required, insurance only where the person gives it (APT4).
    needs: {
      required: ["bornOn", "sexAtBirth", "phone", "email", "address"],
      optional: ["insurance"],
    },
    supplier: "Zocdoc",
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
        provider_location_ids: query.locationId,
        start_date_in_provider_local_time: query.from.slice(0, 10),
        end_date_in_provider_local_time: query.to.slice(0, 10),
        patient_type: query.patientType ?? "new",
      });
      if (query.serviceId) params.set("visit_reason_id", query.serviceId);
      const json = await call(
        "GET",
        `/v1/provider_locations/availability?${params.toString()}`,
        ctl
      );
      const parsed = z
        .looseObject({
          data: z.array(
            z.looseObject({
              provider_location_id: z.string(),
              availability: z
                .array(z.looseObject({ start_time: z.string() }))
                .optional(),
              timeslots: z
                .array(z.looseObject({ start_time: z.string() }))
                .optional(),
            })
          ),
        })
        .safeParse(json);
      const slots: AppointmentSlot[] = [];
      for (const location of parsed.data?.data ?? []) {
        for (const slot of [
          ...(location.availability ?? []),
          ...(location.timeslots ?? []),
        ]) {
          const at = slot.start_time.slice(0, 16);
          if (at < query.from || at > query.to) continue;
          slots.push({
            locationId: location.provider_location_id,
            serviceId: query.serviceId,
            at,
            startsAt: slot.start_time,
            policy: {},
          });
        }
      }
      return slots;
    },
    async book(request, ctl) {
      const client = request.client;
      if (
        !client.bornOn ||
        !client.sexAtBirth ||
        !client.phone ||
        !client.email ||
        !client.address
      ) {
        throw new PartnerRefusedError(
          "not_allowed",
          "Zocdoc's form needs a detail that was not given."
        );
      }
      if (!request.reasonId)
        throw new PartnerRefusedError(
          "not_allowed",
          "Zocdoc needs a visit reason id."
        );
      return after(
        await call("POST", "/v1/appointments", ctl, {
          appointment_type: "providers",
          data: {
            start_time: request.slot.startsAt ?? request.slot.at,
            visit_reason_id: request.reasonId,
            provider_location_id: request.slot.locationId,
            patient_type: "new",
            // Never a note: health bookings carry none (APT4).
            patient: patientOf({
              ...client,
              bornOn: client.bornOn,
              sexAtBirth: client.sexAtBirth,
              phone: client.phone,
              email: client.email,
              address: client.address,
            }),
          },
        }),
        ctl
      );
    },
    lookup: (bookingId, ctl) => read(bookingId, ctl),
    async change(request, ctl) {
      await call("POST", "/v1/appointments/reschedule", ctl, {
        appointment_id: request.booking.bookingId,
        start_time: request.to.startsAt ?? request.to.at,
      });
      return after({ appointment_id: request.booking.bookingId }, ctl);
    },
    async cancel(request, ctl) {
      await call("POST", "/v1/appointments/cancel", ctl, {
        appointment_id: request.booking.bookingId,
      });
      return after({ appointment_id: request.booking.bookingId }, ctl);
    },
  };
}
