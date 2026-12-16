import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createStripeKeyPort } from "./port";

/**
 * Connecting a person's own Stripe with a restricted key they made there and typed on our own
 * page (P4's `key` kind; wave 9, 9B; decision MO13). What crosses here is the key and one page of
 * one payout, never a customer. The key is sealed under that person's own key in our database, in
 * the cell's region, and leaves it only to go back to Stripe. Off unless a market turns on
 * `stripeConnector`. There is no client of ours, so nothing is required of the environment.
 */
export const stripeKeyDefinition: AdapterFor<"connector"> = defineAdapter({
  requiredEnv: [],
  create: createStripeKeyPort,
  handling: {
    adapterId: "stripe-key",
    port: "connector",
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
      note: "The key is Stripe's to issue and its owner's to roll or delete. Our copy is sealed in our database.",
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
          "A restricted API key (rk_) carries only the permissions its owner gave it per resource, such as Read on Payouts and Balance; secret keys (sk_) carry all of them",
        url: "https://docs.stripe.com/keys#limit-access",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
      {
        claim:
          "GET /v1/payouts lists payouts, newest first, filtered by arrival_date and paged with limit and starting_after; a key without the permission is refused",
        url: "https://docs.stripe.com/api/payouts/list",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
