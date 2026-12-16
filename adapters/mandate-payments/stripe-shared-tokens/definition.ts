import { defineAdapter } from "@core/ports/common";
import type {
  AdapterAvailability,
  AdapterDefinition,
  AdapterEnv,
} from "@core/ports/common";
import type { AgentCommerceScheme } from "@core/ports/mandate-payments";
import { createStripeSharedTokens, sharedTokensKeyUsable } from "./port";

/**
 * Stripe's shared payment tokens (Agentic Commerce Protocol), issued from a saved card to one seller
 * with the mandate's limits: currency, a maximum amount, an expiry (P6; AGB-p6-p7-4). Built and in
 * test mode: the limits come from `core/pay-mandates/schemes.ts`, and every live call waits on
 * Stripe's preview terms, the operator's account and its live switch (AGP10, BK13).
 */
const built = defineAdapter<"mandate-payments", AgentCommerceScheme>({
  family: "stripe-shared-tokens",
  probe: {
    kind: "none",
    why: "A restricted Stripe key may be allowed no read at all, so no read tells a dead key from a narrow one.",
  },
  requiredEnv: ["STRIPE_MANDATE_SECRET_KEY"],
  optionalEnv: ["PAY_MANDATES_STRIPE_SHARED_TOKENS_LIVE"],
  create: createStripeSharedTokens,
  handling: {
    adapterId: "stripe-shared-tokens",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "Stripe",
      legalEntity: "Stripe, Inc.",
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
      note: "Stripe processes in the US and elsewhere; no region can be chosen.",
    },
    metadata: { geo: "US", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: true, disabledBy: "impossible" },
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
        note: "A token scoped to one seller and one amount, with nothing of the person beyond what that seller needs to fulfil the order.",
      },
    ],
    policyGated: {
      allowedCountries: [
        "US",
        "CA",
        "GB",
        "AT",
        "BE",
        "BG",
        "CH",
        "CY",
        "CZ",
        "DE",
        "DK",
        "EE",
        "ES",
        "FI",
        "FR",
        "GI",
        "GR",
        "HR",
        "HU",
        "IE",
        "IT",
        "LI",
        "LT",
        "LU",
        "LV",
        "MT",
        "NL",
        "NO",
        "PL",
        "PT",
        "RO",
        "SE",
        "SI",
        "SK",
      ],
      source:
        "Where shared payment tokens are offered to agents, customers and sellers, by Stripe's own page (read 2026-11-25)",
    },
    features: {},
    evidence: [
      {
        claim:
          "A shared payment token is scoped to a seller with usage limits (currency, maximum amount, expiry)",
        url: "https://docs.stripe.com/agentic-commerce",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "An agent issues a token with POST /v1/shared_payment/issued_tokens (payment_method, seller_details[network_business_profile], usage_limits currency, max_amount and expires_at), reads it back, revokes it with POST .../revoke, and its status is active, requires_action or deactivated",
        url: "https://docs.stripe.com/agentic-commerce/concepts/shared-payment-tokens.md?agent-seller=agent",
        sourceType: "FP",
        retrieved: "2026-11-25",
      },
    ],
    reviewBy: "2027-02-12",
  },
});

/** Live keys count as missing until its live switch is on, as the mandate adapter's do. */
export const stripeSharedTokensDefinition: AdapterDefinition<
  "mandate-payments",
  AgentCommerceScheme
> = Object.freeze({
  ...built,
  availability(env: AdapterEnv): AdapterAvailability {
    const first = built.availability(env);
    if (!first.available) return first;
    const live = env.PAY_MANDATES_STRIPE_SHARED_TOKENS_LIVE === "on";
    return sharedTokensKeyUsable(
      env.STRIPE_MANDATE_SECRET_KEY?.trim() ?? "",
      live
    )
      ? first
      : {
          available: false,
          reason: "missing_env",
          missingEnv: ["STRIPE_MANDATE_SECRET_KEY"],
        };
  },
});
