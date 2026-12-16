import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGooglePlacesPort } from "./port";

/**
 * Places API (New). A search carries what someone is looking for and roughly where, and nothing
 * about who they are. A place id may be kept, and nothing else from it is. Attribution goes with
 * every list. Whether queries are used to improve Google's products is not settled in its terms.
 */
export const googlePlacesDefinition: AdapterFor<"places"> = defineAdapter({
  probe: noFreeProbe.metered,
  requiredEnv: ["GOOGLE_PLACES_API_KEY"],
  create: createGooglePlacesPort,
  // Our field mask bills as Text Search Enterprise plus Atmosphere: $40 per 1,000, with 1,000 free
  // a month entered as a credit (read 2026-11-10).
  pricing: (usage) =>
    usage.calls === undefined ? undefined : usage.calls * 40_000,
  handling: {
    adapterId: "google-places",
    port: "places",
    vendor: {
      kind: "third-party",
      name: "Google",
      legalEntity: "Google LLC",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Runs on Google infrastructure. Location is not stated per call.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Runs on Google infrastructure. Location is not stated per call.",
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
      lastReviewed: "2026-11-06",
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
          "Text Search takes a field mask, and bills by the fields asked for",
        url: "https://developers.google.com/maps/documentation/places/web-service/text-search",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim: "Place ids may be stored; attribution must stay visible",
        url: "https://developers.google.com/maps/documentation/places/web-service/policies",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
