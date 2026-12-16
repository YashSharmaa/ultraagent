/**
 * Our MCP server's own small authorization server, the pure half (agent protocols, P3; decision
 * AGP3): OAuth 2.1 with PKCE (S256 only), public clients named by a Client ID Metadata Document
 * (the client's id is the https address of a JSON document saying its name and where it returns,
 * which MCP 2026-07-28 uses in place of dynamic registration), every token bound to our one
 * resource, `/mcp` (RFC 8707), and our issuer named on every return (RFC 9207). What is read from
 * a request, what a client's document must say, what our metadata says, and what the bearer
 * challenge says. Pure: the hashing, the store and the fetch are the callers'.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "../control-plane/types";
import type { PinnedEgress, ResolvedAddress } from "../ports/common";
import {
  isAddressLiteral,
  isPrivateName,
  isPublicAddress,
} from "../ports/mail-unsubscribe";
import { discoveryPaths, protocolPaths } from "./discovery";

/** The authorization server's paths, on the deployment's own origin. */
export const oauthPaths = {
  metadata: "/.well-known/oauth-authorization-server",
  authorize: "/oauth/authorize",
  /** The browser that started a sign-in waits here, signed in, for the person's yes in chat. */
  consent: "/oauth/consent",
  /** The yes itself: a page opened from the person's own chat, by a one-time link. */
  allow: "/oauth/allow",
  token: "/oauth/token",
  revoke: "/oauth/revoke",
  /** Dynamic Client Registration (RFC 7591), beside the metadata documents (AGR-s1-6). */
  register: "/oauth/register",
} as const;

/** The one scope: hand this person's assistant an errand and read how it is going. */
const mcpScope = "agent:invoke";

/** The resource every token is bound to: our MCP server's own address. */
export function mcpResourceOf(origin: string) {
  return `${origin}${protocolPaths.mcp}`;
}

/**
 * Our authorization server's metadata (RFC 8414), with our origin as its issuer. The registration
 * endpoint is named only where registration is on (AGR-s1-6), so a client never meets one that is
 * not there.
 */
export function authorizationServerMetadata(
  origin: string,
  options: { readonly registration: boolean } = { registration: false }
): JsonObject {
  const metadata: JsonObject = {
    issuer: origin,
    authorization_endpoint: `${origin}${oauthPaths.authorize}`,
    token_endpoint: `${origin}${oauthPaths.token}`,
    revocation_endpoint: `${origin}${oauthPaths.revoke}`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [mcpScope],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
  if (options.registration) {
    metadata.registration_endpoint = `${origin}${oauthPaths.register}`;
  }
  return metadata;
}

/** The bearer challenge on a refused MCP request (RFC 6750, RFC 9728 section 5.1). */
export function bearerChallenge(input: {
  readonly origin: string;
  readonly error?: "invalid_token" | undefined;
}) {
  const metadata = `${input.origin}${discoveryPaths.protectedResource}`;
  const error = input.error === undefined ? "" : `, error="${input.error}"`;
  return `Bearer resource_metadata="${metadata}", scope="${mcpScope}"${error}`;
}

/** RFC 7636's code verifier and S256 challenge: 43 to 128 unreserved characters. */
const pkceValue = /^[A-Za-z0-9._~-]{43,128}$/u;

const loopbackHosts: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "[::1]",
  "localhost",
]);

/**
 * A client id we read a document from: an https address with a path, no credentials, no
 * fragment, no dot segment, no address literal or private name, and short.
 */
export function clientIdAllowed(clientId: string) {
  if (clientId.length > 512) return false;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.href !== clientId) return false;
  if (url.username !== "" || url.password !== "" || url.hash !== "") {
    return false;
  }
  if (url.pathname === "/" || /\/\.\.?(?:\/|$)/u.test(url.pathname)) {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return !isAddressLiteral(host) && !isPrivateName(host);
}

/**
 * A return address a sign-in may go back to: https anywhere, or http on this device's own loopback
 * (a desktop client's), never with a fragment. Whether this client may use it is its document's.
 */
