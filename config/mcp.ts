/**
 * The remote MCP servers the agent may reach (workspace round, HX-F; decision HX87). Empty: no
 * server is vetted yet. A server joins only with the founders' vetting and counsel's reading of its
 * data policy, as an adapter under `adapters/mcp/<vendor>/` whose `definition.ts` declares its
 * endpoint and what it does with what it is sent, and an entry here naming each tool the model may
 * see with our own effect class and its words and schemas pinned exactly as vetted, which the
 * server's catalog must match before each mount (AGB-p1-p2-7). Deny by default: a server or a tool
 * not here is never offered.
 */
import { mcpCandidateSchema, mcpToolRows } from "@core/control-plane/mcp";
import type { McpCandidate, McpServer } from "@core/control-plane/mcp";

/**
 * Granola is first (AGP7), and waits: its sign-in returns to `/connect/mcp/callback`, the one
 * redirect URI our client metadata document names (AGB-p1-p2-2), whose code exchange and grant
 * store are not built, and its answers' shape is still assumed (CDT3). Swiggy waits on Builders
 * Club. Mounted by `agent/connections/vetted.ts` once an entry is here.
 */
export const mcpServers: Readonly<Record<string, McpServer>> = {};

/** Their rows in the tools table, `<server>__<tool>`, each behind `mcpConnections`. */
export const mcpTools = mcpToolRows(mcpServers);

/**
 * Servers prepared for vetting, never mounted or offered (agents round 2, s3; AGR-s3-5): each
 * becomes an entry above only through `vetMcpCandidate` with the catalog the founders read, and
 * counsel's reading of its data policy, which its adapter's declaration records.
 *
 * HubSpot's own remote MCP server, as an alternative to our `hubspot` CRM adapter: the vendor runs it, so our upkeep falls, and a person's own HubSpot permissions
 * hold. Read tools only, until an irreversible call through `eve__tool` writes its own intent row
 * (`mcpApprovalStatus`). It waits on three things: an operator vetting its catalog (its words and
 * schemas, pinned as read); a reading of its data terms (`mcpConnections` is forbidden everywhere in
 * the `hubspot` declaration until then, so the gate refuses it in every market); and a person's
 * own sign-in to a server (`auth: "user"`), which `agent/connections/vetted.ts` does not mount
 * until our client's return route and its grant store are built (AGB-p1-p2-5, as Granola waits).
 */
export const mcpCandidates = {
  hubspot: mcpCandidateSchema.parse({
    adapter: "hubspot",
    description:
      "Their own CRM through its maker's server: find and read their contacts, companies, deals and owners.",
    auth: "user",
    alternativeTo: "hubspot",
    waitsOn:
      "An operator vets its catalog and its data terms (retention, logging, training), makes an MCP connector in their own HubSpot developer account with their redirect URI, and the per-person sign-in route and grant store are built.",
    tools: {
      get_user_details: { effectClass: "read" },
      search_crm_objects: { effectClass: "read" },
      get_crm_objects: { effectClass: "read" },
      search_owners: { effectClass: "read" },
      search_properties: { effectClass: "read" },
    },
  }),
} as const satisfies Readonly<Record<string, McpCandidate>>;
