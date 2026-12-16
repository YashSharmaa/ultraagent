import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createHubspotCrmPort } from "./port";

/**
 * A person's own HubSpot CRM, read on demand with their own grant: the contacts, companies and
 * deals a question needs, and a note, a task, a changed field or a new contact only after their
 * yes to exactly that. Nothing read is kept here, and nothing is copied in bulk. HubSpot keeps
 * the records in the region of the person's own account; we choose nothing about that. Off unless
 * a market turns on `hubspotConnector` (decision WK1).
 *
 * HubSpot's terms for public apps bar using what an app reads to train a model except for that one
 * customer's own use. Nothing here learns from a record or keeps one.
 */
export const hubspotCrmDefinition: AdapterFor<"crm"> = defineAdapter({
  // A grant to use comes only from HubSpot's own connection, so without its client there is none.
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["HUBSPOT_OAUTH_CLIENT_ID", "HUBSPOT_OAUTH_CLIENT_SECRET"],
  create: createHubspotCrmPort,
  handling: {
    adapterId: "hubspot",
    port: "crm",
    vendor: {
      kind: "third-party",
      name: "HubSpot",
      legalEntity: "HubSpot, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The records stay in the person's own HubSpot account, in the data centre their account chose. Nothing read is kept here.",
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
      lastReviewed: "2026-11-09",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own account, and it stays where they keep it.",
      },
    ],
    features: {
      hubspotConnector: {},
      // HubSpot's own remote MCP server, a candidate behind the MCP client gate as an alternative
      // to this adapter (agents round 2, s3; AGR-s3-5): forbidden everywhere until its catalog is
      // vetted and its terms are read, since its own page says nothing of retention,
      // logging or training. The tools it would offer are pinned only at vetting.
      mcpConnections: {
        forbiddenIn: ["GLOBAL"],
        note: "HubSpot's remote MCP server (Streamable HTTP, a per-user OAuth connector with PKCE). Not yet vetted for any market's data policy.",
      },
    },
    evidence: [
      {
        claim:
          "Objects v3 search, batch read, update and create, with associations given on create by HubSpot-defined association type ids",
        url: "https://developers.hubspot.com/docs/guides/api/crm/engagements/notes",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
      {
        claim:
          "The remote HubSpot MCP server is https://mcp.hubspot.com over Streamable HTTP; a client signs each user in through an MCP connector made in the HubSpot account, with its client id, secret and a matching redirect URL, and PKCE is required; read tools include get_user_details, search_crm_objects, get_crm_objects, search_owners and search_properties, beside tools that write; all actions respect the user's HubSpot permissions; the page says nothing of retention, logging or model training",
        url: "https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server",
        sourceType: "FP",
        retrieved: "2026-11-26",
      },
    ],
    reviewBy: "2027-02-06",
  },
});
