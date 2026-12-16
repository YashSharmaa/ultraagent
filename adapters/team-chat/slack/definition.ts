import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSlackTeamChatPort } from "./port";

/**
 * A person's own Slack, through the Web API with their own user token. What it reads is what
 * they can read already, and nothing read is kept here. A post goes out as them, only after
 * their yes to its exact words. Off unless a market turns on `slackConnector`.
 */
export const slackTeamChatDefinition: AdapterFor<"team-chat"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["SLACK_OAUTH_CLIENT_ID", "SLACK_OAUTH_CLIENT_SECRET"],
  create: createSlackTeamChatPort,
  handling: {
    adapterId: "slack",
    port: "team-chat",
    vendor: {
      kind: "third-party",
      name: "Slack",
      legalEntity: "Slack Technologies, LLC",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The person's own account. We read on demand and keep nothing here.",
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
      lastReviewed: "2026-11-08",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own account, and it stays where they keep it.",
      },
    ],
    features: { slackConnector: {} },
    evidence: [
      {
        claim:
          "conversations.history reads with the scopes the person granted to a user token",
        url: "https://docs.slack.dev/reference/methods/conversations.history",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
    ],
    reviewBy: "2027-02-06",
  },
});
