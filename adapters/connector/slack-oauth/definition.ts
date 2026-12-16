import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSlackOauthPort } from "./port";

/**
 * Connecting a person's own Slack, as them, on our own Slack app. What crosses here is an
 * authorization code and tokens, never a message. The tokens are sealed under that person's own
 * key in our database, in the cell's region, and leave it only to go back to Slack. Off unless a
 * market turns on `slackConnector`.
 *
 * A workspace's admins can require approval before anyone installs an app, which Slack shows the
 * person. Until the app is listed in the Slack Marketplace, it installs only through our link.
 */
export const slackOauthDefinition: AdapterFor<"connector"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["SLACK_OAUTH_CLIENT_ID", "SLACK_OAUTH_CLIENT_SECRET"],
  create: createSlackOauthPort,
  handling: {
    adapterId: "slack-oauth",
    port: "connector",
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
      note: "Slack keeps the grant on the person's own account. Our copy of the tokens is sealed in our database.",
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
          "oauth.v2.access trades a code or a refresh token for a user token, and refuses PKCE from an app not set up for it",
        url: "https://docs.slack.dev/reference/methods/oauth.v2.access",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
    ],
    reviewBy: "2027-02-06",
  },
});
