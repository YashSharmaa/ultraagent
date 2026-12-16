import { defineAdapter } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { FlightPartnerPort } from "@core/ports/travel-partner";
import { createDuffelOrdersPort } from "./port";

/**
 * Duffel's flights API for a booking's whole life: search, hold or book, pay a hold, change and
 * cancel (round 2, BT; decisions TV2-1 to TV2-10). Only a test token (`duffel_test_`) is served from
 * here, in Duffel's test mode. A search carries airports, dates and how many travel; a booking the
 * travellers the person approved, under the chosen-seller exception. Region, retention and training
 * are not stated in Duffel's privacy policy, which names a Data Processing Addendum.
 */
export const duffelOrdersDefinition: AdapterDefinition<
  "flights",
  FlightPartnerPort
> = defineAdapter({
  probe: { kind: "same-as", adapter: "duffel" },
  requiredEnv: ["DUFFEL_API_TOKEN"],
  optionalEnv: ["TRAVEL_DUFFEL_ORDERS_LIVE"],
  // Live mode follows the founders' switch in `config/settings.ts` (travel), which the composition
  // root alone hands in as TRAVEL_DUFFEL_ORDERS_LIVE (`compose/travel-switches.ts`; the environment never
  // sets it). The travel desk checks the same switch again (cold audit 91, A2D5).
  create: (deps) =>
    createDuffelOrdersPort(deps, {
      allowLive: deps.env.TRAVEL_DUFFEL_ORDERS_LIVE === "on",
    }),
  // $0.005 a search past its ratio of searches to bookings, priced on every search (as `duffel`).
  pricing: (usage) =>
    usage.calls === undefined ? undefined : usage.calls * 5_000,
  handling: {
    adapterId: "duffel-orders",
    port: "flights",
    vendor: {
      kind: "third-party",
      name: "Duffel",
      legalEntity: "Duffel Technology Limited",
      parentJurisdiction: "GB",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated; the privacy policy says data may leave the UK.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated; the privacy policy says data may leave the UK.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: "unknown",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://duffel.com/services-agreement#data-processing-addendum",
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
        note: "What goes is a query with nothing of the person in it, or what they approved for this seller.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Order cancellations are created, then confirmed, and quote refund_amount, refund_to and expires_at; live_mode is false in test mode",
        url: "https://duffel.com/docs/api/v2/order-cancellations",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Order changes are created from an order change offer and confirmed with a payment when change_total_amount is positive; penalty_total_amount and new_total_amount are stated",
        url: "https://duffel.com/docs/api/v2/order-changes",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "A hold order is paid through POST /air/payments up to payment_required_by, after which Duffel refuses with past_payment_required_by_date",
        url: "https://duffel.com/docs/api/v2/payments",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Data may be transferred outside the UK; retention is as long as reasonably necessary; a Data Processing Addendum exists; no statement on model training",
        url: "https://duffel.com/privacy-policy",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
