import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createFathomPort } from "./port";

/**
 * A person's own Fathom meetings, read with a key they made in Fathom (Settings, API Access; every
 * plan) and typed on our own page (field round 2, B10, decision CDT2). What crosses is their
 * meetings' titles, days, summaries, action items and the invitees' names, read on demand and
 * never kept here; the transcript is never asked for. Off unless a market turns on
 * `fathomConnector`, and a call digest also needs Drive and the team's consent (CDT1).
 */
export const fathomDefinition: AdapterFor<"meeting-notes"> = defineAdapter({
  requiredEnv: [],
  create: createFathomPort,
  handling: {
    adapterId: "fathom",
    port: "meeting-notes",
    vendor: {
      kind: "third-party",
      name: "Fathom",
      legalEntity: "Fathom Video, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The meetings live in the person's own Fathom. Nothing read is kept here.",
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
      lastReviewed: "2026-11-15",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own Fathom account, and their meetings stay where they keep them.",
      },
    ],
    features: { fathomConnector: {} },
    evidence: [
      {
        claim:
          "GET https://api.fathom.ai/external/v1/meetings lists meetings by created_after with a cursor (items, next_cursor, limit); include_summary, include_action_items and include_transcript default to false",
        url: "https://developers.fathom.ai/api-reference/meetings/list-meetings",
        sourceType: "FP",
        retrieved: "2026-11-15",
      },
      {
        claim:
          "GET /external/v1/recordings/{recording_id}/summary returns summary.template_name and summary.markdown_formatted; a key goes in X-Api-Key",
        url: "https://developers.fathom.ai/api-reference/recordings/get-summary",
        sourceType: "FP",
        retrieved: "2026-11-15",
      },
      {
        claim:
          "60 calls per 60 seconds per user; summary and transcript calls and lists with include_summary are heavy, 30 per 60 seconds; a 429 carries Retry-After",
        url: "https://developers.fathom.ai/api-overview",
        sourceType: "FP",
        retrieved: "2026-11-15",
      },
    ],
    reviewBy: "2027-02-13",
  },
});
