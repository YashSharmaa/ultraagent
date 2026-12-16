import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { createCashfreeMandatePort } from "./port";

/** The sandbox host until the live switch is on, so a production key there simply fails to sign in. */
export const cashfreeMandatesDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  // Its own mapper (`port.ts`, `payments.unauthorized`) reads a 401 or 403 as Cashfree refusing our key (RAP11).
  forbiddenIsTheKey: true,
  family: "cashfree",
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["CASHFREE_CLIENT_ID", "CASHFREE_CLIENT_SECRET"],
  optionalEnv: ["PAY_MANDATES_CASHFREE_LIVE"],
  create: createCashfreeMandatePort,
  handling: {
    adapterId: "cashfree-mandates",
    port: "mandate-payments",
    vendor: {
      kind: "third-party",
      name: "Cashfree Payments",
      legalEntity: "Cashfree Payments India Private Limited",
      parentJurisdiction: "IN",
    },
    processing: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "Its policy says data from outside India is transferred to India and processed there; RBI has payment data stored only in India.",
    },
    atRest: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "A regulatory duty on Cashfree (RBI, 2018), not a term we hold.",
    },
    metadata: { geo: "country:IN", scope: "country", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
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
        covers: ["processing", "atRest", "metadata", "training", "retention"],
        note: "A subscription id, an amount, a one-line purpose and our key; the payer's name, email and phone once, to register the mandate. Approval happens in the payer's own UPI app.",
      },
    ],
    policyGated: {
      allowedCountries: ["IN"],
      source: "Cashfree serves Indian businesses and payers",
    },
    features: {},
    evidence: [
      {
        claim:
          "POST /subscriptions/pay raises a CHARGE on a subscription (payment_id is the merchant's own, payment_schedule_date the debit day) and accepts x-idempotency-key in UUID form; 422 is an idempotency conflict",
        url: "https://www.cashfree.com/docs/api-reference/payments/latest/subscription/payment/raise",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Card authorisation through this API puts a card number in the request body, so only UPI is offered",
        url: "https://www.cashfree.com/docs/api-reference/payments/latest/subscription/payment/raise",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Cashfree's privacy policy keeps data no longer than required and names no model training or sub-processor list",
        url: "https://www.cashfree.com/privacypolicy/",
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
