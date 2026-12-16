import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOlaLinkPort } from "./port";

/**
 * Ola by link (round 2b, builder RD). Nothing is sent from here: the person's own phone opens it.
 */
export const olaLinkDefinition: AdapterFor<"rides"> = defineAdapter({
  create: createOlaLinkPort,
  handling: {
    adapterId: "ola-link",
    port: "rides",
    vendor: {
      kind: "third-party",
      name: "Ola",
      legalEntity: "ANI Technologies Private Limited",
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
          "Ola's universal link https://olawebcdn.com/assets/ola-universal-link.html takes lat, lng, drop_lat, drop_lng, address, drop_address, landing_page=bk and bk_act=rn, opens the Ola app, and otherwise book.olacabs.com with the same values",
        url: "https://developers.olacabs.com/docs/deep-linking",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-14",
  },
});
