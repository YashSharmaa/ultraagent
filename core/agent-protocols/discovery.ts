/**
 * What another agent or an MCP client reads about us before anything else (agent protocols, P2;
 * decisions AGP1, AGP2): our A2A agent card, signed with a JWS over its JCS form (A2A 1.0, section
 * 8.4), the key set that signature names, the OAuth protected-resource metadata of our MCP server
 * (RFC 9728) and the client metadata document our MCP client signs in with (Client ID Metadata
 * Documents, which MCP 2026-07-28 uses in place of dynamic registration). Each is public and about
 * nobody, and each names our product and its skills only, never a vendor (CMB4). Pure: the signing
 * itself is the composition root's, with the key the env module holds.
 */
import type { JsonObject } from "../control-plane/types";
import { canonicalJson } from "./jcs";

/** The paths these documents are served at, on the deployment's own origin. */
export const discoveryPaths = {
  agentCard: "/.well-known/agent-card.json",
  jwks: "/.well-known/jwks.json",
  protectedResource: "/.well-known/oauth-protected-resource/mcp",
  clientMetadata: "/oauth/client.json",
} as const;

/** Where the inbound protocols answer: the MCP server (P3) and A2A's HTTP+JSON binding (P4). */
export const protocolPaths = {
  mcp: "/mcp",
  a2a: "/a2a/v1",
  /** The one return of our MCP client's sign-in, at any server (AGB-p1-p2-2). */
  mcpSignInReturn: "/connect/mcp/callback",
} as const;

/** What another agent may ask one of our people for (design section 4). Words of ours alone. */
const skills: readonly JsonObject[] = [
  {
    id: "request-meeting",
    name: "Request a meeting",
    description:
      "Propose times to meet one of our people. They see the request in their own chat and choose.",
    tags: ["scheduling", "meetings"],
    examples: ["Could we find 30 minutes on Thursday afternoon?"],
  },
  {
    id: "send-offer",
    name: "Send an offer",
    description:
      "Send one of our people a quote, a booking or an order update. Nothing is accepted without their own yes.",
    tags: ["offers", "bookings", "orders"],
    examples: ["Here is the quote for the repair you asked about."],
  },
  {
    id: "ask-availability",
    name: "Ask availability",
    description:
      "Ask whether one of our people is free at a time. They see the question in their own chat, and nothing is answered without their yes.",
    tags: ["scheduling", "availability"],
    examples: ["Is there time free on Monday morning?"],
  },
];

/**
 * The agent card, without its signatures. A2A 1.0's own fields, with A2A 0.3's `protocolVersion`,
 * `url` and `preferredTransport` beside them so a 0.3 client finds the same endpoint. No field holds
 * a protocol default (`false`, an empty list), since A2A leaves those out of the signed form.
 */
export function agentCard(input: {
  readonly product: string;
  readonly origin: string;
  readonly version: string;
}): JsonObject {
  const endpoint = `${input.origin}${protocolPaths.a2a}`;
  return {
    name: input.product,
    description: `${input.product} is a personal assistant people message in their own chat apps. Another agent can ask one of its people for a meeting, send them an offer, or ask when they are free, at the address that person turned on and gave it, ${endpoint}/u/<handle>, which is this endpoint's base for them. Every request reaches the person in their own chat, and nothing is done without their yes.`,
    supportedInterfaces: [
      { url: endpoint, protocolBinding: "HTTP+JSON", protocolVersion: "1.0" },
      { url: endpoint, protocolBinding: "HTTP+JSON", protocolVersion: "0.3" },
    ],
    provider: { organization: input.product, url: input.origin },
    version: input.version,
    capabilities: {},
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: [...skills],
    // How a calling agent signs in (A2A 1.0's `securitySchemes`, AGB-p4-p5-2): a JWT it signs
    // itself, its key in its own origin's key set. No list of scopes, so the requirement names the
    // scheme with nothing beneath it.
    securitySchemes: {
      agentJwt: {
        httpAuthSecurityScheme: {
          scheme: "Bearer",
          bearerFormat: "JWT",
          description:
            "A JWT the calling agent signs with EdDSA (Ed25519): iss its own https origin, its key in that origin's /.well-known/jwks.json named by jku and kid, aud the person's address it calls, exp at most 5 minutes after iat, and a jti used once.",
        },
      },
    },
    securityRequirements: [{ schemes: { agentJwt: {} } }],
    protocolVersion: "0.3.0",
    url: endpoint,
    preferredTransport: "HTTP+JSON",
  };
}

