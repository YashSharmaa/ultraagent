import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSeatGeekPort } from "./port";

/**
 * SeatGeek's Platform API, for what is on in the US. A search carries words, a city and dates, and
 * nothing about who is asking. Buying is never done here. Off until the founders register a
 * client id (round 2b, builder TX).
 */
export const seatGeekDefinition: AdapterFor<"tickets"> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["SEATGEEK_CLIENT_ID"],
  create: createSeatGeekPort,
  handling: {
    adapterId: "seatgeek",
    port: "tickets",
    vendor: {
      kind: "third-party",
      name: "SeatGeek",
      legalEntity: "SeatGeek, Inc.",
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
      lastReviewed: "2026-11-14",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "What goes is a query with nothing of the person in it: words, a city and dates.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "The Platform API serves /2/events with a client id as a query parameter or basic auth",
        url: "https://developer.seatgeek.com/",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
