import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createTicketekPort } from "./port";

/**
 * Ticketek's Ignition partner API, for what is on in Australia. A search carries words and a city,
 * and nothing about who is asking. Off until Ticketek approves us as a partner and provisions a key
 * and token (round 2b, builder TX).
 */
export const ticketekDefinition: AdapterFor<"tickets"> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["TICKETEK_API_KEY", "TICKETEK_ACCESS_TOKEN"],
  create: createTicketekPort,
  handling: {
    adapterId: "ticketek",
    port: "tickets",
    vendor: {
      kind: "third-party",
      name: "Ticketek",
      legalEntity: "Ticketek Pty Ltd",
      parentJurisdiction: "AU",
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
      lastReviewed: "2026-11-14",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "What goes is a query with nothing of the person in it: words and a city.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Product Search is GET /products/search?q= with x-api-key, a bearer token and a CorrelationId",
        url: "https://developer-ignition.ticketek.com.au/api/ignition-product-search-api/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "External partners contact Ticketek first, which provisions a user token and API key",
        url: "https://developer-ignition.ticketek.com.au/api/home/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
