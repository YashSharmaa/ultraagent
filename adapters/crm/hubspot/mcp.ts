/**
 * HubSpot's own remote MCP server (agents round 2, s3; AGR-s3-5): a candidate behind the MCP client
 * gate as an alternative to this adapter, never mounted until it is vetted (`config/mcp.ts`,
 * `mcpCandidates`). Streamable HTTP; each person signs in through an MCP connector made in our
 * HubSpot developer account, with PKCE (HubSpot's guide, read 2026-11-26).
 */
export const hubspotMcpEndpoint = "https://mcp.hubspot.com";
