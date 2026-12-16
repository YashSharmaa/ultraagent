import { noFreeProbe, withProbe } from "@core/ports/common";
import {
  appointmentPartnerSeat,
  defineAppointmentAdapter,
} from "@core/ports/booking/appointments";
import { createSquareAppointmentsPort } from "./port";

/**
 * Square's Bookings API, for a seller on Square Appointments who authorised our app. What goes is
 * the slot and the details the seller's booking needs (a name, an email, a phone), into the
 * seller's own customer record at Square. OFF until a seller's token is added (decision APT2).
 * Read on 2026-11-14.
 */
export function squareAppointmentsDefinition() {
  return withProbe(
    defineAppointmentAdapter({
      family: "square",
      requiredEnv: ["SQUARE_APPOINTMENTS_ACCESS_TOKEN"],
      optionalEnv: ["SQUARE_APPOINTMENTS_ENVIRONMENT"],
      create: (deps) =>
        appointmentPartnerSeat(createSquareAppointmentsPort(deps)),
      handling: {
        adapterId: "square-appointments",
        port: "appointments",
        vendor: {
          kind: "third-party",
          name: "Square",
          legalEntity: "Block, Inc.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "The seller's own Square account; its region is Square's and the seller's, not stated per call.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "The booking and customer record are the seller's, kept by Square under the seller's own terms.",
        },
        metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
        },
        humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
        training: {
          usesContentByDefault: "unknown",
          disabledBy: "not-applicable",
        },
        retention: {
          defaultContentDays: "unknown",
          zdr: { available: false, activeForUs: false, carveOuts: [] },
          metadataDays: "unknown",
        },
        dpa: { url: null, signed: false, transferMechanisms: [] },
        subProcessors: {
          listUrl: null,
          noticeDays: null,
          lastReviewed: "2026-11-14",
        },
        namedExceptions: [
          {
            id: "chosen-seller",
            covers: ["processing", "atRest", "metadata", "training"],
            note: "What goes is what the person approved for this seller's booking, to the seller they chose.",
          },
        ],
        features: {},
        evidence: [
          {
            claim:
              "SearchAvailability, CreateBooking, UpdateBooking, CancelBooking and RetrieveBooking take buyer-level APPOINTMENTS_READ and APPOINTMENTS_WRITE",
            url: "https://developer.squareup.com/docs/oauth-api/square-permissions",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Search availability, then CreateBooking with the customer id and the slot's segments",
            url: "https://developer.squareup.com/docs/bookings-api/use-the-api",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "The business booking profile holds allow_user_cancel and business_appointment_settings with cancellation_window_seconds and cancellation_fee_money",
            url: "https://developer.squareup.com/reference/square/objects/BusinessAppointmentSettings",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    }),
    noFreeProbe.unconfirmed
  );
}
