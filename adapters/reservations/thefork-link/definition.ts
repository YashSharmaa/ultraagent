import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createTheForkLinkPort } from "./port";

/**
 * A TheFork search link, for the European markets where it is the usual way to book. Nothing is
 * sent from here. The address form is the one its own site uses, unverified against any docs.
 */
export const theforkLinkDefinition: AdapterFor<"reservations"> = defineAdapter({
  create: createTheForkLinkPort,
  handling: {
    adapterId: "thefork-link",
    port: "reservations",
    vendor: {
      kind: "third-party",
      name: "TheFork",
      legalEntity: "La Fourchette SAS",
      parentJurisdiction: "FR",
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
    policyGated: {
      allowedCountries: [
        "FR",
        "IT",
        "ES",
        "PT",
        "BE",
        "NL",
        "CH",
        "AT",
        "DK",
        "SE",
        "DE",
      ],
      source: "Where TheFork serves this, by its own terms or site",
    },
    features: {},
    evidence: [
      {
        claim: "TheFork offers booking through a B2B integration on request",
        url: "https://www.thefork.com/",
        sourceType: "W",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
