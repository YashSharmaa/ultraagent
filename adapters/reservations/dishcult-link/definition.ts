import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createDishcultLinkPort } from "./port";

/**
 * Dish Cult, ResDiary's own diner site (booking.resdiary.com sends people there, 2026-11-14), opened on the person's phone: the venue's ResDiary booking page where its microsite name is known, or else Dish Cult's city page.
 */
export const dishcultLinkDefinition: AdapterFor<"reservations"> = defineAdapter(
  {
    create: createDishcultLinkPort,
    handling: {
      adapterId: "dishcult-link",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "Dish Cult",
        legalEntity: "ResDiary Ltd (The Access Group)",
        parentJurisdiction: "GB",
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
        allowedCountries: ["AU", "NZ", "GB", "IE", "SG", "HK", "ID"],
        source:
          "Where Dish Cult takes table bookings, by its own site or terms",
      },
      features: {},
      evidence: [
        {
          claim:
            "Dish Cult is ResDiary's restaurant discovery and reservations site",
          url: "https://dishcult.com/",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "ResDiary's Consumer API powers its widget and is available on request",
          url: "https://resdiary.com/integrate-and-optimise-your-hospitality-business-with-resdiarys-api",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }
);
