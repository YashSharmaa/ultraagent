/**
 * Mindbody's Public API v6, for a studio, spa or salon that activated our source (its owner opens
 * Mindbody's activation link): the bookable times of a session type, a booking for a client of
 * that site, read back by its id, moved with UpdateAppointment, and cancelled with its `Execute`
 * set to `cancel`. Times are the site's own wall clock. Mindbody turns away only an identical
 * request still in flight, so a booking whose answer was lost is never sent again.
 *
 * A location id here is `<siteId>:<locationId>`, since every Mindbody business is a site of its
 * own. The sandbox is site -99. OFF until a key and a user token are added (decision APT2).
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
} from "@core/ports/booking/appointments";

const host = "https://api.mindbodyonline.com/public/v6";
const limitMs = 8000;

const appointmentSchema = z.looseObject({
  Id: z.number(),
  Status: z.string(),
  StartDateTime: z.string(),
  LocationId: z.number(),
  StaffId: z.number().optional(),
  SessionTypeId: z.number().optional(),
});

function statusOf(status: string): PartnerBookingStatus {
  switch (status) {
    case "Booked":
    case "Confirmed":
    case "Arrived":
    case "Completed":
      return "confirmed";
    case "Requested":
    case "Unconfirmed":
      return "pending";
    case "Cancelled":
    case "LateCancelled":
    case "NoShow":
      return "cancelled";
    default:
      return "pending";
  }
}

function split(locationId: string) {
  const [site, location] = locationId.split(":");
  if (!site || !location) {
    throw new PartnerRefusedError(
      "not_found",
      "A Mindbody location is <siteId>:<locationId>."
    );
  }
  return { site, location: Number(location) };
}

/** A new client at the business: a name, and an email and a phone where they were given. */
function clientOf(client: AppointmentClient): JsonObject {
  const body: JsonObject = {
    FirstName: client.givenName,
    LastName: client.familyName,
  };
  if (client.email) body.Email = client.email;
  if (client.phone) body.MobilePhone = client.phone;
  return body;
}

function required(booking: AppointmentBooking | null) {
  if (!booking) {
    throw new PortError(
      "appointments.unreadable",
      "Mindbody answered something unreadable.",
      { retryable: false }
    );
  }
  return booking;
}

