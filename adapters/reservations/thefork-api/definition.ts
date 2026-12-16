import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createTheForkPort } from "./port";

/**
 * TheFork's B2B partner interface, OFF until the founders sign TheFork's partner API licence and
 * add its two keys (decision BKR1). A search sends the restaurant's id, a day and a party size; a
 * booking sends the guest's name, email and phone the person approved for this restaurant, under
 * the chosen-seller exception. TheFork is a Tripadvisor company in France; it states no region,
 * retention or training position for partner traffic that we can cite.
 */
export const theforkApiDefinition: AdapterFor<"reservations"> = defineAdapter({
  probe: noFreeProbe.tokenExchange,
  requiredEnv: ["THEFORK_CLIENT_ID", "THEFORK_CLIENT_SECRET"],
  create: createTheForkPort,
  handling: {
    adapterId: "thefork-api",
    port: "reservations",
    vendor: {
      kind: "third-party",
      name: "TheFork",
      legalEntity: "La Fourchette SAS",
      parentJurisdiction: "FR",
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
        note: "A search carries no one's details. A booking carries the guest's name, email and phone, which the person approved for this restaurant.",
      },
    ],
    policyGated: {
      allowedCountries: [
        "FR",
        "IT",
        "ES",
        "GB",
        "NL",
        "BE",
        "CH",
        "PT",
        "SE",
        "AT",
        "DK",
        "AU",
        "DE",
      ],
      source: "Where TheFork serves this, by its own site",
    },
    features: {},
    evidence: [
      {
        claim:
          "The B2B interface gives partners real-time availability and the whole reservation lifecycle, under a partner API licence; one version, six months' support for the one before",
        url: "https://docs.thefork.io/B2B-API/introduction",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Time slots, create, read, PATCH update and PATCH cancel of a reservation, client-credentials tokens with audience api.thefork.io, 409 DOUBLE_BOOKING",
        url: "https://api.thefork.io/manager/openapi.json",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
