import { defineAdapter } from "@core/ports/common";
import type {
  AdapterAvailability,
  AdapterDefinition,
  AdapterEnv,
} from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { createStripeMandatePort, stripeKeyUsable } from "./port";

const built = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  // Its own mapper (`port.ts`, `payments.unauthorized`) reads a 401 or 403 as Stripe refusing our key (RAP11).
  forbiddenIsTheKey: true,
  family: "stripe",
  probe: {
    kind: "none",
    why: "A restricted Stripe key may be allowed no read at all, so no read tells a dead key from a narrow one.",
  },
  requiredEnv: ["STRIPE_MANDATE_SECRET_KEY"],
  optionalEnv: ["PAY_MANDATES_STRIPE_LIVE"],
  create: createStripeMandatePort,
  handling: {
    adapterId: "stripe-mandates",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "Stripe",
      legalEntity:
        "Stripe, Inc. (Stripe Payments Australia Pty Ltd, Stripe India Pvt Ltd by region)",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "US",
      scope: "global",
      enforcement: "none",
      note: "Stripe processes in the US and elsewhere; no region can be chosen.",
    },
    atRest: {
      geo: "US",
      scope: "global",
      enforcement: "none",
      note: "Stored in Stripe's US data centres, with copies wherever its sub-processors run.",
    },
    metadata: { geo: "US", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      // Stripe uses payment data across its network for fraud models (Radar). No opt-out for that.
      usesContentByDefault: true,
      disabledBy: "impossible",
    },
    retention: {
      defaultContentDays: "no-fixed-limit",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://stripe.com/legal/dpa",
      signed: false,
      transferMechanisms: ["SCC", "DPF"],
    },
    subProcessors: {
      listUrl: "https://stripe.com/legal/service-providers",
      noticeDays: 30,
      lastReviewed: "2026-11-14",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training", "retention"],
        note: "Only what the person approved goes: a token id, an amount, a one-line purpose and our key. The card was typed on Stripe's own page.",
      },
    ],
    policyGated: {
      allowedCountries: ["US", "AU", "CA", "GB", "NZ", "SG", "IN"],
      source:
        "Where Stripe takes accounts, by its own global availability page",
    },
    features: {},
    evidence: [
      {
        claim:
          "An off-session PaymentIntent with confirm=true charges a saved PaymentMethod, and a decline or authentication_required comes back as a 402 naming the intent",
        url: "https://docs.stripe.com/payments/save-and-reuse",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "The same Idempotency-Key returns the first request's result, including errors, for 24 hours",
        url: "https://docs.stripe.com/api/idempotent_requests",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Checkout in setup mode saves a payment method on Stripe's hosted page",
        url: "https://docs.stripe.com/payments/save-and-reuse?platform=web&ui=stripe-hosted",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Stripe uses data from payments across its network to train fraud models (Radar)",
        url: "https://stripe.com/privacy",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim: "Search results can lag writes by up to a minute",
        url: "https://docs.stripe.com/search",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});

/** Live keys count as missing until the live switch is on, so nothing ever runs on one by accident. */
export const stripeMandatesDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = Object.freeze({
  ...built,
  availability(env: AdapterEnv): AdapterAvailability {
    const first = built.availability(env);
    if (!first.available) return first;
    const live = env.PAY_MANDATES_STRIPE_LIVE === "on";
    return stripeKeyUsable(env.STRIPE_MANDATE_SECRET_KEY?.trim() ?? "", live)
      ? first
      : {
          available: false,
          reason: "missing_env",
          missingEnv: ["STRIPE_MANDATE_SECRET_KEY"],
        };
  },
});
