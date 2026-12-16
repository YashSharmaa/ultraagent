import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createNotionNotesPort } from "./port";

/**
 * A person's own Notion, through its API with the token of the connection they made. It can see
 * only the pages they shared with it, nothing read is kept here, and it only ever adds to the
 * end of a page, after their yes. Off unless a market turns on `notionConnector`.
 */
export const notionNotesDefinition: AdapterFor<"notes"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["NOTION_OAUTH_CLIENT_ID", "NOTION_OAUTH_CLIENT_SECRET"],
  create: createNotionNotesPort,
  handling: {
    adapterId: "notion",
    port: "notes",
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
    features: { notionConnector: {} },
    evidence: [
      {
        claim:
          "Append block children adds blocks to the end of a page the connection can see",
        url: "https://developers.notion.com/reference/patch-block-children",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
    ],
    reviewBy: "2027-02-06",
  },
});
