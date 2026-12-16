import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineParcelsAdapter } from "@core/ports/parcels";
import type { ParcelsAdapterDefinition } from "@core/ports/parcels";
import { createUpsTrackingPort } from "./port";

/**
 * The UPS Track API, with the founders' own UPS developer app. Only a tracking number is sent, to
 * the courier already carrying the parcel. Off until the keys exist (decision PUX2).
 */
export function upsTrackingDefinition(): ParcelsAdapterDefinition {
  return withProbe(
    defineParcelsAdapter({
      requiredEnv: ["UPS_CLIENT_ID", "UPS_CLIENT_SECRET"],
      optionalEnv: ["UPS_ENVIRONMENT"],
      create: createUpsTrackingPort,
      handling: {
        adapterId: "ups-tracking",
        port: "parcels",
        vendor: {
          kind: "third-party",
          name: "UPS",
          legalEntity: "United Parcel Service of America, Inc.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "UPS does not say where the Track API runs.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "UPS keeps its own tracking records; we send it only a number it issued.",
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
            note: "Only the tracking number of a parcel UPS already carries is sent: no name, address, email or phone.",
          },
        ],
        features: {},
        evidence: [
          {
            claim: "OAuth client credentials and the Track API",
            url: "https://developer.ups.com/api/reference?loc=en_US#tag/Tracking",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Privacy notice",
            url: "https://www.ups.com/us/en/support/shipping-support/legal-terms-conditions/privacy-notice.page",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    }),
    noFreeProbe.tokenExchange
  );
}
