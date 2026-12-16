import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineParcelsAdapter } from "@core/ports/parcels";
import type { ParcelsAdapterDefinition } from "@core/ports/parcels";
import { createUspsTrackingPort } from "./port";

/**
 * USPS Tracking 3.x, with the founders' own USPS developer app. Only a tracking number is sent, to
 * the courier already carrying the parcel. Off until the keys exist (decision PUX2). Stated no
 * stronger than the pages read on 2026-11-14.
 */
export function uspsTrackingDefinition(): ParcelsAdapterDefinition {
  return withProbe(
    defineParcelsAdapter({
      requiredEnv: ["USPS_CLIENT_ID", "USPS_CLIENT_SECRET"],
      optionalEnv: ["USPS_ENVIRONMENT"],
      create: createUspsTrackingPort,
      handling: {
        adapterId: "usps-tracking",
        port: "parcels",
        vendor: {
          kind: "third-party",
          name: "USPS",
          legalEntity: "United States Postal Service",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "US",
          scope: "country",
          enforcement: "none",
          note: "A US federal agency's own API.",
        },
        atRest: {
          geo: "US",
          scope: "country",
          enforcement: "none",
          note: "USPS keeps its own tracking records; we send it only a number it issued.",
        },
        metadata: { geo: "US", scope: "country", enforcement: "none" },
        tlsTermination: { geo: "US", scope: "country", enforcement: "none" },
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
            note: "Only the tracking number of a parcel USPS already carries is sent: no name, address, email or phone.",
          },
        ],
        features: {},
        evidence: [
          {
            claim: "Tracking v3 uses OAuth client credentials",
            url: "https://www.usps.com/business/api-access.htm",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "The tracking API's reference",
            url: "https://developers.usps.com/trackingv3",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Privacy policy",
            url: "https://about.usps.com/who/legal/privacy-policy/full-privacy-policy.htm",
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
