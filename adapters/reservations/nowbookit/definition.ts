import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createNowbookitPort } from "./port";

/**
 * NowBookIt's Platform reservation API, Australia's and New Zealand's venue booking system (decision RSV3). Off until the founders join its integration programme and add NOWBOOKIT_API_KEY; NOWBOOKIT_UAT set to 1 points it at NowBookIt's own test environment. A search carries a venue id, a day and a party; a booking, after the person's yes, also their name and one of email or mobile, which the venue needs.
 */
export const nowbookitDefinition: AdapterFor<"reservations"> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["NOWBOOKIT_API_KEY"],
  optionalEnv: ["NOWBOOKIT_UAT"],
  create: createNowbookitPort,
  handling: {
    adapterId: "nowbookit",
    port: "reservations",
    vendor: {
      kind: "third-party",
      name: "NowBookIt",
      legalEntity: "Now Book It Pty Ltd",
      parentJurisdiction: "AU",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated by NowBookIt for this API.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated by NowBookIt for this API.",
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
        note: "The person chose this place and this booking service; what a booking needs goes to it only after their yes.",
      },
    ],
    policyGated: {
      allowedCountries: ["AU", "NZ"],
      source: "Where NowBookIt takes table bookings, by its own site or terms",
    },
    features: {},
    evidence: [
      {
        claim:
          "Reservation API: availability, create, get, update and cancel, with a UAT host and bearer API keys",
        url: "https://api-docs.nowbookit.com/platform/reservation/openapi.json",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Integration questions go to platform.integrations@nowbookit.com; grants vary by integration",
        url: "https://api-docs.nowbookit.com/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
