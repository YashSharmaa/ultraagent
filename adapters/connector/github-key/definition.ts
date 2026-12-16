import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGithubKeyPort } from "./port";

/**
 * Connecting a person's own GitHub with a fine-grained token they made there and typed on our own
 * page (P4's `key` kind; wave 9, 9E, decision WA5). What crosses here is the token and one answer
 * naming whose it is: never a repository. The token is sealed under that person's own key in our
 * database, in the cell's region, and leaves it only to go back to GitHub. Off unless a market
 * turns on `githubConnector`. There is no client of ours, so nothing is required of the
 * environment.
 */
export const githubKeyDefinition: AdapterFor<"connector"> = defineAdapter({
  requiredEnv: [],
  create: createGithubKeyPort,
  handling: {
    adapterId: "github-key",
    port: "connector",
    vendor: {
      kind: "third-party",
      name: "GitHub",
      legalEntity: "GitHub, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The token is GitHub's to issue and its owner's to delete. Our copy is sealed in our database.",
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
        note: "The person connected their own GitHub with their own token, and it stays where they keep it.",
      },
    ],
    features: { githubConnector: {} },
    evidence: [
      {
        claim:
          "GET /user answers the authenticated user's login and name; a fine-grained token goes as a bearer token",
        url: "https://docs.github.com/en/rest/users/users#get-the-authenticated-user",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
