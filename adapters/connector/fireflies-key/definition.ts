import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createFirefliesKeyPort } from "./port";

/**
 * Connecting a person's own Fireflies with a key they made there and typed on our own page (P4's
 * `key` kind; field round 2, B10, decision CDT2). What crosses here is the key and its owner's
 * name, to see that Fireflies takes it: never kept. The key is sealed under that person's own key
 * in our database, in the cell's region, and leaves it only to go back to Fireflies. Off unless a
 * market turns on `firefliesConnector`. There is no client of ours, so nothing is required of the
 * environment.
 */
export const firefliesKeyDefinition: AdapterFor<"connector"> = defineAdapter({
  requiredEnv: [],
  create: createFirefliesKeyPort,
  handling: {
    adapterId: "fireflies-key",
    port: "connector",
    vendor: {
      kind: "third-party",
      name: "Fireflies",
      legalEntity: "Fireflies.ai Corp.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The key is Fireflies's to issue and its owner's to delete. Our copy is sealed in our database.",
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
        note: "The person connected their own Fireflies with their own key, and it stays where they keep it.",
      },
    ],
    features: { firefliesConnector: {} },
    evidence: [
      {
        claim:
          "Every request is POST https://api.fireflies.ai/graphql with Authorization: Bearer <the person's API key>; the free plan has API access at 30 requests a minute",
        url: "https://docs.fireflies.ai/fundamentals/limits",
        sourceType: "FP",
        retrieved: "2026-11-15",
      },
    ],
    reviewBy: "2027-02-13",
  },
});
