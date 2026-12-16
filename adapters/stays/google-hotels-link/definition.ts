import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGoogleHotelsLinkPort } from "./port";

/**
 * Hotels near a place on their dates, as Google Hotels' own structured search (decision FS1).
 * Nothing is sent from here: the person's phone, or the browser worker, opens the link.
 */
export const googleHotelsLinkDefinition: AdapterFor<"stays"> = defineAdapter({
  create: createGoogleHotelsLinkPort,
  handling: {
    adapterId: "google-hotels-link",
    port: "stays",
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
      lastReviewed: "2026-11-06",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "Nothing leaves from here. A link carries what it names to the vendor when the person taps it.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Google Hotels opens a search for a place from q, and its dates and guests from ts, the protobuf its own results pages carry",
        url: "https://www.google.com/travel/search",
        sourceType: "W",
        retrieved: "2026-11-10",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
