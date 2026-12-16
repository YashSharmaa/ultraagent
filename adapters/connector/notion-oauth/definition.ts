import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createNotionOauthPort } from "./port";

/**
 * Connecting a person's own Notion, on our own public Notion connection. What crosses here is an
 * authorization code and tokens, never a page. The tokens are sealed under that person's own key
 * in our database, in the cell's region, and leave it only to go back to Notion. Off unless a
 * market turns on `notionConnector`.
 *
 * Notion has no scopes: the connection's capabilities are set once on it (read content and
 * insert content, no update, no comments, no user email), and the person picks which pages it
 * may see when they agree. Our own `notes.write` ability is a second gate on top of that.
 */
export const notionOauthDefinition: AdapterFor<"connector"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["NOTION_OAUTH_CLIENT_ID", "NOTION_OAUTH_CLIENT_SECRET"],
  create: createNotionOauthPort,
  handling: {
    adapterId: "notion-oauth",
    port: "connector",
    vendor: {
      kind: "third-party",
      name: "Notion",
      legalEntity: "Notion Labs, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Notion keeps the grant on the person's own account. Our copy of the tokens is sealed in our database.",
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
    features: { notionConnector: {} },
    evidence: [
      {
        claim:
          "The token endpoint takes Basic auth and a JSON body for a code or a refresh token, and answers with the workspace and the owner",
        url: "https://developers.notion.com/reference/create-a-token",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
    ],
    reviewBy: "2027-02-06",
  },
});
