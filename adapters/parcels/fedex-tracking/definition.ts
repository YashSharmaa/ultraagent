import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineParcelsAdapter } from "@core/ports/parcels";
import type { ParcelsAdapterDefinition } from "@core/ports/parcels";
import { createFedexTrackingPort } from "./port";

/**
 * FedEx Basic Integrated Visibility (Track), with the founders' own FedEx developer project. Only a
 * tracking number is sent, to the courier already carrying the parcel. Off until the keys exist.
 */
export function fedexTrackingDefinition(): ParcelsAdapterDefinition {
  return withProbe(
    defineParcelsAdapter({
      requiredEnv: ["FEDEX_CLIENT_ID", "FEDEX_CLIENT_SECRET"],
      optionalEnv: ["FEDEX_ENVIRONMENT"],
      create: createFedexTrackingPort,
      handling: {
        adapterId: "fedex-tracking",
        port: "parcels",
        vendor: {
          kind: "third-party",
          name: "FedEx",
          legalEntity: "Federal Express Corporation",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "FedEx does not say where the Track API runs.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "FedEx keeps its own tracking records; we send it only a number it issued.",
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
            note: "Only the tracking number of a parcel FedEx already carries is sent: no name, address, email or phone.",
          },
        ],
        features: {},
        evidence: [
          {
            claim: "The Track API (Basic Integrated Visibility) and its OAuth",
            url: "https://developer.fedex.com/api/en-us/catalog/track/docs.html",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Privacy policy",
            url: "https://www.fedex.com/en-us/trust-center/privacy.html",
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
