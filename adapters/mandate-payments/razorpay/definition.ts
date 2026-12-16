import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type {
  AdapterAvailability,
  AdapterDefinition,
  AdapterEnv,
} from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { createRazorpayMandatePort, razorpayKeyUsable } from "./port";

const built = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  family: "razorpay",
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"],
  optionalEnv: ["PAY_MANDATES_RAZORPAY_LIVE"],
  create: createRazorpayMandatePort,
  handling: {
    adapterId: "razorpay-mandates",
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
      note: "RBI's directive on storage of payment system data (2018) has payment data stored only in India; Razorpay's own policy states no region.",
    },
    atRest: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "As above: a regulatory duty on Razorpay, not a term we hold.",
    },
    metadata: { geo: "country:IN", scope: "country", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      // Its policy names fraud prevention and aggregate analysis, and no model training.
      usesContentByDefault: "unknown",
      disabledBy: "not-applicable",
    },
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
        covers: ["processing", "atRest", "metadata", "training", "retention"],
        note: "A token id, an amount, a one-line purpose and our key, with the payer's email and phone that Razorpay's recurring payment requires. The card or UPI approval happens on Razorpay's own page and the payer's own app.",
      },
    ],
    policyGated: {
      allowedCountries: ["IN"],
      source: "Razorpay serves Indian businesses and payers",
    },
    features: {},
    evidence: [
      {
        claim:
          "A subsequent recurring payment is an order (POST /v1/orders, receipt is the merchant's own id) then POST /v1/payments/create/recurring with the token, customer, email and contact; no idempotency header is documented",
        url: "https://razorpay.com/docs/api/payments/recurring-payments/upi/create-subsequent-payments/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "NPCI permits one successful debit per token per billing cycle, after a pre-debit notification",
        url: "https://razorpay.com/docs/api/payments/recurring-payments/upi/create-subsequent-payments/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Razorpay's privacy policy names no storage region, no model training, and no sub-processor list",
        url: "https://razorpay.com/privacy/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim: "Payment system data is to be stored only in India",
        url: "https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=11244",
        sourceType: "P",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});

export const razorpayMandatesDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = Object.freeze({
  ...built,
  availability(env: AdapterEnv): AdapterAvailability {
    const first = built.availability(env);
    if (!first.available) return first;
    return razorpayKeyUsable(
      env.RAZORPAY_KEY_ID?.trim() ?? "",
      env.PAY_MANDATES_RAZORPAY_LIVE === "on"
    )
      ? first
      : {
          available: false,
          reason: "missing_env",
          missingEnv: ["RAZORPAY_KEY_ID"],
        };
  },
});
