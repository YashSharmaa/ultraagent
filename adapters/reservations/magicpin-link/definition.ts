import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createMagicpinLinkPort } from "./port";

/**
 * magicpin, opened on the person's phone: the place's own magicpin page where another search found it, or else the city's page.
 */
export const magicpinLinkDefinition: AdapterFor<"reservations"> = defineAdapter(
  {
    create: createMagicpinLinkPort,
    handling: {
      adapterId: "magicpin-link",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "magicpin",
        legalEntity: "Samast Technologies Private Limited (magicpin)",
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
        allowedCountries: ["IN"],
        source: "Where magicpin takes table bookings, by its own site or terms",
      },
      features: {},
      evidence: [
        {
          claim:
            "magicpin's table reservations are booked in its app or through Google",
          url: "https://magicpin.in/blog/making-your-restaurant-operations-simpler-guide-turning-table-reservations",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }
);
