import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createEventbritePort } from "./port";

/**
 * Eventbrite's API, for one event in hand: an event id goes, and nothing about who is asking.
 * Off until the founders add a private token (round 2b, builder TX).
 */
export const eventbriteDefinition: AdapterFor<"tickets"> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["EVENTBRITE_API_TOKEN"],
  create: createEventbritePort,
  handling: {
    adapterId: "eventbrite",
    port: "tickets",
    vendor: {
      kind: "third-party",
      name: "Eventbrite",
      legalEntity: "Eventbrite, Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated. Nothing of the person is sent: an event id only.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing of the person is sent: an event id only.",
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
        note: "What goes is an event's id, nothing of the person.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Public event search was shut in 2019-2020; events are read by id, venue or organisation",
        url: "https://www.eventbrite.com/platform/docs/changelog",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "An event is read at /v3/events/:id/ with a bearer token, and expands venue and ticket availability",
        url: "https://www.eventbrite.com/platform/api",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
