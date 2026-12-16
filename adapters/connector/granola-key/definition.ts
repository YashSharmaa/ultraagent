import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGranolaKeyPort } from "./port";

/**
 * Connecting a person's own Granola with a key they made there and typed on our own page (P4's
 * `key` kind; wave 9, 9E, decision WA5). What crosses here is the key and one page of one note,
 * to see that Granola takes it: never kept. The key is sealed under that person's own key in our
 * database, in the cell's region, and leaves it only to go back to Granola. Off unless a market
 * turns on `granolaConnector`. There is no client of ours, so nothing is required of the
 * environment.
 */
export const granolaKeyDefinition: AdapterFor<"connector"> = defineAdapter({
  requiredEnv: [],
  create: createGranolaKeyPort,
  handling: {
    adapterId: "granola-key",
    port: "connector",
    vendor: {
      kind: "third-party",
      name: "Granola",
      legalEntity: "Granola Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The key is Granola's to issue and its owner's to delete. Our copy is sealed in our database.",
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
      lastReviewed: "2026-11-11",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own Granola with their own key, and it stays where they keep it.",
      },
    ],
    features: { granolaConnector: {} },
    evidence: [
      {
        claim:
          "Personal API keys are made by workspace members on a Business plan and sent as Authorization: Bearer grn_...",
        url: "https://docs.granola.ai/",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
