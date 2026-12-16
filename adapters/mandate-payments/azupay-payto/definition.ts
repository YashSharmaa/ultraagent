import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import type { MandateRail } from "@core/ports/mandate-rails";
import { createAzupayPaytoPort } from "./port";

/**
 * PayTo agreements through Azupay, Australia only. Off until the founders sign Azupay's merchant
 * agreement (Azupay onboards businesses directly; UAT credentials come with it) and put the UAT
 * client id and key under the names below.
 */
/** Where it serves, which rails, and what the founders do to switch it on, for the matrix and the doctor. */
export const azupayPaytoRail: MandateRail = Object.freeze<MandateRail>({
  id: "azupay-payto",
  adapterId: "azupay-payto",
  countries: ["AU"],
  rails: ["payto"],
  liveSwitch: "PAY_MANDATES_AZUPAY_LIVE",
  liveEnv: [],
  founders:
    "Sign up with Azupay (an Australian business account and its merchant agreement), ask for UAT access with PayTo and the PaymentAgreementRequest hosted page, and put the UAT client id in AZUPAY_CLIENT_ID and the secret key in AZUPAY_API_KEY. Live needs Azupay's production keys and the live switch.",
});

export const azupayPaytoDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  family: "azupay-payto",
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["AZUPAY_CLIENT_ID", "AZUPAY_API_KEY"],
  optionalEnv: ["PAY_MANDATES_AZUPAY_LIVE"],
  create: createAzupayPaytoPort,
  handling: {
    adapterId: "azupay-payto",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "Azupay",
      legalEntity: "Azupay Pty Ltd",
      parentJurisdiction: "AU",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "An Australian NPP overlay; its hosting region is not stated in its public docs.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "Not stated in its public docs; to ask Azupay before live.",
    },
    metadata: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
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
        covers: ["processing", "atRest", "metadata", "training"],
        note: "What goes is the agreement's maximum, the amount, our reference and a line of purpose. Their PayID or account is typed on Azupay's page.",
      },
    ],
    policyGated: {
      allowedCountries: ["AU"],
      source: "PayTo runs on Australia's New Payments Platform only",
    },
    features: {},
    evidence: [
      {
        claim:
          "POST /v1/paymentAgreementRequest returns a paymentAgreementId and a one-time sessionUrl where the payer approves the agreement",
        url: "https://developer.azupay.com.au/docs/paymentagreementrequest-api",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "A Payment Initiation collects under an ACTIVE agreement; clientId plus clientTransactionId is the idempotency key; statuses CREATED, PENDING, SETTLED, FAILED and RETURN_*; refunds by POST paymentInitiation/refund",
        url: "https://developer.azupay.com.au/docs/guide-to-the-paymentinitiation-api",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Agreement statuses CREATED, ACTIVE, SUSPENDED, CANCELLED and FAILED; retrieval by POST paymentAgreement/search",
        url: "https://developer.azupay.com.au/docs/guide-to-the-createagreement-api",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