export function redirectUriAllowed(redirectUri: string) {
  if (redirectUri.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return false;
  }
  if (url.hash !== "" || url.username !== "" || url.password !== "") {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && loopbackHosts.has(url.hostname);
}

/** What an authorization request asks for, read from its query. */
interface AuthorizeRequest {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly state: string | undefined;
  readonly scope: string;
  readonly resource: string;
}

/**
 * An authorization request, read. `page`: the client or its return cannot be trusted, so the
 * browser is shown a page and sent nowhere. `redirect`: the client and its return can be named, and
 * once its document confirms the return the error goes back there. Otherwise the request.
 */
export type AuthorizeReading =
  | { readonly outcome: "page" }
  | {
      readonly outcome: "redirect";
      readonly clientId: string;
      readonly redirectUri: string;
      readonly state: string | undefined;
      readonly error:
        | "invalid_request"
        | "unsupported_response_type"
        | "invalid_scope"
        | "invalid_target";
    }
  | { readonly outcome: "request"; readonly request: AuthorizeRequest };

/**
 * One value a query names once: `null` for a repeated parameter, which is an invalid request,
 * and undefined for none.
 */
function single(query: URLSearchParams, name: string) {
  const all = query.getAll(name);
  if (all.length > 1) return null;
  return all[0];
}

/** A value a request named, once. */
function given(value: string | null | undefined): value is string {
  return value !== undefined && value !== null;
}

export function readAuthorizeRequest(
  query: URLSearchParams,
  origin: string
): AuthorizeReading {
  const clientId = single(query, "client_id");
  const redirectUri = single(query, "redirect_uri");
  if (
    !given(clientId) ||
    !given(redirectUri) ||
    !(clientIdAllowed(clientId) || isRegisteredClientId(clientId)) ||
    !redirectUriAllowed(redirectUri)
  ) {
    return { outcome: "page" };
  }
  const state = single(query, "state");
  if (state === null || (state !== undefined && state.length > 512)) {
    return { outcome: "page" };
  }
  const fail = (
    error: Extract<AuthorizeReading, { outcome: "redirect" }>["error"]
  ) => ({ outcome: "redirect", clientId, redirectUri, state, error }) as const;
  if (single(query, "response_type") !== "code") {
    return fail("unsupported_response_type");
  }
  const challenge = single(query, "code_challenge");
  if (
    !given(challenge) ||
    !pkceValue.test(challenge) ||
    single(query, "code_challenge_method") !== "S256"
  ) {
    return fail("invalid_request");
  }
  const scope = single(query, "scope");
  if (scope === null) return fail("invalid_request");
  const asked = (scope ?? "").split(" ").filter((part) => part !== "");
  if (asked.some((part) => part !== mcpScope)) return fail("invalid_scope");
  const resource = single(query, "resource");
  const ours = mcpResourceOf(origin);
  if (resource === null || (resource !== undefined && resource !== ours)) {
    return fail("invalid_target");
  }
  return {
    outcome: "request",
    request: {
      clientId,
      redirectUri,
      codeChallenge: challenge,
      state,
      scope: mcpScope,
      resource: ours,
    },
  };
}

/**
 * A client's own name for itself, as we show it: control characters, the marks that turn text
 * around and line separators removed, spaces folded, cut to 60 characters.
 */
function cleanedName(name: string) {
  return name
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 60)
    .trim();
}

const clientDocumentSchema = z
  .object({
    client_id: z.string(),
    redirect_uris: z.array(z.string()).min(1).max(20),
    client_name: z.string().optional(),
    token_endpoint_auth_method: z.string().optional(),
  })
  .loose();

/** What a client's document says that we show: its own name for itself, and where it lives. */
export interface ClientNaming {
  /** Its own words, cleaned and cut: never trusted, always shown beside its host. */
  readonly name: string;
  /** The host of its id, which nobody but its owner can serve a document from. */
  readonly host: string;
}

/**
 * Whether a client's document lets this sign-in go on: it names itself by the id it was read
 * from, lists the return exactly, and signs in as a public client (PKCE, no secret). Its name is
 * cut to 60 characters and stripped of control and direction marks.
 */
export function readClientDocument(
  document: JsonValue,
  clientId: string,
  redirectUri: string
): ClientNaming | undefined {
  const parsed = clientDocumentSchema.safeParse(document);
  if (!parsed.success) return undefined;
  const { data } = parsed;
  if (data.client_id !== clientId) return undefined;
  if (!data.redirect_uris.includes(redirectUri)) return undefined;
  if (
    data.token_endpoint_auth_method !== undefined &&
    data.token_endpoint_auth_method !== "none"
  ) {
    return undefined;
  }
  const host = new URL(clientId).hostname.toLowerCase();
  const name = cleanedName(data.client_name ?? "");
  return { name: name === "" ? host : name, host };
}

// Dynamic Client Registration (RFC 7591; AGR-s1-6) ---------------------------------------------------

