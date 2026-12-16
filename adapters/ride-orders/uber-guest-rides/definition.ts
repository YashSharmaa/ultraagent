import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import type { RidePort } from "@core/ports/booking/rides";
import { createUberGuestRidesPort } from "./port";

/**
 * Uber Guest Rides (round 2b, builder RD, decision RDE8): Uber requests, tracks and cancels a ride
 * for the person through an Uber for Business organisation. Off until the founders hold an
 * organisation, Uber grants the `guests.trips` scope, and the three keys are set.
 */
export function uberGuestRidesDefinition(): OnDemandAdapterDefinition<
  "ride",
  RidePort
> {
  return withProbe(
    defineOnDemandAdapter({
      vertical: "ride",
      route: "partner",
      requiredEnv: [
        "UBER_GUEST_CLIENT_ID",
        "UBER_GUEST_CLIENT_SECRET",
        "UBER_GUEST_ORG_UUID",
      ],
      optionalEnv: ["UBER_GUEST_SANDBOX_RUN"],
      create: createUberGuestRidesPort,
      handling: {
        adapterId: "uber-guest-rides",
        vendor: {
          kind: "third-party",
          name: "Uber",
          legalEntity: "Uber Technologies, Inc.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Both ends of the ride, and at the request the rider's first name, last name and number, which Uber needs to text them the driver's details.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Uber keeps trip records under its own retention; none is stated for Guest Rides.",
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
            note: "The person chose Uber for this ride; what the ride needs goes to Uber, and only after their yes.",
          },
        ],
        features: {},
        evidence: [
          {
            claim:
              "Guest Rides lets an organisation request an Uber for a guest; client credentials with the guests.trips scope and the x-uber-organizationuuid header",
            url: "https://developer.uber.com/docs/guest-rides/references/api/v1/guest-trips-post",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Trip estimates give an upfront fare with a fare_id or an estimate range with a surge multiplier, the pick-up estimate, and each product's minimum cancellation fee and grace period",
            url: "https://developer.uber.com/docs/guest-rides/references/api/v1/guest-trips-estimates-post",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Cancel Guest Trip is DELETE /v1/guests/trips/{request_id}, 204 on success",
            url: "https://developer.uber.com/docs/guest-rides/references/api/v1/guest-trips-request_id-delete",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Business API scopes are privileged: an app is approved per organisation by Uber",
            url: "https://developer.uber.com/docs/businesses/receipts/guides/account-setup",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-14",
      },
    }),
    noFreeProbe.tokenExchange
  );
}
