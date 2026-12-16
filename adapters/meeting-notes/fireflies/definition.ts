import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createFirefliesPort } from "./port";

/**
 * A person's own Fireflies meetings, read with a key they made in Fireflies (Integrations,
 * Fireflies API; every plan, the free one included) and typed on our own page (field round 2,
 * B10, decision CDT2). What crosses is their meetings' titles, days, links, the attendees' display
 * names and Fireflies' own summary and action items, read on demand and never kept here; the
 * words said (`sentences`) are never selected. Off unless a market turns on `firefliesConnector`,
 * and a call digest also needs Drive and the team's consent (CDT1).
 */
export const firefliesDefinition: AdapterFor<"meeting-notes"> = defineAdapter({
  requiredEnv: [],
  create: createFirefliesPort,
  handling: {
    adapterId: "fireflies",
    port: "meeting-notes",
    vendor: {
      kind: "third-party",
      name: "Fireflies",
      legalEntity: "Fireflies.ai Corp.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The meetings live in the person's own Fireflies. Nothing read is kept here.",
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
        note: "The person connected their own Fireflies account, and their meetings stay where they keep them.",
      },
    ],
    features: { firefliesConnector: {} },
    evidence: [
      {
        claim:
          "POST https://api.fireflies.ai/graphql with Authorization: Bearer <key>; transcripts takes fromDate, toDate, limit (at most 50) and skip, and a transcript has id, title, date, transcript_url, meeting_attendees and summary (overview, action_items, shorthand_bullet)",
        url: "https://docs.fireflies.ai/graphql-api/query/transcripts",
        sourceType: "FP",
        retrieved: "2026-11-15",
      },
      {
        claim:
          "Free plan: 30 requests a minute and 500 a day; Pro 60 a minute and 5,000 a day; a 429 Too Many Requests past it",
        url: "https://docs.fireflies.ai/fundamentals/limits",
        sourceType: "FP",
        retrieved: "2026-11-15",
      },
    ],
    reviewBy: "2027-02-13",
  },
});
