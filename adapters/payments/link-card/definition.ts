import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * Link's one-time virtual card. It puts a full card number in our runtime, so it stays
 * off until a QSA has given a written view, and the doctor fails a market that lists it before then.
 */
export const linkCardDefinition: AdapterFor<"payments"> = plannedAdapter({
  paymentMode: "link_card",
  handling: {
    adapterId: "link-card",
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
          "Retrieving a card returns its full details, and Stripe warns stdout can be captured in model context",
        url: "https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet/use-link-wallet-pay-online.md",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
