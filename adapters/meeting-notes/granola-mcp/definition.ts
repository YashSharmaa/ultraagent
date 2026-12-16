import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGranolaMcpPort } from "./port";

/**
 * A person's own Granola notes through Granola's MCP server, after they sign in at Granola (OAuth
 * with dynamic client registration; field round 2, B10, decision CDT3). It reaches Granola's free
 * plan, which the key route does not. What crosses is their meetings' titles, days, attendees'
 * names and Granola's summary, read on demand and never kept here; the transcript tool is never
 * called. Off in every market (`granolaMcpConnector`) until the founders add its redirect URI and
 * a recorded answer from a real account replaces the assumed fixture.
 */
export const granolaMcpDefinition: AdapterFor<"meeting-notes"> = defineAdapter({
  requiredEnv: [],
  create: createGranolaMcpPort,
  handling: {
    adapterId: "granola-mcp",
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
      note: "The meetings live in the person's own Granola. Nothing read is kept here.",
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
        note: "The person connected their own Granola account, and their meetings stay where they keep them.",
      },
    ],
    features: { granolaMcpConnector: {} },
    evidence: [
      {
        claim:
          "The MCP server is https://mcp.granola.ai/mcp over streamable HTTP, signed in by OAuth 2.0 with metadata discovery and dynamic client registration; list_meetings and get_meetings read meetings, get_meeting_transcript is a separate paid tool; the free plan reaches the last 30 days; about 100 requests a minute",
        url: "https://docs.granola.ai/help-center/sharing/integrations/mcp",
        sourceType: "FP",
        retrieved: "2026-11-15",
      },
    ],
    reviewBy: "2027-02-13",
  },
});
