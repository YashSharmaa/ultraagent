import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createTicketmasterPort } from "./port";

/**
 * Ticketmaster's Discovery API, for what is on. A search carries a keyword, a city and dates,
 * and nothing about who is asking. Buying is never done here.
 */
export const ticketmasterDefinition: AdapterFor<"tickets"> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["TICKETMASTER_API_KEY"],
  create: createTicketmasterPort,
  handling: {
    adapterId: "ticketmaster",
    port: "tickets",
    vendor: {
      kind: "third-party",
      name: "Ticketmaster",
      legalEntity: "Live Nation Entertainment, Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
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
        note: "What goes is a query with nothing of the person in it, or what they approved for this seller.",
      },
    ],
    features: {},
    evidence: [
      {
        claim: "Discovery is open with a key, 5,000 calls a day and 5 a second",
        url: "https://developer.ticketmaster.com/products-and-docs/apis/getting-started/",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim: "The partner API is for existing distribution relationships",
        url: "https://developer.ticketmaster.com/products-and-docs/apis/partner/",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
