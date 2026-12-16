import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import type { MandateRail } from "@core/ports/mandate-rails";
import { createCashfreeReservePayPort } from "./port";

/**
 * UPI Reserve Pay (NPCI's single block, multiple debits) through Cashfree, India only. Off until
 * the founders' Cashfree account has Reserve Pay switched on by Cashfree (through the account
 * manager or support form, for an eligible business category), with its sandbox keys under the
 * names below. These are the same names PY's Cashfree adapter uses: one Cashfree account serves
 * both.
 */
/** Where it serves, which rails, and what the founders do to switch it on, for the matrix and the doctor. */
export const cashfreeReservePayRail: MandateRail = Object.freeze<MandateRail>({
  id: "cashfree-reserve-pay",
  adapterId: "cashfree-reserve-pay",
  countries: ["IN"],
  rails: ["upi_reserve_pay"],
  liveSwitch: "PAY_MANDATES_CASHFREE_RESERVE_LIVE",
  liveEnv: [],
  founders:
    "On the Cashfree account (Indian business KYC), ask Cashfree to enable UPI Reserve Pay (SBMD) for our business category, and put the sandbox client id and secret in CASHFREE_CLIENT_ID and CASHFREE_CLIENT_SECRET. Live needs the production keys, Cashfree's go-ahead on the category, and the live switch.",
});

export const cashfreeReservePayDefinition: AdapterDefinition<
  "mandate-payments",
  MandatePaymentsPort
> = defineAdapter<"mandate-payments", MandatePaymentsPort>({
  family: "cashfree-reserve-pay",
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["CASHFREE_CLIENT_ID", "CASHFREE_CLIENT_SECRET"],
  optionalEnv: ["PAY_MANDATES_CASHFREE_RESERVE_LIVE"],
  create: createCashfreeReservePayPort,
  handling: {
    adapterId: "cashfree-reserve-pay",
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
      note: "An RBI-authorised payment aggregator; RBI's 2018 directive requires payment data to be stored only in India.",
    },
    atRest: {
      geo: "country:IN",
      scope: "country",
      enforcement: "none",
      note: "RBI's storage directive binds the provider; no term of ours with Cashfree yet.",
    },
    metadata: { geo: "country:IN", scope: "country", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "country", enforcement: "none" },
    training: {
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
        covers: ["processing", "atRest", "metadata", "training"],
        note: "What goes is the block's amount and end, the phone the person gave for Cashfree's mandate form, the amount and our reference.",
      },
    ],
    policyGated: {
      allowedCountries: ["IN"],
      source: "UPI Reserve Pay is an NPCI rail, for Indian payers",
    },
    features: {},
    evidence: [
      {
        claim:
          "UPI Reserve Pay: a subscription with subscription_meta.category SBMD; payment_type AUTH blocks, CHARGE debits against the block; only CANCEL is supported to manage it",
        url: "https://www.cashfree.com/docs/payments/upi-reserve-pay/upi-reserve-pay",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Razorpay, PayU, Pine Labs and Setu also document Reserve Pay (SBMD); Pine Labs states NPCI's maximum block of 10,000 rupees",
        url: "https://www.pinelabs.com/docs/online-payments/upi-reserve-pay",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