/**
 * The id we hand a client that registers: never an https address, so it is never read as a metadata
 * document's, and 32 random bytes, so nobody guesses another's.
 */
const registeredClientIdPattern = /^dcr-[A-Za-z0-9_-]{43}$/u;

export function isRegisteredClientId(clientId: string) {
  return registeredClientIdPattern.test(clientId);
}

/** What a registered client is, as we keep it: its own name for itself and its returns. */
export interface RegisteredClient {
  readonly clientName: string;
  readonly redirectUris: readonly string[];
}

/** RFC 7591's errors, section 3.2.2, by what was wrong. */
export type RegistrationError =
  | "invalid_redirect_uri"
  | "invalid_client_metadata";

const grantsWeIssue: ReadonlySet<string> = new Set([
  "authorization_code",
  "refresh_token",
]);

/** A registration refused, with RFC 7591's error and our own words. */
const refusedRegistration = (error: RegistrationError, description: string) =>
  ({ ok: false, error, description }) as const;

const registrationSchema = z
  .object({
    redirect_uris: z.array(z.string()).min(1),
    client_name: z.string().max(200).optional(),
    token_endpoint_auth_method: z.string().optional(),
    grant_types: z.array(z.string()).min(1).max(5).optional(),
    response_types: z.array(z.string()).min(1).max(5).optional(),
    scope: z.string().max(200).optional(),
  })
  .loose();

/**
 * A registration request (RFC 7591 section 2), read, failing closed: a public client only (no
 * secret, `none` at the token endpoint), the code grant with PKCE and refresh alone, our one scope,
 * and every return one a sign-in may go back to (https, or http on this device's loopback), at most
 * `maxRedirects` of them. Anything else it names, a logo, a policy page or a key set, is not kept,
 * and so is never shown or fetched.
 */
export function readRegistrationRequest(
  body: JsonValue,
  maxRedirects: number
):
  | { readonly ok: true; readonly client: RegisteredClient }
  | {
      readonly ok: false;
      readonly error: RegistrationError;
      readonly description: string;
    } {
  const refuse = refusedRegistration;
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    return refuse(
      "invalid_client_metadata",
      "The request must be a JSON object naming redirect_uris."
    );
  }
  const { data } = parsed;
  const redirects = [...new Set(data.redirect_uris)];
  if (
    redirects.length > maxRedirects ||
    !redirects.every((uri) => redirectUriAllowed(uri))
  ) {
    return refuse(
      "invalid_redirect_uri",
      `Each redirect URI must be https, or http on loopback, with no fragment; at most ${String(maxRedirects)}.`
    );
  }
  if (
    data.token_endpoint_auth_method !== undefined &&
    data.token_endpoint_auth_method !== "none"
  ) {
    return refuse(
      "invalid_client_metadata",
      "Only public clients register here: token_endpoint_auth_method none, with PKCE."
    );
  }
  const grants = data.grant_types ?? ["authorization_code"];
  if (
    !grants.includes("authorization_code") ||
    grants.some((grant) => !grantsWeIssue.has(grant))
  ) {
    return refuse(
      "invalid_client_metadata",
      "Only the authorization_code and refresh_token grants are issued."
    );
  }
  if (data.response_types?.some((type) => type !== "code") === true) {
    return refuse(
      "invalid_client_metadata",
      "Only the code response type is issued."
    );
  }
  if (
    data.scope?.split(" ").some((part) => part !== "" && part !== mcpScope) ===
    true
  ) {
    return refuse("invalid_client_metadata", `The only scope is ${mcpScope}.`);
  }
  return {
    ok: true,
    client: {
      clientName: cleanedName(data.client_name ?? ""),
      redirectUris: redirects,
    },
  };
}

/** The registration's answer (RFC 7591 section 3.2.1): what was kept, and no secret. */
export function registrationAnswer(input: {
  readonly clientId: string;
  readonly issuedAt: Date;
  readonly client: RegisteredClient;
}): JsonObject {
  const answer: JsonObject = {
    client_id: input.clientId,
    client_id_issued_at: Math.floor(input.issuedAt.getTime() / 1000),
    redirect_uris: [...input.client.redirectUris],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: mcpScope,
  };
  // A client that gave no name is shown by its return's host, and is told of no name.
  if (input.client.clientName !== "") {
    answer.client_name = input.client.clientName;
  }
  return answer;
}

