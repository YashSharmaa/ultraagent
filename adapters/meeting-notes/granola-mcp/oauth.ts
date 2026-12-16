/**
 * Signing in to Granola's MCP server (decision CDT3): OAuth 2.1 with metadata discovery and
 * dynamic client registration, as Granola's MCP page describes, so there is no client id or
 * secret of ours to keep. Discovery reads the server's protected-resource metadata, then its
 * authorization server's; registration asks for a public client (PKCE, no secret) with our one
 * redirect URI; the authorize address carries PKCE S256 and the MCP server as `resource`.
 *
 * Nothing calls this yet: the connector that would (a sign-in link, then the callback's code
 * exchange) waits for the founders to add the redirect URI to our ingress, and the route stays
 * behind `granolaMcpConnector`, on in no market.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { granolaMcpEndpoint } from "./port";

const callLimitMs = 10_000;

const resourceSchema = z.looseObject({
  authorization_servers: z.array(z.url()).min(1),
});
const serverSchema = z.looseObject({
  issuer: z.url(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  registration_endpoint: z.url(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
});
const clientSchema = z.looseObject({ client_id: z.string().min(1) });
const tokenSchema = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.number().optional(),
});

export type GranolaAuthServer = z.infer<typeof serverSchema>;

/** Only https, and only Granola's own hosts, ever take a person's code or token. */
function granolaHost(address: string) {
  const url = new URL(address);
  return (
    url.protocol === "https:" &&
    (url.hostname === "granola.ai" || url.hostname.endsWith(".granola.ai"))
  );
}

async function getJson<T>(
  fetcher: typeof fetch,
  address: string,
  init: RequestInit,
  ctl: Ctl,
  schema: z.ZodType<T>
) {
  if (!granolaHost(address)) {
    throw new PortError(
      "connector.unsupported",
      "That is not Granola's sign-in."
    );
  }
  const response = await fetcher(address, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
  }).catch((cause: unknown) => {
    throw new PortError("connector.unreachable", "Granola did not answer.", {
      cause,
      retryable: true,
    });
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new PortError(
      "connector.status",
      `Granola answered ${String(response.status)}.`,
      {
        retryable: response.status === 429 || response.status >= 500,
      }
    );
  }
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Granola's answer did not parse."
    );
  }
  return parsed.data;
}

/** The MCP server's authorization server, found from its own metadata (RFC 9728, RFC 8414). */
export async function discoverGranolaAuth(fetcher: typeof fetch, ctl: Ctl) {
  const origin = new URL(granolaMcpEndpoint).origin;
  const resource = await getJson(
    fetcher,
    `${origin}/.well-known/oauth-protected-resource`,
    { headers: { accept: "application/json" } },
    ctl,
    resourceSchema
  );
  const issuer = resource.authorization_servers[0] ?? "";
  const server = await getJson(
    fetcher,
    `${new URL(issuer).origin}/.well-known/oauth-authorization-server`,
    { headers: { accept: "application/json" } },
    ctl,
    serverSchema
  );
  if (
    server.code_challenge_methods_supported !== undefined &&
    !server.code_challenge_methods_supported.includes("S256")
  ) {
    throw new PortError(
      "connector.unsupported",
      "Granola's sign-in has no PKCE."
    );
  }
  for (const address of [
    server.authorization_endpoint,
    server.token_endpoint,
    server.registration_endpoint,
  ]) {
    if (!granolaHost(address)) {
      throw new PortError(
        "connector.unsupported",
        "That is not Granola's sign-in."
      );
    }
  }
  return server;
}

/**
 * A public client for our one redirect URI (RFC 7591): PKCE, no secret. `clientName` is what
 * Granola shows on its consent page, from `product.name` in config, never spelt here.
 */
export async function registerGranolaClient(
  fetcher: typeof fetch,
  server: GranolaAuthServer,
  redirectUri: string,
  clientName: string,
  ctl: Ctl
) {
  const client = await getJson(
    fetcher,
    server.registration_endpoint,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
    ctl,
    clientSchema
  );
  return client.client_id;
}

/** Where the person goes to agree: our `state` and PKCE challenge, the MCP server as resource. */
export function granolaAuthorizeUrl(request: {
  readonly server: GranolaAuthServer;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly codeChallenge: string;
}) {
  const url = new URL(request.server.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    state: request.state,
    code_challenge: request.codeChallenge,
    code_challenge_method: "S256",
    resource: granolaMcpEndpoint,
  }).toString();
  return url.toString();
}

/** The callback's code for a bearer token, with the verifier that matches the challenge. */
export async function exchangeGranolaCode(
  fetcher: typeof fetch,
  request: {
    readonly server: GranolaAuthServer;
    readonly clientId: string;
    readonly redirectUri: string;
    readonly code: string;
    readonly codeVerifier: string;
  },
  ctl: Ctl
) {
  return getJson(
    fetcher,
    request.server.token_endpoint,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: request.code,
        redirect_uri: request.redirectUri,
        client_id: request.clientId,
        code_verifier: request.codeVerifier,
        resource: granolaMcpEndpoint,
      }).toString(),
    },
    ctl,
    tokenSchema
  );
}
