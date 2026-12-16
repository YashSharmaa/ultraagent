import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createUberLinkPort } from "./port";

/**
 * An Uber universal link with the drop-off filled in. Nothing is sent from here.
 */
export const uberLinkDefinition: AdapterFor<"rides"> = defineAdapter({
  create: createUberLinkPort,
  handling: {
    adapterId: "uber-link",
    port: "rides",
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
      lastReviewed: "2026-11-06",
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
          "Universal links prefill pickup, dropoff and product with no approval",
        url: "https://developer.uber.com/docs/riders/ride-requests/tutorials/deep-links/introduction",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
