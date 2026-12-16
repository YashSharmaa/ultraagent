import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createYelpReservationsPort } from "./port";

/**
 * Yelp's Reservations API, the partner interface to Yelp Guest Manager tables (decision RSV2). Off until the founders sign Yelp's partner agreement and add YELP_API_KEY. A search carries a place's Yelp id, a day, a time and a party; a booking, after the person's yes, also their name, phone and email, which Yelp needs to hold the table.
 */
export const yelpReservationsDefinition: AdapterFor<"reservations"> =
  defineAdapter({
    probe: noFreeProbe.unconfirmed,
    requiredEnv: ["YELP_API_KEY"],
    create: createYelpReservationsPort,
    handling: {
      adapterId: "yelp-reservations",
      port: "reservations",
      vendor: {
        kind: "third-party",
        name: "Yelp",
        legalEntity: "Yelp Inc.",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Region is not stated by Yelp for this API.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Region is not stated by Yelp for this API.",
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
          note: "The person chose this place and this booking service; what a booking needs goes to it only after their yes.",
        },
      ],
      policyGated: {
        allowedCountries: ["US"],
        source: "Where Yelp takes table bookings, by its own site or terms",
      },
      features: {},
      evidence: [
        {
          claim:
            "The Reservations API is off by default and reserved for Yelp partners; testing is on test businesses Yelp issues, in production",
          url: "https://docs.developer.yelp.com/docs/reservation",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim: "Openings, holds, reservations, status and cancel endpoints",
          url: "https://docs.developer.yelp.com/reference/v3_holds",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "A reservation cannot be edited; status can be read and a confirmed one cancelled",
          url: "https://docs.developer.yelp.com/docs/reservation",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
