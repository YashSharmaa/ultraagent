/**
 * Where each vetted MCP server answers (HX87, AGB-p1-p2-1), read from its own adapter, since an
 * endpoint is a vendor fact and only `adapters/` may hold one (the layer law). An entry joins with
 * the server's entry in `config/mcp.ts`, once the founders vet it and counsel reads its data policy;
 * its adapter's `definition.ts` declares that policy, and `agent/connections/vetted.ts` asks the
 * gate about that adapter before it mounts the server for anyone. None is vetted yet: Granola waits
 * on its sign-in's return route, and Swiggy on Builders Club.
 */
import { hubspotMcpEndpoint } from "@adapters/crm/hubspot/mcp";
import type { McpCatalogReader } from "@core/control-plane/mcp";

/**
 * Each server's endpoint by its adapter. A candidate's is here too (HubSpot's, AGR-s3-5): an
 * endpoint alone mounts nothing, since `agent/connections/vetted.ts` reaches only an entry of
 * `mcpServers` that the gate allows and whose catalog matches its pins.
 */
const endpoints = new Map([["hubspot", hubspotMcpEndpoint]]);

/**
 * How each vetted server's catalog (`tools/list`) is read before it mounts, from its own adapter,
 * so `agent/connections/vetted.ts` can hold it off unless every listed tool's words and schemas
 * are as pinned in `config/mcp.ts` (`mcpCatalogDrift`). None yet: a server with no reader here is
 * never mounted.
 */
const catalogs: Readonly<Record<string, McpCatalogReader>> = {};

/** A vetted server's endpoint by its adapter's id, or nothing for any other id. */
export function mcpEndpointOf(adapter: string): string | undefined {
  return endpoints.get(adapter);
}

/** A vetted server's catalog reader by its adapter's id, or nothing for any other id. */
export function mcpCatalogOf(adapter: string): McpCatalogReader | undefined {
  return Object.hasOwn(catalogs, adapter) ? catalogs[adapter] : undefined;
}
