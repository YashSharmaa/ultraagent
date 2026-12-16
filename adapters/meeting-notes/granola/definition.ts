import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGranolaPort } from "./port";

/**
 * A person's own Granola meeting notes, read with a key they made in Granola and typed on our own
 * page (wave 9, 9E, decisions WA5 and WA7). What crosses is their notes' titles, summaries, the
 * attendees' names and when each meeting was, read on demand and never kept here. Off unless a
 * market turns on `granolaConnector`; India waits as Outlook, Slack and Notion do (CN2).
 */
export const granolaDefinition: AdapterFor<"meeting-notes"> = defineAdapter({
  requiredEnv: [],
  create: createGranolaPort,
  handling: {
    adapterId: "granola",
    port: "meeting-notes",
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
      note: "The notes live in the person's own Granola. Nothing read is kept here.",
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
        note: "The person connected their own Granola with their own key, and their notes stay where they keep them.",
      },
    ],
    features: { granolaConnector: {} },
    evidence: [
      {
        claim:
          "GET /v1/notes lists notes by created_after with page_size up to 30 and a cursor; only notes with a summary and a transcript are returned",
        url: "https://docs.granola.ai/api-reference/list-notes",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
      {
        claim:
          "GET /v1/notes/{id} returns the title, attendees (name and email), calendar event, summary_text and summary_markdown; the transcript only when asked",
        url: "https://docs.granola.ai/api-reference/get-note",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
