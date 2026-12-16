import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createThirteenCabsLinkPort } from "./port";

/**
 * 13cabs by link (round 2b, builder RD). Nothing is sent from here: the person's own phone opens it.
 */
export const thirteenCabsLinkDefinition: AdapterFor<"rides"> = defineAdapter({
  create: createThirteenCabsLinkPort,
  handling: {
    adapterId: "13cabs-link",
    port: "rides",
    vendor: {
      kind: "third-party",
      name: "13cabs",
      legalEntity: "A2B Australia Limited (13cabs)",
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
      lastReviewed: "2026-11-14",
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
          "13cabs takes bookings on its web booking page book.13cabs.com.au (Book a taxi, Add destination, Fare estimate, Request booking), its app and 13 2227",
        url: "https://book.13cabs.com.au/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-14",
  },
});
