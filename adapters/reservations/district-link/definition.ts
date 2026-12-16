import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createDistrictLinkPort } from "./port";

/**
 * District, where Zomato's dining out moved, opened on the person's phone at its own dining search.
 */
export const districtLinkDefinition: AdapterFor<"reservations"> = defineAdapter(
  {
    create: createDistrictLinkPort,
    handling: {
      adapterId: "district-link",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "District",
        legalEntity: "Eternal Limited group (District by Zomato)",
        parentJurisdiction: "IN",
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
        allowedCountries: ["IN", "AE"],
        source: "Where District takes table bookings, by its own site or terms",
      },
      features: {},
      evidence: [
        {
          claim: "District's dining search address, from its own page",
          url: "https://www.district.in/dining/",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "District's table reservation policy: no change to a booking with a fee, cancel 24 hours ahead for a refund",
          url: "https://district.in/policies/dining/table-reservations",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }
);
