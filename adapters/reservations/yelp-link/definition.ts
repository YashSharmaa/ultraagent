import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createYelpLinkPort } from "./port";

/**
 * A Yelp reservation page, opened on the person's phone, for the US places that take bookings through Yelp Guest Manager.
 */
export const yelpLinkDefinition: AdapterFor<"reservations"> = defineAdapter({
  create: createYelpLinkPort,
  handling: {
    adapterId: "yelp-link",
    port: "reservations",
    vendor: {
      kind: "third-party",
      name: "Yelp",
      legalEntity: "Yelp Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing is sent from here. The person's own phone opens the link.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing is sent from here. The person's own phone opens the link.",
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
        note: "Nothing leaves from here. A link carries what it names to the vendor when the person taps it.",
      },
    ],
    policyGated: {
      allowedCountries: ["US"],
      source: "Where Yelp takes table bookings, by its own site or terms",
    },
    features: {},
    evidence: [
      {
        claim:
          "Yelp Reservations, its partner API, is off by default and reserved for Yelp partners",
        url: "https://docs.developer.yelp.com/docs/reservation",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
