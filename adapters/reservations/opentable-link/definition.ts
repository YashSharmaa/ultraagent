import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOpenTableLinkPort } from "./port";

/**
 * An OpenTable search link for a party and a time. Nothing is sent from here. The address form
 * is the one its own site uses, and OpenTable does not publish it for others.
 */
export const opentableLinkDefinition: AdapterFor<"reservations"> =
  defineAdapter({
    create: createOpenTableLinkPort,
    handling: {
      adapterId: "opentable-link",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "OpenTable",
        legalEntity: "OpenTable, Inc.",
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
      policyGated: {
        allowedCountries: [
          "US",
          "CA",
          "GB",
          "IE",
          "AU",
          "MX",
          "DE",
          "NL",
          "JP",
          "AE",
          "SG",
          "HK",
          "TW",
        ],
        source: "Where OpenTable serves this, by its own terms or site",
      },
      features: {},
      evidence: [
        {
          claim:
            "Booking through OpenTable needs an approved partner integration; affiliates get deep links",
          url: "https://www.opentable.com/restaurant-solutions/api-partners/",
          sourceType: "W",
          retrieved: "2026-11-06",
        },
      ],
      reviewBy: "2027-02-04",
    },
  });
