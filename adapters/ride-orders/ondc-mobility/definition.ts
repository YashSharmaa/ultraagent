import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import type { RidePort } from "@core/ports/booking/rides";
import { createOndcMobilityPort } from "./port";

/**
 * Rides on ONDC (round 2b, builder RD, decision RDE9): Namma Yatri and every other TRV10 seller,
 * through our own buyer-app client in India. Off until the founders register a buyer app with
 * ONDC, pass its pre-production tests, and run the client; then three names point here.
 */
export function ondcMobilityDefinition(): OnDemandAdapterDefinition<
  "ride",
  RidePort
> {
  return withProbe(
    defineOnDemandAdapter({
      vertical: "ride",
      route: "partner",
      requiredEnv: ["ONDC_BAP_CLIENT_URL", "ONDC_BAP_ID", "ONDC_BAP_URI"],
      create: createOndcMobilityPort,
      handling: {
        adapterId: "ondc-mobility",
        vendor: {
          kind: "third-party",
          name: "ONDC mobility sellers (Namma Yatri and others)",
          legalEntity:
            "Open Network for Digital Commerce, and each seller on it",
          parentJurisdiction: "IN",
        },
        processing: {
          geo: "country:IN",
          scope: "country",
          enforcement: "none",
          note: "Our own buyer-app client runs in India and signs each message; each seller is an Indian ride app. Both ends of the ride, and at the request the rider's first name and number, which the driver needs.",
        },
        atRest: {
          geo: "country:IN",
          scope: "country",
          enforcement: "none",
          note: "Each seller keeps ride records under ONDC's network policy; none is stated per seller.",
        },
        metadata: { geo: "country:IN", scope: "country", enforcement: "none" },
        tlsTermination: {
          geo: "country:IN",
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
            note: "The person chose this seller's ride; what the ride needs goes to it, and only after their yes.",
          },
        ],
        features: {},
        evidence: [
          {
            claim:
              "ONDC TRV10 (on-demand ride hailing) is an adaptation of the Beckn mobility specification: search, select, init, confirm, status, track and cancel with soft and confirm cancel, cancellation terms by fulfillment state",
            url: "https://github.com/ONDC-Official/mobility-specification/tree/draft-TRV10-2.1.0",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Namma Yatri sells its rides on ONDC to buyer apps",
            url: "https://yourstory.com/2023/03/ondc-onboards-auto-booking-app-namma-yatri",
            sourceType: "W",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Network participants complete end-to-end testing with ONDC's reference apps before going live",
            url: "https://github.com/ONDC-Official",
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
