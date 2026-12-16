import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGoogleMapsLinkPort } from "./port";

/**
 * The restaurant's Google Maps page, where a booking button shows if it takes bookings there.
 * Nothing is sent from here.
 */
export const googleMapsLinkDefinition: AdapterFor<"reservations"> =
  defineAdapter({
    create: createGoogleMapsLinkPort,
    handling: {
      adapterId: "google-maps-link",
      port: "reservations",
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
            "Maps URLs open a place with query and query_place_id, with no key",
          url: "https://developers.google.com/maps/documentation/urls/get-started",
          sourceType: "FP",
          retrieved: "2026-11-06",
        },
      ],
      reviewBy: "2027-02-04",
    },
  });
