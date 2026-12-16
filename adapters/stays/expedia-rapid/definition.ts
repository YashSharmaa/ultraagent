import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { StayPartnerPort } from "@core/ports/travel-partner";
import { createExpediaRapidPort } from "./port";

/**
 * Expedia Group's Rapid API for stays: availability, price check, book or hold, resume a hold,
 * read back, change dates (a hard change) and cancel (round 2, BT). Rapid needs an Expedia partner
 * account and a site review before a key leaves restricted development mode; until then every call
 * goes to `test.ean.com` with Rapid's `test` header, where nothing is booked. A search carries a
 * place, dates and how many stay; a booking the guest the person approved, under the chosen-seller
 * exception. Region, retention and training are not stated in the Rapid documentation read.
 */
export const expediaRapidDefinition: AdapterDefinition<
  "stays",
  StayPartnerPort
> = defineAdapter({
  probe: noFreeProbe.signed,
  requiredEnv: ["EXPEDIA_RAPID_API_KEY", "EXPEDIA_RAPID_SHARED_SECRET"],
  optionalEnv: ["EXPEDIA_RAPID_ENV", "TRAVEL_EXPEDIA_RAPID_LIVE"],
  // Live mode follows the founders' switch in `config/settings.ts` (travel), which the composition
  // root alone hands in as TRAVEL_EXPEDIA_RAPID_LIVE (`compose/travel-switches.ts`; the environment never
  // sets it). The travel desk checks the same switch again (cold audit 91, A2D5).
  create: (deps) =>
    createExpediaRapidPort(deps, {
      allowLive: deps.env.TRAVEL_EXPEDIA_RAPID_LIVE === "on",
    }),
  handling: {
    adapterId: "expedia-rapid",
    port: "stays",
    vendor: {
      kind: "third-party",
      name: "Expedia Group",
      legalEntity: "Expedia, Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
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
          "To integrate with Rapid you need to be an Expedia partner; test.ean.com is for validation testing and api.ean.com is production after site review",
        url: "https://developers.expediagroup.com/rapid/setup",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Authorization is EAN APIKey, Signature (SHA-512 of key, shared secret and UNIX timestamp) and timestamp, within five minutes",
        url: "https://developers.expediagroup.com/rapid/lodging/reference/signature-authentication",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Booking test requests carry a test header (standard, price_mismatch, rooms_unavailable, cc_declined and others), and test.ean.com never makes a live booking",
        url: "https://developers.expediagroup.com/rapid/lodging/booking/rapid-booking-test-request",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "A held booking is resumed with PUT on its resume link and cancelled with DELETE on its cancel link",
        url: "https://developers.expediagroup.com/rapid/lodging/booking/hold-resume",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "A date change is priced on the room's pricing link (amount_owed, refund, penalty) and committed with PUT on its commit link",
        url: "https://developers.expediagroup.com/rapid/lodging/manage-booking/hard-change",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
