/**
 * Our MCP server at `/mcp` (agent protocols, P3; decisions AGP1, AGP4, AGB-p3-1): a person's own MCP
 * client, signed in as them through `agent/channels/oauth.ts`, hands their assistant an errand and
 * reads how it is going. Stateless Streamable HTTP: one JSON-RPC message per POST, one JSON answer,
 * no transport session and no stream, so `GET` and `DELETE` are 405. Eve's `mcpChannel` is not used
 * for this: its `agent_*` run an agent session outside the person's chat, whose `agent_update`
 * answers approvals, and its `tools: true` publishes every tool the agent can run (AGB-p3-1).
 *
 * Before any message is read: our origin only (a browser's `Origin` must be ours), a bearer token of
 * ours bound to this resource and our issuer (else 401 with the RFC 9728 challenge), a person
 * through the door in a market whose gate allows `mcpServer` (else 403), and the token's rate
 * (else 429). Nothing here logs a token, an errand's words or anything a client sent.
 */
import { defineChannel, DELETE, GET, POST } from "eve/channels";
import controlPlane from "@config/control-plane";
import { productionComposition } from "@compose/production";
import { agentProtocols } from "@config/settings";
import { bearerChallenge } from "@core/agent-protocols/oauth";
import {
  headerVersionSpoken,
  readRpc,
  rpcError,
  rpcErrors,
  rpcResult,
  serverDescription,
  toolList,
  versionFor,
} from "@core/agent-protocols/mcp-server";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { featureOnIn } from "@core/control-plane/decide";
import { errorTagOf } from "@core/telemetry/sanitize";
import { publicOrigin } from "@shared/environment/origin";
import {
  callServedTool,
  mcpCallerOf,
  mcpServerFeature,
  servedNow,
  withinRate,
} from "@agent/lib/mcp/served";
import type { McpCaller } from "@agent/lib/mcp/served";

/** The most one message may hold: an errand's words are at most 4,000 characters. */
const bodyCap = 64 * 1024;

const noStore = { "cache-control": "no-store" };

const plain = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers: { ...noStore, ...headers } });

const json = (body: JsonObject, status = 200) =>
  Response.json(body, { status, headers: noStore });

async function servingOrigin() {
  try {
    const { plane } = await productionComposition.source.effective();
    const on = Object.keys(plane.markets).some((market) =>
      featureOnIn(plane, market, mcpServerFeature)
    );
    return on ? publicOrigin() : undefined;
  } catch (cause) {
    console.error(`[mcp] could not read the plane: ${errorTagOf(cause)}`);
    return undefined;
  }
}

async function bodyOf(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) return "type";
  const text = await request.text().catch(() => "");
  if (new TextEncoder().encode(text).byteLength > bodyCap) return "size";
  return { text };
}

async function answer(
  caller: McpCaller,
  id: string | number,
  method: string,
  params: Readonly<Record<string, JsonValue>>
) {
  switch (method) {
    case "initialize":
    case "server/discover":
      return json(
        rpcResult(
          id,
          serverDescription({
            product: controlPlane.product.name,
            version: agentProtocols.cardVersion,
            protocolVersion: versionFor(params.protocolVersion),
          })
        )
      );
    case "ping":
      return json(rpcResult(id, {}));
    case "tools/list":
      return json(rpcResult(id, toolList(await servedNow())));
    case "tools/call": {
      const result = await callServedTool(
        caller,
        params.name,
        params.arguments
      );
      return result === undefined
        ? json(rpcError(id, rpcErrors.invalidParams, "Unknown tool."))
        : json(rpcResult(id, result));
    }
    default:
      return json(rpcError(id, rpcErrors.methodNotFound, "Method not found."));
  }
}

async function handle(request: Request) {
  const origin = await servingOrigin();
  if (origin === undefined) return plain(404);
  // A browser says where it is calling from; only our own pages may (DNS rebinding).
  const from = request.headers.get("origin");
  if (from !== null && from !== origin) return plain(403);
  const found = await mcpCallerOf(request, origin);
  if (found.outcome === "unknown") {
    return plain(401, {
      "www-authenticate": bearerChallenge({
        origin,
        error: found.sent ? "invalid_token" : undefined,
      }),
    });
  }
  if (found.outcome === "refused") return plain(403);
  const { caller } = found;
  if (!(await withinRate(caller))) return plain(429, { "retry-after": "60" });
  if (!headerVersionSpoken(request.headers.get("mcp-protocol-version"))) {
    return json(
      rpcError(null, rpcErrors.invalidRequest, "Unsupported protocol version."),
      400
    );
  }
  const body = await bodyOf(request);
  if (body === "type") return plain(415);
  if (body === "size") return plain(413);
  const message = readRpc(body.text);
  if (message.kind === "invalid") {
    const said =
      message.code === rpcErrors.parse ? "Parse error." : "Invalid request.";
    return json(rpcError(null, message.code, said), 400);
  }
  if (message.kind === "notification") return plain(202);
  return answer(caller, message.id, message.method, message.params);
}

async function guarded(request: Request) {
  try {
    return await handle(request);
  } catch (cause) {
    console.error(`[mcp] request failed: ${errorTagOf(cause)}`);
    return plain(500);
  }
}

/** No stream to open and no session to end: this server keeps none. */
const notHere = () => Promise.resolve(plain(405, { allow: "POST" }));

export default defineChannel({
  routes: [
    POST("/mcp", guarded),
    GET("/mcp", notHere),
    DELETE("/mcp", notHere),
  ],
});
