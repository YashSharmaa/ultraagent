import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineParcelsAdapter } from "@core/ports/parcels";
import type { ParcelsAdapterDefinition } from "@core/ports/parcels";
import { createAftershipTrackingPort } from "./port";

/**
 * AfterShip Tracking, one key for every courier here (decision PUX2): the route for Australia
 * Post, Delhivery and Blue Dart, whose own APIs read only a contract shipper's parcels, and the
 * fallback behind the four couriers' own. AfterShip is our processor, not the parcel's carrier:
 * it is sent the number and the courier's slug only, and each tracking is deleted once delivered.
 * Off until the founders add the key and the data policy allows it in a market.
 */
export function aftershipTrackingDefinition(): ParcelsAdapterDefinition {
  return withProbe(
    defineParcelsAdapter({
      requiredEnv: ["AFTERSHIP_API_KEY"],
      create: createAftershipTrackingPort,
      handling: {
        adapterId: "aftership-tracking",
        port: "parcels",
        vendor: {
          kind: "third-party",
          name: "AfterShip",
          legalEntity: "AfterShip Ltd.",
          parentJurisdiction: "HK",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "AfterShip does not state a processing region per customer.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Each tracking is kept until we delete it, which we do once it is delivered or back with the sender.",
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
        dpa: {
          url: "https://www.aftership.com/legal/dpa",
          signed: false,
          transferMechanisms: [],
        },
        subProcessors: {
          listUrl: "https://www.aftership.com/legal/sub-processors",
          noticeDays: null,
          lastReviewed: "2026-11-14",
        },
        namedExceptions: [],
        features: {},
        evidence: [
          {
            claim:
              "2025-07 base URL, the as-api-key header and Create Tracking",
            url: "https://www.aftership.com/docs/tracking/2025-07/quickstart/api-quick-start",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Migration guide naming the 2025-07 base URL",
            url: "https://www.aftership.com/docs/tracking/2025-07/migration-guide-from-legacy",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Blue Dart through AfterShip needs the shipper's own credentials for some numbers",
            url: "https://support.aftership.com/en/article/integrate-bluedart-with-aftership-tracking-rvw014",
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
