import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * Shop Pay and Shopify's agent checkout. Announced for personal agents with the card never shared
 * with the agent. Regions and the terms for an agent like ours are not stated, so it is planned.
 */
export const shopPayDefinition: AdapterFor<"payments"> = plannedAdapter({
  paymentMode: "partner",
  handling: {
    adapterId: "shop-pay",
    port: "payments",
    vendor: {
      kind: "third-party",
      name: "Shopify",
      legalEntity: "Shopify Inc.",
      parentJurisdiction: "CA",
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
          "Shop Pay in personal agents, with the card never shared with the agent",
        url: "https://www.shopify.com/news/fall-26-edition-merchant",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
