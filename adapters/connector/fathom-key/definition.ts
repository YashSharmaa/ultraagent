import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createFathomKeyPort } from "./port";

/**
 * Connecting a person's own Fathom with a key they made there and typed on our own page (P4's
 * `key` kind; field round 2, B10, decision CDT2). What crosses here is the key and one light page
 * of meetings, to see that Fathom takes it: never kept. The key is sealed under that person's own
 * key in our database, in the cell's region, and leaves it only to go back to Fathom. Off unless a
 * market turns on `fathomConnector`. There is no client of ours, so nothing is required of the
 * environment.
 */
export const fathomKeyDefinition: AdapterFor<"connector"> = defineAdapter({
  requiredEnv: [],
  create: createFathomKeyPort,
  handling: {
    adapterId: "fathom-key",
    port: "connector",
    vendor: {
      kind: "third-party",
      name: "Fathom",
      legalEntity: "Fathom Video, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The key is Fathom's to issue and its owner's to delete. Our copy is sealed in our database.",
    },
    metadata: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: "until-deleted",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-15",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own Fathom with their own key, and it stays where they keep it.",
      },
    ],
    features: { fathomConnector: {} },
    evidence: [
      {
        claim:
          "REST API resources are authenticated with API keys generated in the Fathom website's settings, sent as X-Api-Key",
        url: "https://developers.fathom.ai/api-overview",
        sourceType: "FP",
        retrieved: "2026-11-15",
      },
    ],
    reviewBy: "2027-02-13",
  },
});
