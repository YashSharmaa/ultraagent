import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDefinition } from "@core/ports/common";
import type { FlightPartnerPort } from "@core/ports/travel-partner";
import { createAmadeusPort } from "./port";

/**
 * Amadeus Self-Service flight APIs (search, price with fare rules, create, read back and delete a
 * flight order), built from their published reference (round 2, BT). Amadeus closed the
 * Self-Service portal and its test environment on 2026-07-17; the Enterprise APIs remain, under a
 * sales contract. So this runs against our fake of the documented wire only, until the founders hold
 * an Amadeus contract whose endpoint is set as `AMADEUS_BASE_URL`. An order is a reservation with no
 * ticket and no payment: ticketing needs a consolidator, so a hold cannot be paid from here.
 */
export const amadeusDefinition: AdapterDefinition<
  "flights",
  FlightPartnerPort
> = defineAdapter({
  probe: noFreeProbe.tokenExchange,
  requiredEnv: ["AMADEUS_CLIENT_ID", "AMADEUS_CLIENT_SECRET"],
  optionalEnv: ["AMADEUS_BASE_URL", "TRAVEL_AMADEUS_LIVE"],
  // Live mode follows the founders' switch in `config/settings.ts` (travel), which the composition
  // root alone hands in as TRAVEL_AMADEUS_LIVE (`compose/travel-switches.ts`; the environment never
  // sets it). The travel desk checks the same switch again (cold audit 91, A2D5).
  create: (deps) =>
    createAmadeusPort(deps, {
      allowLive: deps.env.TRAVEL_AMADEUS_LIVE === "on",
    }),
  handling: {
    adapterId: "amadeus",
    port: "flights",
    vendor: {
      kind: "third-party",
      name: "Amadeus",
      legalEntity: "Amadeus IT Group, S.A.",
      parentJurisdiction: "ES",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated for the API.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated for the API.",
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
          "Amadeus is decommissioning only the self-service section of the Amadeus for Developers portal; the Enterprise Portal and Enterprise APIs remain fully available",
        url: "https://amadeus.com/en/industry-messaging/statement-regarding-amadeus-for-developers-portal",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Self-Service API keys were disabled and the portal closed on 2026-07-17; new registrations were paused from February 2026",
        url: "https://www.phocuswire.com/amadeus-shut-down-self-service-apis-portal-developers",
        sourceType: "P",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
