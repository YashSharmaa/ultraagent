import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createDuffelStaysPort } from "./port";

/**
 * Duffel Stays, for hotel search and booking, after Duffel grants access. A search carries a
 * point, dates and how many stay, and a booking the guests the person approved. Region unstated.
 */
export const duffelStaysDefinition: AdapterFor<"stays"> = defineAdapter({
  probe: { kind: "same-as", adapter: "duffel" },
  requiredEnv: ["DUFFEL_API_TOKEN"],
  create: createDuffelStaysPort,
  // $0.005 a search past its ratio of searches to bookings, priced on every search, which errs
  // high (read 2026-11-10).
  pricing: (usage) =>
    usage.calls === undefined ? undefined : usage.calls * 5_000,
  handling: {
    adapterId: "duffel-stays",
    port: "stays",
    vendor: {
      kind: "third-party",
      name: "Duffel",
      legalEntity: "Duffel Technology Ltd",
      parentJurisdiction: "GB",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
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
        note: "What goes is a query with nothing of the person in it, or what they approved for this seller.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Stays needs a request for access, and searches by radius around a point",
        url: "https://duffel.com/docs/guides/getting-started-with-stays",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
