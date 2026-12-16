import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * Google's Universal Commerce Protocol. Link proxies it behind a gate, and Google's direct route
 * is for partners, so it is planned until one of them lets us in.
 */
export const ucpDefinition: AdapterFor<"payments"> = plannedAdapter({
  paymentMode: "partner",
  handling: {
    adapterId: "ucp",
    port: "payments",
    vendor: {
      kind: "third-party",
      name: "Google",
      legalEntity: "Google LLC",
      parentJurisdiction: "US",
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
        claim: "Stripe recommends the UCP payment handler spec for sellers",
        url: "https://docs.stripe.com/agentic-commerce/sellers/use-cases/booking.md",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
