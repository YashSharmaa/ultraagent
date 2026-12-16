import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandateRail } from "@core/ports/mandate-rails";
import { createAdyenPort } from "./port";
import type { AdyenPort } from "./port";

/**
 * Adyen: cards, Apple Pay and Google Pay saved on Adyen's Hosted Checkout, and Australian PayTo
 * agreements, charged under a mandate. Off until the founders open an Adyen test account and put
 * its API key and merchant account under the names below; live needs Adyen's onboarding (Adyen
 * takes businesses above a volume threshold) and the live switch.
 */
/** Where it serves, which rails, and what the founders do to switch it on, for the matrix and the doctor. */
export const adyenRail: MandateRail = Object.freeze<MandateRail>({
  id: "adyen",
  adapterId: "adyen-mandates",
  countries: ["US", "AU", "CA", "GB", "IE", "NZ", "SG"],
  rails: ["card", "apple_pay", "google_pay", "payto"],
  liveSwitch: "PAY_MANDATES_ADYEN_LIVE",
  liveEnv: ["ADYEN_LIVE_URL_PREFIX"],
  founders:
    "Open an Adyen test account (self-serve), make a Checkout API key with the Checkout webservice role, and put it in ADYEN_API_KEY with the merchant account's name in ADYEN_MERCHANT_ACCOUNT. Turn on Apple Pay, Google Pay and (Australia) PayTo for that account. A standard webhook's HMAC key goes in ADYEN_HMAC_KEY. For live: Adyen's sales onboarding, the live URL prefix, and the live switch.",
});

export const adyenDefinition: AdapterDefinition<"mandate-payments", AdyenPort> =
  defineAdapter<"mandate-payments", AdyenPort>({
    family: "adyen",
    probe: noFreeProbe.unconfirmed,
    requiredEnv: ["ADYEN_API_KEY", "ADYEN_MERCHANT_ACCOUNT"],
    // The live URL prefix too: compose hands an adapter only the names it declares (finding 19).
    optionalEnv: [
      "ADYEN_HMAC_KEY",
      "PAY_MANDATES_ADYEN_LIVE",
      "ADYEN_LIVE_URL_PREFIX",
    ],
    create: createAdyenPort,
    handling: {
      adapterId: "adyen-mandates",
      port: "mandate-payments",
      vendor: {
        kind: "third-party",
        name: "Adyen",
        legalEntity: "Adyen N.V., with local Adyen entities",
        parentJurisdiction: "NL",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Adyen runs regional data centres; which one serves this account is not stated to us yet.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Card data stays in Adyen's PCI DSS Level 1 vault; region is not stated to us yet.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: {
        usesContentByDefault: "unknown",
        disabledBy: "not-applicable",
      },
      retention: {
        defaultContentDays: "no-fixed-limit",
        zdr: { available: false, activeForUs: false, carveOuts: [] },
        metadataDays: "unknown",
      },
      dpa: {
        url: "https://www.adyen.com/legal/data-processing-agreement",
        signed: false,
        transferMechanisms: [],
      },
      subProcessors: {
        listUrl: null,
        noticeDays: null,
        lastReviewed: "2026-11-14",
      },
      namedExceptions: [
        {
          id: "chosen-seller",
          covers: ["processing", "atRest", "metadata", "training"],
          note: "What goes is a shopper reference we made for one setup, the amount and our reference. The card, wallet or bank account is entered on Adyen's own page.",
        },
      ],
      policyGated: {
        allowedCountries: ["US", "AU", "CA", "GB", "IE", "NZ", "SG"],
        source:
          "Where Adyen onboards merchants and this rail is offered, by its own docs",
      },
      features: {},
      evidence: [
        {
          claim:
            "PayTo through the Checkout API: paymentMethod.type payto with mandate fields (endsAt, amount, amountRule); later payments use storedPaymentMethodId",
          url: "https://docs.adyen.com/payment-methods/payto/api-only",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Some Australian banks cap recurring PayTo payments at 1,000 dollars per payment, others allow up to 25,000",
          url: "https://docs.adyen.com/payment-methods/payto",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Hosted Checkout: a /sessions request with mode hosted returns a url to Adyen's own payment page",
          url: "https://docs.adyen.com/online-payments/build-your-integration/sessions-flow",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "API idempotency: the Idempotency-Key header, kept for a minimum of 7 days",
          url: "https://docs.adyen.com/development-resources/api-idempotency",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
