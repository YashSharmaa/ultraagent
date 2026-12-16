/**
 * The vetted MCP servers, mounted (HX87, AGB-p1-p2-1; design section 3): one Eve connection per
 * entry in `config/mcp.ts`, offered on a person's own turn only, never in a group, where their
 * market has `mcpConnections` on and the gate allows the server's adapter there (its data policy
 * included). The model finds a server's tools with `eve__search` and calls one with `eve__tool`;
 * the allow-list is our entry's, never the server's own list, and every call asks `mcpApproval`.
 * `eve__search` shows the model each allowed tool's own words and schemas with no approval or
 * screen, so a server mounts only while its catalog matches the pins in its entry. The endpoint and
 * the catalog reader are the adapter's (`mcpEndpointOf`, `mcpCatalogOf`), so no host is written here.
 *
 * A server each person signs in to (`auth: "user"`) mounts once our client's sign-in return
 * (`/connect/mcp/callback`) and its grant store exist: until then it is left off, so no call goes
 * out on a missing or a shared token. No server is vetted yet.
 */
import { defineDynamic, defineMcpClientConnection } from "eve/connections";
import { mcpServers } from "@config/mcp";
import { agentProtocols } from "@config/settings";
import {
  mcpAllowList,
  mcpCatalogDrift,
  mcpFeature,
} from "@core/control-plane/mcp";
import type { McpServer } from "@core/control-plane/mcp";
import {
  mcpCatalogOf,
  mcpEndpointOf,
  productionComposition,
} from "@compose/production";
import { featureOn } from "@agent/lib/commerce/buyer";
import { mcpApproval, personsOwnTurn } from "@agent/lib/mcp/approval";
import { inGroupChat } from "@agent/lib/messaging/attributes";
import { listedLeftover } from "@agent/lib/registry/eve-brands";
import { resolveTurnRouting } from "@agent/lib/turn-routing";

/**
 * Whether the server lists every tool our entry allows exactly as it was vetted, read just before
 * it mounts: no reader, no answer in time, a failed read or any drift is a no. Eve's own read of
 * the same list is a second request (an open issue: the pinned catalog).
 */
async function catalogAsVetted(server: McpServer) {
  const read = mcpCatalogOf(server.adapter);
  if (read === undefined) return false;
  try {
    const listed = await read(
      AbortSignal.timeout(agentProtocols.mcpCatalogReadMs)
    );
    return mcpCatalogDrift(server, listed).length === 0;
  } catch {
    return false;
  }
}

export default defineDynamic(async (ctx) => {
  const turn = personsOwnTurn(ctx.session.auth);
  if (
    turn === undefined ||
    inGroupChat(ctx.session.auth) ||
    !featureOn(turn.market, mcpFeature)
  ) {
    return null;
  }
  const vetted = Object.entries(mcpServers).filter(
    ([, server]) =>
      server.auth === "none" && mcpEndpointOf(server.adapter) !== undefined
  );
  if (vetted.length === 0) return null;
  const routing = await resolveTurnRouting(ctx.session.auth);
  const stack = productionComposition.stackFor(routing.market, {
    asDeployment: routing.asDeployment,
  });
  const mounted = await Promise.all(
    vetted.map(async ([name, server]) => {
      const decision = await stack.authorize(
        { adapter: server.adapter, features: [mcpFeature] },
        {
          market: routing.market,
          signal: new AbortController().signal,
          correlationHash: routing.correlationHash,
        }
      );
      const url = mcpEndpointOf(server.adapter);
      return decision.outcome === "allow" &&
        url !== undefined &&
        (await catalogAsVetted(server))
        ? [
            [
              name,
              defineMcpClientConnection({
                url,
                // The control plane's reviewed words for the server, which no seed holds: a listed
                // leftover's (registry batch 7b, PRG234).
                description: listedLeftover("PRG234", server.description),
                tools: { allow: mcpAllowList(server) },
                approval: mcpApproval(name, server),
              }),
            ] as const,
          ]
        : [];
    })
  );
  const connections = mounted.flat();
  return connections.length === 0 ? null : Object.fromEntries(connections);
});
