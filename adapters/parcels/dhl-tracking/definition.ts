import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineParcelsAdapter } from "@core/ports/parcels";
import type { ParcelsAdapterDefinition } from "@core/ports/parcels";
import { createDhlTrackingPort } from "./port";

/**
 * DHL Shipment Tracking - Unified, with the founders' own DHL developer app. Only a tracking number
 * is sent, to the group already carrying the parcel. Off until the key exists (decision PUX2).
 */
export function dhlTrackingDefinition(): ParcelsAdapterDefinition {
  return withProbe(
    defineParcelsAdapter({
      requiredEnv: ["DHL_API_KEY"],
      create: createDhlTrackingPort,
      handling: {
        adapterId: "dhl-tracking",
        port: "parcels",
        vendor: {
          kind: "third-party",
          name: "DHL",
          legalEntity: "Deutsche Post AG (DHL Group)",
          parentJurisdiction: "DE",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "The endpoint is api-eu.dhl.com; DHL does not state where it runs.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "DHL keeps its own tracking records; we send it only a number it issued.",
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
            note: "Only the tracking number of a parcel DHL already carries is sent: no name, address, email or phone.",
          },
        ],
        features: {},
        evidence: [
          {
            claim:
              "Base URL, the DHL-API-Key header, and the demo key's mocked answers",
            url: "https://developer.dhl.com/api-reference/shipment-tracking",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Privacy notice",
            url: "https://www.dhl.com/global-en/home/footer/data-privacy.html",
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
