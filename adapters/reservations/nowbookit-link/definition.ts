import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createNowbookitLinkPort } from "./port";

/**
 * A venue's own NowBookIt booking page, opened on the person's phone.
 */
export const nowbookitLinkDefinition: AdapterFor<"reservations"> =
  defineAdapter({
    create: createNowbookitLinkPort,
    handling: {
      adapterId: "nowbookit-link",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "NowBookIt",
        legalEntity: "Now Book It Pty Ltd",
        parentJurisdiction: "AU",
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
        allowedCountries: ["AU", "NZ"],
        source:
          "Where NowBookIt takes table bookings, by its own site or terms",
      },
      features: {},
      evidence: [
        {
          claim: "NowBookIt's guest booking widget, Book a table",
          url: "https://bookings.nowbookit.com/",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim: "The widget address carries accountid and venueid",
          url: "https://support.rocketspark.com/hc/en-us/articles/360021411672-How-to-add-NowBookIt-to-your-website",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
