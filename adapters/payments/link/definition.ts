import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLinkPort } from "./port";

/**
 * Stripe's Link agent wallet, with shared payment tokens at stores that take them through the
 * Agentic Commerce Protocol. The wallet connection is the person's own, made through OAuth with
 * the `payment_methods.agentic` scope. A store is reachable once it has issued us a key, listed in
 * `ACP_MERCHANTS`. US and Canadian customers only, by Stripe's own terms.
 */
export const linkDefinition: AdapterFor<"payments"> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["LINK_CLIENT_ID", "ACP_MERCHANTS"],
  create: createLinkPort,
  paymentMode: "link_token",
  handling: {
    adapterId: "link",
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
          "Link's Agent payments are available to US and Canadian customers; sellers can be elsewhere",
        url: "https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet/use-link-wallet-pay-online.md",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim:
          "A spend request takes an amount and a context of at least 100 characters, and the customer approves at approval_url within 30 minutes",
        url: "https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet/use-link-wallet-pay-online.md",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim: "An API accepting shared payment tokens takes one directly",
        url: "https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet/use-link-wallet-pay-online.md",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim:
          "The Agentic Commerce Protocol checkout, latest stable 2026-04-17",
        url: "https://github.com/agentic-commerce-protocol/agentic-commerce-protocol",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
