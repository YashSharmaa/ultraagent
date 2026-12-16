import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * Stripe's Machine Payments Protocol, for paying an API on a budget. Link can pay it with a shared
 * payment token, and no API we use takes it yet, so it is planned and off.
 */
export const mppDefinition: AdapterFor<"payments"> = plannedAdapter({
  paymentMode: "machine_payment",
  handling: {
    adapterId: "mpp",
    port: "payments",
    vendor: {
      kind: "third-party",
      name: "Stripe",
      legalEntity: "Stripe, Inc.",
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
    policyGated: {
      allowedCountries: ["US", "CA"],
      source: "Where Stripe serves this, by its own terms or site",
    },
    features: {},
    evidence: [
      {
        claim:
          "Link pays machine-payment businesses with a shared payment token",
        url: "https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet/machine-payments.md",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