export function createMindbodyPort(deps: AdapterDeps): AppointmentPartnerPort {
  async function call(
    site: string,
    method: string,
    path: string,
    ctl: Ctl,
    body?: JsonObject
  ): Promise<JsonValue> {
    const key = deps.env.MINDBODY_API_KEY;
    const token = deps.env.MINDBODY_USER_TOKEN;
    if (!key || !token) {
      throw new PortError(
        "appointments.missing_key",
        "MINDBODY_API_KEY or MINDBODY_USER_TOKEN is not set.",
        {
          retryable: true,
        }
      );
    }
    const response = await deps
      .fetch(`${host}${path}`, {
        method,
        headers: {
          "api-key": key,
          siteid: site,
          authorization: token,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "appointments.unreachable",
          "Mindbody did not answer.",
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
        "Mindbody has no such appointment."
      );
    if (response.status === 409)
      throw new PartnerRefusedError(
        "double_booking",
        "Mindbody is still booking that."
      );
    if (response.status >= 400 && response.status < 500) {
      const code = z
        .looseObject({ Error: z.looseObject({ Code: z.string() }).optional() })
        .safeParse(json).data?.Error?.Code;
      throw new PartnerRefusedError(
        code && /Unavailable|Conflict|NotBookable/iu.test(code)
          ? "slot_gone"
          : "not_allowed",
        `Mindbody refused it (${code ?? String(response.status)}).`
      );
    }
    if (!response.ok) {
      throw new PortError(
        "appointments.status",
        `Mindbody answered ${String(response.status)}.`,
        { retryable: true }
      );
    }
    return json;
  }

  function bookingOf(
    site: string,
    json: JsonValue,
    key: "Appointment" | "Appointments"
  ): AppointmentBooking | null {
    const read =
      key === "Appointment"
        ? z.looseObject({ Appointment: appointmentSchema }).safeParse(json).data
            ?.Appointment
        : z
            .looseObject({ Appointments: z.array(appointmentSchema) })
            .safeParse(json).data?.Appointments[0];
    if (!read) return null;
    return {
      bookingId: `${site}:${String(read.Id)}`,
      confirmationCode: String(read.Id),
      locationId: `${site}:${String(read.LocationId)}`,
      serviceId:
        read.SessionTypeId === undefined
          ? undefined
          : String(read.SessionTypeId),
      staffId: read.StaffId === undefined ? undefined : String(read.StaffId),
      at: read.StartDateTime.slice(0, 16),
      status: statusOf(read.Status),
      // Mindbody's API states no cancellation window, so none is claimed (APT5).
      policy: {},
    };
  }

  return {
    partner: "mindbody",
    // A Mindbody client needs only a name; an email or a phone goes where the person gives it.
    needs: { required: [], optional: ["email", "phone"] },
    supplier: "Mindbody",
    can: {
      availability: true,
      book: true,
      change: true,
      cancel: true,
      lookup: true,
      idempotentBook: false,
    },
    async availability(query, ctl) {
      const { site, location } = split(query.locationId);
      const params = new URLSearchParams({
        "request.locationIds": String(location),
        "request.startDate": `${query.from}:00`,
        "request.endDate": `${query.to}:00`,
      });
      if (query.serviceId)
        params.set("request.sessionTypeIds", query.serviceId);
      if (query.staffId) params.set("request.staffIds", query.staffId);
      const json = await call(
        site,
        "GET",
        `/appointment/bookableitems?${params.toString()}`,
        ctl
      );
      const read = z
        .looseObject({
          Availabilities: z
            .array(
              z.looseObject({
                StartDateTime: z.string(),
                EndDateTime: z.string().optional(),
                Staff: z.looseObject({ Id: z.number() }).optional(),
                SessionType: z.looseObject({ Id: z.number() }).optional(),
                Location: z.looseObject({ Id: z.number() }).optional(),
              })
            )
            .optional(),
        })
        .safeParse(json);
      return (read.data?.Availabilities ?? []).map((one) => ({
        locationId: `${site}:${String(one.Location?.Id ?? location)}`,
        serviceId: one.SessionType
          ? String(one.SessionType.Id)
          : query.serviceId,
        staffId: one.Staff ? String(one.Staff.Id) : query.staffId,
        at: one.StartDateTime.slice(0, 16),
        policy: {},
      }));
    },
    async book(request, ctl) {
      const { site, location } = split(request.slot.locationId);
      const appointment: JsonObject = {
        LocationId: location,
        SessionTypeId: Number(request.slot.serviceId),
        StaffId: Number(request.slot.staffId),
        StartDateTime: `${request.slot.at}:00`,
        SendEmail: true,
      };
      if (request.note) appointment.Notes = request.note;
      let clientId = request.client.providerClientId;
      if (!clientId) {
        const added = z
          .looseObject({
            Client: z.looseObject({ Id: z.union([z.string(), z.number()]) }),
          })
          .safeParse(
            await call(
              site,
              "POST",
              "/client/addclient",
              ctl,
              clientOf(request.client)
            )
          );
        clientId = added.data ? String(added.data.Client.Id) : undefined;
        if (!clientId)
          throw new PortError(
            "appointments.unreadable",
            "Mindbody made no client.",
            { retryable: false }
          );
      }
      return required(
        bookingOf(
          site,
          await call(site, "POST", "/appointment/addappointment", ctl, {
            ...appointment,
            ClientId: clientId,
          }),
          "Appointment"
        )
      );
    },
    async lookup(bookingId, ctl) {
      const [site, id] = bookingId.split(":");
      if (!site || !id) return null;
      try {
        return bookingOf(
          site,
          await call(
            site,
            "GET",
            `/appointment/staffappointments?request.appointmentIds=${encodeURIComponent(id)}`,
            ctl
          ),
          "Appointments"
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
      const { site } = split(request.booking.locationId);
      const update: JsonObject = {
        AppointmentId: Number(request.booking.confirmationCode),
        StartDateTime: `${request.to.at}:00`,
        SendEmail: true,
      };
      if (request.to.staffId) update.StaffId = Number(request.to.staffId);
      if (request.to.serviceId)
        update.SessionTypeId = Number(request.to.serviceId);
      return required(
        bookingOf(
          site,
          await call(
            site,
            "POST",
            "/appointment/updateappointment",
            ctl,
            update
          ),
          "Appointment"
        )
      );
    },
    async cancel(request, ctl) {
      const { site } = split(request.booking.locationId);
      return required(
        bookingOf(
          site,
          await call(site, "POST", "/appointment/updateappointment", ctl, {
            AppointmentId: Number(request.booking.confirmationCode),
            Execute: "cancel",
            SendEmail: true,
          }),
          "Appointment"
        )
      );
    },
  };
}
