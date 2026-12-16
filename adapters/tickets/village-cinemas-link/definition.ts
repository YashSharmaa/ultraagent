import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createVillageCinemasLinkPort } from "./port";

/**
 * Village Cinemas's own page, opened on the person's phone. Nothing is sent from here.
 */
export const villageCinemasLinkDefinition: AdapterFor<"tickets"> =
  defineAdapter({
    create: createVillageCinemasLinkPort,
    handling: {
      adapterId: "village-cinemas-link",
      port: "tickets",
      vendor: {
        kind: "third-party",
        name: "Village Cinemas",
        legalEntity: "Village Cinemas Australia Pty Ltd",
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
          note: "Nothing leaves from here. A link carries what it names to the seller when the person taps it.",
        },
      ],
      features: {},
      evidence: [
        {
          claim:
            "Village Cinemas' own site; it answered our honest browser with a bot-check block on 2026-11-14",
          url: "https://villagecinemas.com.au/",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
