import { defineParcelsAdapter } from "@core/ports/parcels";
import type { ParcelsAdapterDefinition } from "@core/ports/parcels";
import { createCourierLinkPort } from "./port";

/**
 * A link to the courier's own tracking page for one parcel. Nothing is sent from here: the
 * person's own phone opens it. The last route for every courier, and always there.
 */
export function courierLinkDefinition(): ParcelsAdapterDefinition {
  return defineParcelsAdapter({
    requiredEnv: [],
    create: createCourierLinkPort,
    handling: {
      adapterId: "courier-link",
      port: "parcels",
      vendor: {
        kind: "third-party",
        name: "Each courier's own tracking page",
        legalEntity:
          "USPS, UPS, FedEx, DHL, Australia Post, Delhivery, Blue Dart (each its own)",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from here. The person's own phone opens the link.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from here. The person's own phone opens the link.",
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
          note: "Nothing leaves from here. The link carries only the tracking number, to the courier already carrying the parcel, when the person taps it.",
        },
      ],
      features: {},
      evidence: [
        {
          claim: "USPS tracking page takes the number as tLabels",
          url: "https://tools.usps.com/go/TrackConfirmAction_input",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim: "UPS tracking page takes the number as tracknum",
          url: "https://www.ups.com/track",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
}