/**
 * Whether a registered client's sign-in may go on to this return: only one it registered, exactly.
 * It has no document on a host of its own, so it is shown by its return's host, which is where the
 * code goes, beside the name it gave itself.
 */
export function registeredClientNaming(
  client: RegisteredClient,
  redirectUri: string
): ClientNaming | undefined {
  if (!client.redirectUris.includes(redirectUri)) return undefined;
  if (!redirectUriAllowed(redirectUri)) return undefined;
  const host = new URL(redirectUri).hostname.toLowerCase();
  return { name: client.clientName === "" ? host : client.clientName, host };
}

/** A redirect back to the client's return, its own query kept, our issuer named (RFC 9207). */
export function returnAddress(
  redirectUri: string,
  params: Readonly<Record<string, string | undefined>>
) {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  return url.toString();
}

/** A token request, read from its form body (RFC 6749 section 4.1.3 and 6). */
export type TokenRequest =
  | {
      readonly grant: "authorization_code";
      readonly code: string;
      readonly redirectUri: string;
      readonly clientId: string;
      readonly verifier: string;
      readonly resource: string | undefined;
    }
  | {
      readonly grant: "refresh_token";
      readonly refreshToken: string;
      readonly clientId: string;
      readonly resource: string | undefined;
    }
  | {
      readonly error: "invalid_request" | "unsupported_grant_type";
    };

export function readTokenRequest(form: URLSearchParams): TokenRequest {
  const grant = single(form, "grant_type");
  const clientId = single(form, "client_id");
  const resource = single(form, "resource");
  if (!given(clientId) || resource === null) {
    return { error: "invalid_request" };
  }
  if (grant === "authorization_code") {
    const code = single(form, "code");
    const redirectUri = single(form, "redirect_uri");
    const verifier = single(form, "code_verifier");
    if (
      !given(code) ||
      !given(redirectUri) ||
      !given(verifier) ||
      !pkceValue.test(verifier)
    ) {
      return { error: "invalid_request" };
    }
    return {
      grant,
      code,
      redirectUri,
      clientId,
      verifier,
      resource,
    };
  }
  if (grant === "refresh_token") {
    const refreshToken = single(form, "refresh_token");
    if (!given(refreshToken)) return { error: "invalid_request" };
    return { grant, refreshToken, clientId, resource };
  }
  return { error: "unsupported_grant_type" };
}

/** Why a client's document could not be read, as a closed code. */
export type ClientDocumentFailure =
  | "refused"
  | "unreachable"
  | "status"
  | "too_large"
  | "not_json";

/** The one way the read names itself. */
const documentAgent = "ClientMetadataReader/1.0";

/** A body read whole, or nothing once it passes `maxBytes`, which stops the read there. */
async function bodyWithin(response: Response, maxBytes: number) {
  if (!response.body) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const value of response.body) {
    size += value.byteLength;
    if (size > maxBytes) return undefined;
    parts.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole;
}

/**
 * A client's metadata document, read from its id through the deployment's pinned egress: a name
 * that resolves to public addresses only, connected to the address checked, no redirect followed,
 * no cookie, at most `maxBytes` and `timeoutMs`. Without a pinned egress nothing is read.
 */
export async function fetchClientDocument(
  egress: PinnedEgress | undefined,
  clientId: string,
  limits: { readonly maxBytes: number; readonly timeoutMs: number },
  signal: AbortSignal
): Promise<
  | { readonly ok: true; readonly document: JsonValue }
  | { readonly ok: false; readonly reason: ClientDocumentFailure }
> {
  if (!egress || !clientIdAllowed(clientId)) {
    return { ok: false, reason: "refused" };
  }
  const url = new URL(clientId);
  const host = url.hostname.replace(/\.+$/u, "").toLowerCase();
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await egress.resolve(host);
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  const [first] = addresses;
  if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
    return { ok: false, reason: "refused" };
  }
  const within = AbortSignal.any([
    signal,
    AbortSignal.timeout(limits.timeoutMs),
  ]);
  let response: Response;
  try {
    response = await egress.fetch(
      url,
      {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        headers: { accept: "application/json", "user-agent": documentAgent },
        signal: within,
      },
      first
    );
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "status" };
  }
  let bytes: Uint8Array | undefined;
  try {
    bytes = await bodyWithin(response, limits.maxBytes);
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (bytes === undefined) return { ok: false, reason: "too_large" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, document: z.json().parse(JSON.parse(text)) };
  } catch {
    return { ok: false, reason: "not_json" };
  }
}
