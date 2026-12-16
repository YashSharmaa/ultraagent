import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createAffinityCrmPort } from "./port";

/**
 * A person's own Affinity, read on demand with a key they made in Affinity and typed only on our
 * own page (P4's `key` kind, CX20): the people, companies and deals a question needs, and a note
 * only after their yes to its exact words on the record it names. A key reaches everything its
 * user can see, so nothing else is ever written with it: no field, no record (decision IV3).
 * Nothing read is kept here, and nothing is copied in bulk. Off unless a market turns on
 * `affinityConnector` (IV1).
 *
 * Affinity needs no app from us: each person makes their own key, with the "Generate an API key"
 * permission their Affinity admin controls. There is no client, so nothing is required of the
 * environment, and a market's feature alone decides where it runs.
 */
export const affinityCrmDefinition: AdapterFor<"crm"> = defineAdapter({
  requiredEnv: [],
  create: createAffinityCrmPort,
  handling: {
    adapterId: "affinity",
    port: "crm",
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
      note: "The records stay in the person's own Affinity account. Nothing read is kept here.",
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
          "API v2 takes a user's API key as a bearer token, and reads persons, companies, opportunities, their notes and a list's entries with typed field values; its notes are read only",
        url: "https://developer.affinity.co/pages/external-api-v2/authentication",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
      {
        claim:
          "API v1 takes the same key as a bearer token or a basic password, searches by term, and creates a note with POST /notes, which needs a person, organization, opportunity or parent id; 900 calls per user per minute, then 429",
        url: "https://api-docs.affinity.co/",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
    ],
    reviewBy: "2027-02-07",
  },
});
