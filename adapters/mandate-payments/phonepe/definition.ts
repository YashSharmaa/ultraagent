import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import type { MandateRail } from "@core/ports/mandate-rails";
import { createPhonepePort } from "./port";

/**
 * PhonePe Payment Gateway's UPI AutoPay, India only. Off until the founders onboard as a PhonePe PG
 * merchant (a registered Indian business), are enabled for AutoPay, and put the UAT client id,
 * secret and version under the names below.
 */
/** Where it serves, which rails, and what the founders do to switch it on, for the matrix and the doctor. */
export const phonepeRail: MandateRail = Object.freeze<MandateRail>({
  id: "phonepe",
  adapterId: "phonepe-mandates",
  countries: ["IN"],
  rails: ["upi_autopay"],
  liveSwitch: "PAY_MANDATES_PHONEPE_LIVE",
  liveEnv: [],
  founders:
    "Onboard as a PhonePe Payment Gateway merchant (Indian business KYC), ask for AutoPay (subscriptions) on the account, and put the UAT client id, client secret and client version from the dashboard's Developer Settings in PHONEPE_CLIENT_ID, PHONEPE_CLIENT_SECRET and PHONEPE_CLIENT_VERSION. Live needs PhonePe's production credentials and the live switch.",
});

export const phonepeDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  family: "phonepe",
  probe: noFreeProbe.tokenExchange,
  requiredEnv: [
    "PHONEPE_CLIENT_ID",
    "PHONEPE_CLIENT_SECRET",
    "PHONEPE_CLIENT_VERSION",
  ],
  optionalEnv: ["PAY_MANDATES_PHONEPE_LIVE"],
  create: createPhonepePort,
  handling: {
    adapterId: "phonepe-mandates",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "PhonePe",
      legalEntity: "PhonePe Private Limited",
      parentJurisdiction: "IN",
    },
    processing: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "An RBI-authorised payment aggregator; RBI's 2018 directive on storage of payment system data requires payment data to be stored only in India.",
    },
    atRest: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "RBI's storage directive binds the provider; no term of ours with PhonePe yet.",
    },
    metadata: { geo: "country:IN", scope: "country", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
    training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: "no-fixed-limit",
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
        covers: ["processing", "atRest", "metadata", "training"],
        note: "What goes is the mandate's maximum, frequency and end, the amount and our reference. Their UPI id is chosen in their UPI app.",
      },
    ],
    policyGated: {
      allowedCountries: ["IN"],
      source: "PhonePe Payment Gateway serves Indian merchants and payers",
    },
    features: {},
    evidence: [
      {
        claim:
          "AutoPay setup through Standard Checkout: POST /checkout/v2/pay with paymentFlow SUBSCRIPTION_CHECKOUT_SETUP, maxAmount up to 1500000 paise, PENNY_DROP or TRANSACTION",
        url: "https://developer.phonepe.com/payment-gateway/autopay/standard-checkout/setup-subscription/api-integration",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Redemption: POST /subscriptions/v2/notify sends the pre-debit notice; with autoDebit true PhonePe debits after 24 hours",
        url: "https://developer.phonepe.com/payment-gateway/autopay/api-integration/api-reference/redemption-notify",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Order status: GET /subscriptions/v2/order/{merchantOrderId}/status, states COMPLETED, FAILED, PENDING",
        url: "https://developer.phonepe.com/payment-gateway/autopay/api-integration/api-reference/redemption-order-status",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Refund: POST /payments/v2/refund with merchantRefundId; status at GET /payments/v2/refund/{merchantRefundId}/status",
        url: "https://developer.phonepe.com/payment-gateway/autopay/api-integration/api-reference/refund",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "OAuth token: client_id, client_version, client_secret, grant_type client_credentials; UAT pg-sandbox/v1/oauth/token, production identity-manager/v1/oauth/token",
        url: "https://developer.phonepe.com/payment-gateway/autopay/standard-checkout/authorization",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