/** One six-bit value in RFC 4648's URL-safe alphabet: A to Z, a to z, 0 to 9, then "-" and "_". */
function base64urlDigit(value: number) {
  if (value < 26) return String.fromCodePoint(65 + value);
  if (value < 52) return String.fromCodePoint(97 + value - 26);
  if (value < 62) return String(value - 52);
  return value === 62 ? "-" : "_";
}

/** Bytes in base64url with no padding (RFC 7515, section 2). */
export function base64url(bytes: Uint8Array): string {
  let out = "";
  for (let at = 0; at < bytes.length; at += 3) {
    const a = bytes[at] ?? 0;
    const b = bytes[at + 1] ?? 0;
    const c = bytes[at + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    const chars = Math.min(4, Math.ceil(((bytes.length - at) * 8) / 6));
    for (let index = 0; index < chars; index += 1) {
      out += base64urlDigit((triple >> (18 - 6 * index)) & 63);
    }
  }
  return out;
}

/** The JWS protected header of the card's signature: EdDSA, the key's id and our key set. */
export function cardSignatureHeader(input: {
  readonly origin: string;
  readonly kid: string;
}): JsonObject {
  return {
    alg: "EdDSA",
    typ: "JOSE",
    kid: input.kid,
    jku: `${input.origin}${discoveryPaths.jwks}`,
  };
}

/**
 * What the card's signature signs (A2A 1.0, section 8.4.2): BASE64URL(protected) '.'
 * BASE64URL(JCS(card)), with `signatures` itself left out of the card. `protectedPart` is the
 * header's own base64url, as it goes into the signature object.
 */
export function cardSigningInput(card: JsonObject, header: JsonObject) {
  const { signatures: _left, ...signed } = card;
  const encoder = new TextEncoder();
  const protectedPart = base64url(encoder.encode(canonicalJson(header)));
  const payload = base64url(encoder.encode(canonicalJson(signed)));
  return {
    protectedPart,
    bytes: encoder.encode(`${protectedPart}.${payload}`),
  };
}

/** The card with its one signature, as served. */
export function signedAgentCard(
  card: JsonObject,
  protectedPart: string,
  signature: Uint8Array
): JsonObject {
  return {
    ...card,
    signatures: [{ protected: protectedPart, signature: base64url(signature) }],
  };
}

/** Our key set (RFC 7517): the card's one public key, and nothing else. */
export function keySet(publicJwk: {
  readonly kty: string;
  readonly crv: string;
  readonly x: string;
  readonly kid: string;
}): JsonObject {
  return {
    keys: [
      {
        kty: publicJwk.kty,
        crv: publicJwk.crv,
        x: publicJwk.x,
        kid: publicJwk.kid,
        alg: "EdDSA",
        use: "sig",
      },
    ],
  };
}

/** The MCP server's protected-resource metadata (RFC 9728), its audience bound to `/mcp`. */
export function protectedResourceMetadata(input: {
  readonly product: string;
  readonly origin: string;
}): JsonObject {
  return {
    resource: `${input.origin}${protocolPaths.mcp}`,
    authorization_servers: [input.origin],
    bearer_methods_supported: ["header"],
    scopes_supported: ["agent:invoke"],
    resource_name: input.product,
  };
}

/**
 * Our MCP client's metadata document: its URL is its client id, a public client (PKCE, no secret)
 * that returns to one fixed address on our own origin, with no other redirect.
 */
export function clientMetadataDocument(input: {
  readonly product: string;
  readonly origin: string;
}): JsonObject {
  return {
    client_id: `${input.origin}${discoveryPaths.clientMetadata}`,
    client_name: input.product,
    client_uri: input.origin,
    redirect_uris: [`${input.origin}${protocolPaths.mcpSignInReturn}`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}
