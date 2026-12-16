import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGoogleFlightsLinkPort } from "./port";

/**
 * A Google Flights search link. Nothing is sent from here: the person's own phone sends the
 * search when they tap it. The `q` address form is in common use and not documented by Google.
 */
export const googleFlightsLinkDefinition: AdapterFor<"flights"> = defineAdapter(
  {
    create: createGoogleFlightsLinkPort,
    handling: {
      adapterId: "google-flights-link",
      port: "flights",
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
      training: {
        usesContentByDefault: "unknown",
        disabledBy: "not-applicable",
      },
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
            "Google Flights opens a search from a q parameter in its address",
          url: "https://www.google.com/travel/flights",
          sourceType: "W",
          retrieved: "2026-11-06",
        },
      ],
      reviewBy: "2027-02-04",
    },
  }
);
