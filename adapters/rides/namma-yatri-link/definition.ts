import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createNammaYatriLinkPort } from "./port";

/**
 * Namma Yatri by link (round 2b, builder RD). Nothing is sent from here: the person's own phone opens it.
 */
export const nammaYatriLinkDefinition: AdapterFor<"rides"> = defineAdapter({
  create: createNammaYatriLinkPort,
  handling: {
    adapterId: "namma-yatri-link",
    port: "rides",
    vendor: {
      kind: "third-party",
      name: "Namma Yatri",
      legalEntity: "Moving Tech Innovations Private Limited",
      parentJurisdiction: "IN",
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
    training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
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
        note: "Nothing leaves from here. A link carries what it names to the vendor when the person taps it.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Namma Yatri's site links to its apps; rides are also sold on ONDC (TRV10) to any registered buyer app, which is the adapter ondc-mobility",
        url: "https://nammayatri.in/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-14",
  },
});
