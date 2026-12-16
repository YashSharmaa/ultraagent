import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createReserveWithGooglePort } from "./port";

/**
 * A booking provider's server on Reserve with Google's protocol (Booking Server API v3), OFF
 * until the founders sign an agreement with a provider that lets us call it and add its address
 * and credentials (decision BKR1). Google is not the processor here: the provider is, and it is
 * whoever signs. Its region, retention and training position come from that agreement; until then
 * each is unknown. A booking carries the guest's name, email and phone the person approved for
 * this restaurant, under the chosen-seller exception.
 */
export const reserveWithGoogleDefinition: AdapterFor<"reservations"> =
  defineAdapter({
    probe: noFreeProbe.unconfirmed,
    requiredEnv: [
      "BOOKING_SERVER_URL",
      "BOOKING_SERVER_USER",
      "BOOKING_SERVER_PASSWORD",
    ],
    usableEnv: { BOOKING_SERVER_URL: (value) => value.startsWith("https://") },
    create: createReserveWithGooglePort,
    handling: {
      adapterId: "reserve-with-google",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "A Reserve with Google booking provider",
        legalEntity: "Named in the provider agreement",
        parentJurisdiction: "UNKNOWN",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "The provider's region, from its agreement.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "The restaurant and its provider keep the booking as their own record.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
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
          note: "A search carries no one's details. A booking carries the guest's name, email and phone, which the person approved for this restaurant.",
        },
      ],
      features: {},
      evidence: [
        {
          claim:
            "The Actions Center calls the provider's booking server: HealthCheck, BatchAvailabilityLookup, CreateBooking, UpdateBooking, GetBookingStatus and ListBookings under /v3, with HTTP basic auth; business failures come back with HTTP 200",
          url: "https://developers.google.com/actions-center/verticals/dining/guides/end-to-end-integration/implement-booking-server",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim: "Every write but UpdateBooking carries an idempotency token",
          url: "https://developers.google.com/actions-center/verticals/reservations/e2e/reference/booking-server-api-rest/e2e-definitions/proto-interface",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
