import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGithubPort } from "./port";

/**
 * A person's own GitHub, read with a fine-grained token they made on GitHub and typed on our own
 * page (wave 9, 9E, decisions WA5 and WA9). What crosses is the issues and pull requests that want
 * them, read on demand and never kept here, and a comment in exactly the words they said yes to.
 * No code is fetched or run. Off unless a market turns on `githubConnector`; India waits as
 * Outlook, Slack and Notion do (CN2).
 */
export const githubDefinition: AdapterFor<"code-host"> = defineAdapter({
  requiredEnv: [],
  create: createGithubPort,
  handling: {
    adapterId: "github",
    port: "code-host",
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
      note: "The issues live in the person's own repositories on GitHub. Nothing read is kept here.",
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
        note: "The person connected their own GitHub with their own token, and their repositories stay where they keep them.",
      },
    ],
    features: { githubConnector: {} },
    evidence: [
      {
        claim:
          "REST API version 2022-11-28 is supported until 10 March 2028; 2026-03-10 is the newer version",
        url: "https://docs.github.com/en/rest/about-the-rest-api/api-versions",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
      {
        claim:
          "Issue search takes review-requested:@me, assignee:@me and mentions:@me, and is advanced search since late 2025",
        url: "https://github.blog/changelog/2025-03-06-github-issues-projects-api-support-for-issues-advanced-search-and-more/",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
