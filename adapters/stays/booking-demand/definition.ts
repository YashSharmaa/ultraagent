import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { StayPartnerPort } from "@core/ports/travel-partner";
import { createBookingDemandPort } from "./port";

/**
 * Booking.com's Demand API 3.2 for stays: search, preview an order with its cancellation schedule,
 * create it to be paid at the property, read it back, change its dates and cancel it (round 2, BT).
 * It needs a Managed Affiliate Partner account; until the founders have one, every call goes to the
 * sandbox, which makes no real orders, bookings or charges. A booking sends the booker the person
 * approved, under the chosen-seller exception. Booking.com's privacy statement says it may use
 * personal data to develop its machine learning models and AI systems, so only what they approved
 * for this seller goes (decision TV2-9).
 */
export const bookingDemandDefinition: AdapterDefinition<
  "stays",
  StayPartnerPort
> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["BOOKING_DEMAND_API_KEY", "BOOKING_DEMAND_AFFILIATE_ID"],
  optionalEnv: ["BOOKING_DEMAND_ENV", "TRAVEL_BOOKING_DEMAND_LIVE"],
  // Live mode follows the founders' switch in `config/settings.ts` (travel), which the composition
  // root alone hands in as TRAVEL_BOOKING_DEMAND_LIVE (`compose/travel-switches.ts`; the environment never
  // sets it). The travel desk checks the same switch again (cold audit 91, A2D5).
  create: (deps) =>
    createBookingDemandPort(deps, {
      allowLive: deps.env.TRAVEL_BOOKING_DEMAND_LIVE === "on",
    }),
  handling: {
    adapterId: "booking-demand",
    port: "stays",
    vendor: {
      kind: "third-party",
      name: "Booking.com",
      legalEntity: "Booking.com B.V.",
      parentJurisdiction: "NL",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated; the privacy statement says data may be transferred to other countries.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated; the privacy statement says data may be transferred to other countries.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: true, disabledBy: "impossible" },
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
        note: "What goes is a query with nothing of the person in it, or what they approved for this seller.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Production is demandapi.booking.com/3.2 and the sandbox demandapi-sandbox.booking.com/3.2; orders/preview, create, details, modify and cancel are POST endpoints",
        url: "https://developers.booking.com/_bundle/demand/docs/open-api/3.2/demand-api.json",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Requests carry Authorization Bearer with the API key and X-Affiliate-Id",
        url: "https://developers.booking.com/demand/docs/development-guide/authentication",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "The sandbox tests without creating real orders, bookings or charges, and needs a Managed Affiliate Partner account",
        url: "https://developers.booking.com/demand/docs/getting-started/try-out-the-api",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "An accommodation cancellation is synchronous and returns status successful",
        url: "https://developers.booking.com/demand/docs/orders-api/cancel-order",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Booking.com may use personal data to develop and enhance its machine learning models and AI systems",
        url: "https://www.booking.com/content/privacy.html",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
