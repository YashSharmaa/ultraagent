import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLinearPort } from "./port";

/**
 * A person's own Linear, read and written with a personal key they made in Linear and typed on our
 * own page (wave 9, 9E, decisions WA5 and WA8). What crosses is the issues they ask about, read on
 * demand and never kept here, and a comment or a new issue in exactly the words they said yes to.
 * Off unless a market turns on `linearConnector`; India waits as Outlook, Slack and Notion do (CN2).
 */
export const linearDefinition: AdapterFor<"issues"> = defineAdapter({
  requiredEnv: [],
  create: createLinearPort,
  handling: {
    adapterId: "linear",
    port: "issues",
    vendor: {
      kind: "third-party",
      name: "Linear",
      legalEntity: "Linear Orbit, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The issues live in the person's own Linear workspace. Nothing read is kept here.",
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
        note: "The person connected their own Linear with their own key, and their issues stay where they keep them.",
      },
    ],
    features: { linearConnector: {} },
    evidence: [
      {
        claim:
          "The GraphQL endpoint is https://api.linear.app/graphql; a personal API key goes as Authorization: <API_KEY> with no Bearer prefix; errors come in the errors array, sometimes with HTTP 200",
        url: "https://linear.app/developers/graphql",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
