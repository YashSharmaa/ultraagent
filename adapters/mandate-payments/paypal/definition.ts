import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { createPaypalMandatePort } from "./port";

/** PayPal's sandbox until the live switch is on. */
export const paypalMandatesDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  // Its own mapper (`port.ts`, `payments.unauthorized`) reads a 401 or 403 as PayPal refusing our key (RAP11).
  forbiddenIsTheKey: true,
  family: "paypal",
  probe: noFreeProbe.tokenExchange,
  requiredEnv: ["PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET"],
  optionalEnv: ["PAY_MANDATES_PAYPAL_LIVE"],
  create: createPaypalMandatePort,
  handling: {
    adapterId: "paypal-mandates",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "PayPal",
      legalEntity:
        "PayPal, Inc. (PayPal Australia Pty Ltd, PayPal Pte. Ltd. by region)",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "No region can be chosen.",
    },
    atRest: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      // Its privacy statement says personal information may train the AI models behind its services.
      usesContentByDefault: true,
      disabledBy: "impossible",
    },
    retention: {
      // Ten years after the relationship ends, by its statement as summarised; unverified at source.
      defaultContentDays: 3650,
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
        note: "A vault id, an amount, a one-line purpose and our key. The wallet is approved on PayPal's own page.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "PayPal-Request-Id makes a POST idempotent, and Orders v2 keeps it for 6 hours",
        url: "https://developer.paypal.com/api/rest/reference/idempotency/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "A vaulted payment method is charged by creating an order with its vault_id as the payment source",
        url: "https://developer.paypal.com/api/rest/integration/orders-api/api-use-cases/save-payment-methods/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "PayPal's privacy statement allows personal information to train AI models, and keeps data ten years after the relationship ends (as summarised by a third party; PayPal's page refused our reader)",
        url: "https://conductatlas.com/platform/paypal/paypal-privacy-statement/ai-model-training-using-personal-data/",
        sourceType: "U",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
