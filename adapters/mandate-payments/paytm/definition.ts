import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import type { MandateRail } from "@core/ports/mandate-rails";
import { createPaytmPort } from "./port";

/**
 * Paytm Payment Gateway subscriptions (UPI AutoPay), India only. Off until the founders onboard as
 * a Paytm PG merchant with subscriptions enabled, and put the staging MID and merchant key under
 * the names below.
 */
/** Where it serves, which rails, and what the founders do to switch it on, for the matrix and the doctor. */
export const paytmRail: MandateRail = Object.freeze<MandateRail>({
  id: "paytm",
  adapterId: "paytm-mandates",
  countries: ["IN"],
  rails: ["upi_autopay"],
  liveSwitch: "PAY_MANDATES_PAYTM_LIVE",
  liveEnv: [],
  founders:
    "Onboard as a Paytm Payment Gateway merchant (Indian business KYC) with Subscriptions enabled, and put the staging MID in PAYTM_MID and the staging merchant key in PAYTM_MERCHANT_KEY (PAYTM_WEBSITE only if Paytm gives a website name other than WEBSTAGING or DEFAULT). Live needs the production MID and key and the live switch.",
});

export const paytmDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  family: "paytm",
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["PAYTM_MID", "PAYTM_MERCHANT_KEY"],
  optionalEnv: ["PAYTM_WEBSITE", "PAY_MANDATES_PAYTM_LIVE"],
  create: createPaytmPort,
  handling: {
    adapterId: "paytm-mandates",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "Paytm Payment Gateway",
      legalEntity:
        "Paytm Payments Services Limited (One 97 Communications group)",
      parentJurisdiction: "IN",
    },
    processing: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "A payment aggregator in India; RBI's 2018 directive requires payment data to be stored only in India.",
    },
    atRest: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "RBI's storage directive binds the provider; no term of ours with Paytm yet.",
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
        note: "What goes is the mandate's maximum, frequency and end, a pseudonymous customer id, the amount and our reference. Their UPI id is chosen on Paytm's page.",
      },
    ],
    policyGated: {
      allowedCountries: ["IN"],
      source: "Paytm Payment Gateway serves Indian merchants and payers",
    },
    features: {},
    evidence: [
      {
        claim:
          "Initiate Subscription: POST /subscription/create with NATIVE_SUBSCRIPTION, VARIABLE amount type and subscriptionMaxAmount; returns txnToken and subscriptionId",
        url: "https://www.paytmpayments.com/docs/initiate-subscription-api/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Pre-Notify: POST /subscription/preNotify with subsId, txnAmount, txnDate, referenceId; 3006 success, 3049 duplicate reference",
        url: "https://www.paytmpayments.com/docs/api/subscription-pre-notify-api",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Renew Subscription: POST /subscription/renew with subscriptionId, txnAmount, prenotifyReferenceId and debitDate; 900 means accepted, not debited",
        url: "https://paytmpayments.com/docs/api/renew-subscription-api",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Fetch Subscription Status: POST /subscription/checkStatus; status INIT, ACTIVE, REJECT, AUTHORIZED, EXPIRED and others; the answer also carries masked VPA, email and phone",
        url: "https://www.paytmpayments.com/docs/fetch-subscription-status-api/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
