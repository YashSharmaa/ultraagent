import { plannedAdapter } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { AgentCommerceScheme } from "@core/ports/mandate-payments";

/**
 * UPI Reserve Pay through Razorpay's agentic payments (NPCI): the person blocks an amount for one merchant in their own UPI app, and each debit within it goes without a PIN.
 * Planned: the limits it would carry are worked out in `core/pay-mandates/schemes.ts`, and the call
 * waits on Razorpay's private beta of agentic payments, which needs a partner agreement with Razorpay and NPCI's approval.
 */
export const upiReserveDefinition: AdapterDefinition<
  "mandate-payments",
  AgentCommerceScheme
> = plannedAdapter<"mandate-payments", AgentCommerceScheme>({
  family: "upi-reserve",
  requiredEnv: ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"],
  handling: {
    adapterId: "upi-reserve",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "Razorpay",
      legalEntity: "Razorpay Software Private Limited",
      parentJurisdiction: "IN",
    },
    processing: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "RBI has payment data stored only in India.",
    },
    atRest: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "RBI has payment data stored only in India.",
    },
    metadata: { geo: "country:IN", scope: "country", enforcement: "none" },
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
        covers: ["processing", "atRest", "metadata", "training", "retention"],
        note: "A block the person makes in their own UPI app for one merchant; we send the merchant, the amount and the block's end.",
      },
    ],
    policyGated: { allowedCountries: ["IN"], source: "UPI serves India" },
    features: {},
    evidence: [
      {
        claim:
          "Razorpay, NPCI and OpenAI's agentic payments pilot builds on UPI Reserve Pay and UPI Circle, with instant revocation by the user",
        url: "https://razorpay.com/newsroom/razorpay-npci-and-openai-come-together-to-launch-agentic-payments-ushering-in-ai-driven-commerce-at-national-scale/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
