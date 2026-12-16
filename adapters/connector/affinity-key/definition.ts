import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createAffinityKeyPort } from "./port";

/**
 * Connecting a person's own Affinity with a key they made there and typed on our own page (P4's
 * `key` kind, CX20, decision IV3). What crosses here is the key and one answer naming whose it
 * is: never a record. The key is sealed under that person's own key in our database, in the
 * cell's region, and leaves it only to go back to Affinity. Off unless a market turns on
 * `affinityConnector`. There is no client of ours, so nothing is required of the environment.
 */
export const affinityKeyDefinition: AdapterFor<"connector"> = defineAdapter({
  requiredEnv: [],
  create: createAffinityKeyPort,
  handling: {
    adapterId: "affinity-key",
    port: "connector",
    vendor: {
      kind: "third-party",
      name: "Affinity",
      legalEntity: "Affinity.co, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The key is Affinity's to issue and its owner's to delete. Our copy is sealed in our database.",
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
      lastReviewed: "2026-11-10",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own account with their own key, and it stays where they keep it.",
      },
    ],
    features: { affinityConnector: {} },
    evidence: [
      {
        claim:
          "GET /v2/auth/whoami answers the tenant's name and subdomain, the user's first and last name and email, and the grant's type (api-key)",
        url: "https://developer.affinity.co/pages/external-api-v2/authentication",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
    ],
    reviewBy: "2027-02-07",
  },
});
