import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import type { RidePort } from "@core/ports/booking/rides";
import { createOlaPartnerPort } from "./port";

/**
 * Ola's partner API (round 2b, builder RD, decision RDE8): a ride requested, tracked and cancelled
 * on the person's own Ola account. Off until Ola issues us a partner key and the person links
 * their Ola sign-in.
 */
export function olaPartnerDefinition(): OnDemandAdapterDefinition<
  "ride",
  RidePort
> {
  return withProbe(
    defineOnDemandAdapter({
      vertical: "ride",
      route: "partner",
      requiredEnv: ["OLA_APP_TOKEN"],
      optionalEnv: ["OLA_API_BASE"],
      create: createOlaPartnerPort,
      handling: {
        adapterId: "ola-partner",
        vendor: {
          kind: "third-party",
          name: "Ola",
          legalEntity: "ANI Technologies Private Limited",
          parentJurisdiction: "IN",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "country",
          enforcement: "none",
          note: "Both ends of the ride and the ride type, on the person's own Ola account. No name or number is sent from here: Ola has them already.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "country",
          enforcement: "none",
          note: "Ola keeps the person's rides on their account under its own policy.",
        },
        metadata: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "country",
          enforcement: "none",
        },
        humanAccess: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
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
            note: "The person chose Ola and their own Ola account for this ride; what the ride needs goes to Ola, after their yes.",
          },
        ],
        features: {},
        evidence: [
          {
            claim:
              "Create booking takes a partner X-APP-TOKEN and the user's bearer token, pickup and drop, category and an optional fare_id that locks an upfront price",
            url: "https://developers.olacabs.com/docs/cab-booking",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Track ride gives booking_status (ALLOTMENT_PENDING, CALL_DRIVER, CLIENT_LOCATED, IN_PROGRESS, COMPLETED, BOOKING_CANCELLED, ALLOTMENT_FAILED), driver, cab, otp and share_ride_url",
            url: "https://developers.olacabs.com/docs/cab-track-ride",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Products give each category's eta and cancellation_policy, and estimates with amount_min, amount_max and an upfront fare",
            url: "https://developers.olacabs.com/docs/ride-estimate",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Cancel takes a booking_id and a reason from the listed cancel reasons; RIDE_IN_PROGRESS and BOOKING_ALREADY_COMPLETED refuse it",
            url: "https://developers.olacabs.com/docs/ride-cancel",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-14",
      },
    }),
    noFreeProbe.unconfirmed
  );
}
