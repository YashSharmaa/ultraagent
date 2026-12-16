import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createResyPort } from "./port";

/**
 * Resy through a partner key, OFF until an operator signs a Resy partner agreement and adds the
 * two values Resy issues (decision BKR1). Called only with a key Resy gave them (decision 14). A
 * booking carries what the person approved for this restaurant, under the chosen-seller exception.
 * Resy is part of American Express; no region, retention or training position for partner traffic
 * is published that we can cite.
 */
export const resyApiDefinition: AdapterFor<"reservations"> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["RESY_API_KEY", "RESY_AUTH_TOKEN"],
  create: createResyPort,
  handling: {
    adapterId: "resy-api",
    port: "reservations",
    vendor: {
      kind: "third-party",
      name: "Resy",
      legalEntity: "Resy Network, Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated for partner traffic.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "The restaurant keeps the booking as its own record.",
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
        note: "A search carries no one's details. A booking is made under the partner account Resy issued, for what the person approved.",
      },
    ],
    policyGated: {
      allowedCountries: ["US", "CA", "GB", "AU"],
      source: "Where Resy serves this, by its own site",
    },
    features: {},
    evidence: [
      {
        claim:
          "Resy's partner API is granted by its partnerships team to approved integrations; there is no self-serve programme",
        url: "https://providers.apievangelist.com/providers/resy/",
        sourceType: "W",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Resy's Global Restaurant Network has a demand-partner track with a testing environment",
        url: "https://resy.com/resyos/en_ca/global-restaurant-network",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
