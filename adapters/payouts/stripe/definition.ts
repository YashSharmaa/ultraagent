import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createStripePayoutsPort } from "./port";

/**
 * A person's own Stripe payouts, read with a restricted key they made in Stripe and typed on our
 * own page (wave 9, 9B; WS-34; decision MO13). What crosses is each payout's id, day, status and
 * figures, worked out from its balance lines; never a customer, a card or a description. Read on
 * demand into a code job's machine or a recipe's run and never kept here. Off unless a market turns
 * on `stripeConnector`.
 */
export const stripePayoutsDefinition: AdapterFor<"payouts"> = defineAdapter({
  requiredEnv: [],
  create: createStripePayoutsPort,
  handling: {
    adapterId: "stripe",
    port: "payouts",
    vendor: {
      kind: "third-party",
      name: "Stripe",
      legalEntity: "Stripe, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The payouts live in the person's own Stripe account. Nothing read is kept here.",
    },
    metadata: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: "until-deleted",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-11",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own Stripe account with their own restricted key, and its data stays where they keep it.",
      },
    ],
    features: { stripeConnector: {} },
    evidence: [
      {
        claim:
          "GET /v1/balance_transactions?payout=po_… lists the balance transactions a payout settled, each with its amount, fee, net, type and reporting_category (charge, refund, dispute)",
        url: "https://docs.stripe.com/api/balance_transactions/list",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
      {
        claim:
          "A payout's arrival_date, amount, currency, status (paid, pending, in_transit, canceled, failed) and failure_code",
        url: "https://docs.stripe.com/api/payouts/object",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
