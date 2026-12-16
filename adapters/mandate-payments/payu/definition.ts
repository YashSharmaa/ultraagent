import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { createPayuMandatePort } from "./port";

/** PayU's test host until the live switch is on. */
export const payuMandatesDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  family: "payu",
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["PAYU_MERCHANT_KEY", "PAYU_MERCHANT_SALT"],
  optionalEnv: ["PAY_MANDATES_PAYU_LIVE"],
  create: createPayuMandatePort,
  handling: {
    adapterId: "payu-mandates",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "PayU",
      legalEntity: "PayU Payments Private Limited",
      parentJurisdiction: "IN",
    },
    processing: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "RBI has payment data stored only in India; PayU's page states no region of its own.",
    },
    atRest: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "A regulatory duty on PayU (RBI, 2018), not a term we hold.",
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
        note: "An authpayuid, an amount and a transaction id from our key; the payer's name, email and phone once, posted from their own browser to register the instruction.",
      },
    ],
    policyGated: {
      allowedCountries: ["IN"],
      source: "PayU India serves Indian businesses and payers",
    },
    features: {},
    evidence: [
      {
        claim:
          "si_transaction posts key, command, var1 (authpayuid, amount, txnid and payer fields) and hash = SHA-512 of key|command|var1|salt to /merchant/postservice?form=2; details carry captured, pending, failed or in-progress",
        url: "https://docs.payu.in/reference/recurring-payment-transaction-api-pacb",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "A pre-debit notification goes before each recurring debit, at least 48 hours ahead for UPI",
        url: "https://docs.payu.in/docs/post-a-upi-recurring-transaction-cb",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "PayU's privacy statement is a PDF its page links to; the page states no region, retention or training",
        url: "https://payu.in/privacy-policy/",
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
