import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createDuffelPort } from "./port";

/**
 * Duffel, for flight search and booking. Its region is not stated. A search carries airports,
 * dates and how many travel, and a booking carries the travellers the person approved, each under
 * the chosen-seller exception. Whether it trains on what it is sent is not stated either.
 */
export const duffelDefinition: AdapterFor<"flights"> = defineAdapter({
  probe: {
    kind: "status-call",
    proves: ["DUFFEL_API_TOKEN"],
    // One airline from the reference list: free, and about nobody.
    request: (env) => ({
      url: "https://api.duffel.com/air/airlines?limit=1",
      headers: {
        authorization: `Bearer ${env.DUFFEL_API_TOKEN ?? ""}`,
        "duffel-version": "v2",
        accept: "application/json",
      },
    }),
  },
  requiredEnv: ["DUFFEL_API_TOKEN"],
  create: createDuffelPort,
  // $0.005 a search past its ratio of searches to bookings. Every search is priced at it, which
  // errs high, as a ledger should (read 2026-11-10).
  pricing: (usage) =>
    usage.calls === undefined ? undefined : usage.calls * 5_000,
  handling: {
    adapterId: "duffel",
    port: "flights",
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
          "Offer requests wait up to supplier_timeout, 2 to 60 seconds, 20 by default, and leave out airlines that did not answer",
        url: "https://duffel.com/docs/api/v2/offer-requests/create-offer-request",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim:
          "Orders take type hold or instant, and an instant order is paid from the account balance",
        url: "https://duffel.com/docs/api/v2/orders/create-order",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim: "Pricing per order and per search above a ratio",
        url: "https://duffel.com/pricing",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
