import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOpenTablePort } from "./port";

/**
 * OpenTable's partner booking interface, OFF until the founders sign OpenTable's partner agreement
 * and add its two keys (decision BKR1). A search sends the restaurant's id, a time and a party
 * size; a booking sends the guest's name, email and phone the person approved for this
 * restaurant, under the chosen-seller exception. OpenTable states no region, retention or
 * training position for partner traffic that we can cite, so each stays unknown.
 */
export const opentableApiDefinition: AdapterFor<"reservations"> = defineAdapter(
  {
    probe: noFreeProbe.tokenExchange,
    requiredEnv: ["OPENTABLE_CLIENT_ID", "OPENTABLE_CLIENT_SECRET"],
    create: createOpenTablePort,
    handling: {
      adapterId: "opentable-api",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "OpenTable",
        legalEntity: "OpenTable, Inc.",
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
          note: "A search carries no one's details. A booking carries the guest's name, email and phone, which the person approved for this restaurant.",
        },
      ],
      policyGated: {
        allowedCountries: [
          "US",
          "CA",
          "GB",
          "IE",
          "AU",
          "MX",
          "DE",
          "NL",
          "JP",
          "AE",
          "SG",
          "HK",
          "TW",
        ],
        source: "Where OpenTable serves this, by its own terms or site",
      },
      features: {},
      evidence: [
        {
          claim:
            "Booking through OpenTable needs an approved partner integration, granted through its partner portal under contract",
          url: "https://www.opentable.com/restaurant-solutions/api-partners/",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "The online booking interface locks a slot (slot_locks) before the reservation is made, and changes and cancels it by confirmation number",
          url: "https://jentic.com/apis/opentable.com/opentable",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }
);
