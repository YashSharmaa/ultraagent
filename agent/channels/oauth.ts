/**
 * Our MCP server's own small authorization server (agent protocols, P3; decisions AGP3, AGB-p3-2,
 * AGB-p3-3). A person's own MCP client signs in as them:
 *
 * - `GET /.well-known/oauth-authorization-server`: our metadata (RFC 8414), public and about nobody.
 * - `GET /oauth/authorize`: the client's request, read (PKCE S256 only, our one scope, our one
 *   resource), its Client ID Metadata Document read from its id through the pinned egress, and its
 *   return checked against that document. Kept for this browser (its own cookie), then on.
 * - `GET /oauth/consent`: this browser, signed in through `/account/signin` (the number and the code
 *   sent to their chat), takes the request. Their chat is sent the app by its own name and host and
 *   a one-time link; this page reloads itself until the answer is in, then goes back to the app
 *   with a one-minute code, or with `access_denied`, and our issuer named (RFC 9207).
 * - `GET /oauth/allow/<token>`: the page their chat's link opens, code-written, with Allow and
 *   Don't allow. `POST /oauth/allow` takes the answer, once, from our own page only.
 * - `POST /oauth/token`: a code for a token pair, or a refresh token for a new one (RFC 6749,
 *   RFC 7636), each bound to `/mcp` (RFC 8707). `POST /oauth/revoke` (RFC 7009).
 * - `POST /oauth/register`: Dynamic Client Registration (RFC 7591), beside the metadata documents,
 *   for a client that registers instead (Gemini's), under its own `mcpClientRegistration` switch,
 *   rate limited and failing closed; a registered client signs in through the same pages, and only
 *   a person registration is on for (AGR-s1-6).
 *
 * Nothing here logs a token, a code, a link or anything a form sent. Each page is under the gate's
 * `mcpServer` switch for the signed-in person's market; the metadata under `agentDiscovery`.
 */
import { defineChannel, GET, OPTIONS, POST } from "eve/channels";
import { z } from "zod";
import { productionComposition, readClientDocument } from "@compose/production";
import { agentAppsCopy } from "@config/copy";
import { agentProtocols } from "@config/settings";
import {
  authorizationServerMetadata,
  isRegisteredClientId,
  oauthPaths,
  readAuthorizeRequest,
  readClientDocument as clientNamingOf,
  readRegistrationRequest,
  readTokenRequest,
  registeredClientNaming,
  registrationAnswer,
  returnAddress,
} from "@core/agent-protocols/oauth";
import type { ClientNaming } from "@core/agent-protocols/oauth";
import { featureOnIn } from "@core/control-plane/decide";
import { errorTagOf } from "@core/telemetry/sanitize";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  answerConsent,
  authorizationOf,
  bindAuthorization,
  consentOf,
  exchangeCode,
  finishAuthorization,
  openAuthorization,
  refreshGrant,
  registerClient,
  registeredClientOf,
  revokeByToken,
  tokenRequestOwner,
} from "@db/services/oauth-grants";
import { latestDirectConversationOf } from "@db/services/proactive-help";
import { takeRequestSlot } from "@db/services/request-windows";
import { publicOrigin } from "@shared/environment/origin";
import { sourceOf } from "@shared/identity/request-source";
import { webPersonOf } from "@agent/lib/account/web";
import {
  allowScreen,
  endScreen,
  waitForChatScreen,
  words,
} from "@agent/lib/account/pages";
import {
  oauthLifetimes,
  registrationFeature,
  registrationServedIn,
  servedIn,
  servedPersonOf,
} from "@agent/lib/mcp/served";
import { deliverWorkResult } from "@agent/lib/messaging/proactive";
import { logFailure } from "@agent/lib/messaging/trace";

const { mcpServer } = agentProtocols;

/**
 * The browser's own sign-in for an app: on every path, since the account's sign-in reads its name
 * to come back here (`agent/channels/account.ts`).
 */
const requestCookie = "oauth_request";

const noStore = { "cache-control": "no-store", pragma: "no-cache" };

const notFound = () => new Response(null, { status: 404, headers: noStore });

/** The origin to serve as, where the switch is on in some market; nothing where it is off. */
async function servingOrigin(
  feature: "agentDiscovery" | "mcpServer" | typeof registrationFeature
) {
  try {
    const { plane } = await productionComposition.source.effective();
    const on = Object.keys(plane.markets).some((market) =>
      featureOnIn(plane, market, feature)
    );
    return on ? publicOrigin() : undefined;
  } catch (cause) {
    console.error(`[oauth] could not read the plane: ${errorTagOf(cause)}`);
    return undefined;
  }
}

function secureFlag(origin: string) {
  return origin.startsWith("https:") ? "; Secure" : "";
}

function requestCookieOf(token: string, maxAge: number, origin: string) {
  return `${requestCookie}=${token}; Path=/; Max-Age=${String(maxAge)}; HttpOnly; SameSite=Lax${secureFlag(origin)}`;
}

function cookieOf(request: Request, name: string) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

function seeOther(location: string, headers = new Headers()) {
  headers.set("location", location);
  headers.set("cache-control", "no-store");
  headers.set("referrer-policy", "no-referrer");
  return new Response(null, { status: 303, headers });
}

async function allowed(door: keyof typeof mcpServer.limits, request: Request) {
  return takeRequestSlot(db, {
    ...mcpServer.limits[door],
    door: `oauth_${door}`,
    source: sourceOf(request, `oauth_${door}`),
    now: Date.now(),
  }).catch(() => false);
}

/** A page that ends here, sending the browser nowhere it did not choose. */
function stop(body: string, status = 400, headers?: Headers) {
  return endScreen({
    title: agentAppsCopy.badRequestTitle,
    heading: agentAppsCopy.badRequestHeading,
    body: words(body),
    link: { href: "/account", label: agentAppsCopy.backToAccount },
    status,
    headers,
  });
}

const gone = (headers?: Headers) =>
  endScreen({
    title: agentAppsCopy.goneTitle,
    heading: agentAppsCopy.goneHeading,
    body: words(agentAppsCopy.goneBody),
    link: { href: "/account", label: agentAppsCopy.backToAccount },
    status: 410,
    headers,
  });

const busy = () =>
  new Response(null, {
    status: 429,
    headers: { ...noStore, "retry-after": "60" },
  });

// The client's request ---------------------------------------------------------------------------

/**
 * Who the client is and whether this return is one of its own: a client that registered, from our
 * record of it, only while registration is on (AGR-s1-6); any other, from the metadata document at
 * its id. Nothing where neither says so.
 */
async function namingOf(
  clientId: string,
  redirectUri: string,
  signal: AbortSignal
): Promise<ClientNaming | undefined> {
  if (isRegisteredClientId(clientId)) {
    if ((await servingOrigin(registrationFeature)) === undefined) {
      return undefined;
    }
    const client = await registeredClientOf(db, clientId, new Date());
    return client ? registeredClientNaming(client, redirectUri) : undefined;
  }
  const document = await readClientDocument(
    clientId,
    {
      maxBytes: mcpServer.clientDocumentBytes,
      timeoutMs: mcpServer.clientDocumentReadMs,
    },
    signal
  );
  return document.ok
    ? clientNamingOf(document.document, clientId, redirectUri)
    : undefined;
}

async function authorize(request: Request) {
  const origin = await servingOrigin("mcpServer");
  if (origin === undefined) return notFound();
  if (!(await allowed("authorize", request))) return busy();
  const reading = readAuthorizeRequest(
    new URL(request.url).searchParams,
    origin
  );
  if (reading.outcome === "page") return stop(agentAppsCopy.badRequestBody);
  const { clientId, redirectUri } =
    reading.outcome === "request" ? reading.request : reading;
  const naming = await namingOf(clientId, redirectUri, request.signal);
  // Until its own document lists the return, nothing goes back there, an error included.
  if (naming === undefined) return stop(agentAppsCopy.badRequestBody);
  if (reading.outcome === "redirect") {
    return seeOther(
      returnAddress(redirectUri, {
        error: reading.error,
        state: reading.state,
        iss: origin,
      })
    );
  }
  const opened = await openAuthorization(db, {
    ...reading.request,
    clientName: naming.name,
    clientHost: naming.host,
    issuer: origin,
    now: new Date(),
    lifetimes: oauthLifetimes,
    replacing: cookieOf(request, requestCookie),
  });
  const headers = new Headers();
  headers.append(
    "set-cookie",
    requestCookieOf(opened.token, opened.minutes * 60, origin)
  );
  return seeOther(oauthPaths.consent, headers);
}

// This browser, signed in, waiting for the yes in chat ---------------------------------------------

/**
 * Their chat is sent the request, by the app's host, and the one link to answer it. Never the name
 * the app gives itself: a model reads the chat, and any app that registers writes that name. The
 * link rides under the words as a link of ours (a button where the channel draws one, else their
 * last line, MW3), so the reply's shape (FRS1) can never cut it off (AGB-gate-1).
 */
async function askInChat(input: {
  readonly userId: string;
  readonly host: string;
  readonly link: string;
  readonly key: string;
}) {
  const conversationId = await latestDirectConversationOf(db, input.userId);
  if (conversationId === undefined) return;
  const { plane } = await productionComposition.source.effective();
  const text = fillName(plane, agentAppsCopy.chatAsk).replaceAll(
    "{{host}}",
    input.host
  );
  await deliverWorkResult({
    conversationId,
    key: input.key,
    text,
    requestedAt: Date.now(),
    link: { label: agentAppsCopy.chatAskLink, url: input.link },
  });
}

async function consentPage(request: Request) {
  const origin = await servingOrigin("mcpServer");
  if (origin === undefined) return notFound();
  const token = cookieOf(request, requestCookie) ?? "";
  const now = new Date();
  const waiting = await authorizationOf(db, token, now);
  const clear = new Headers();
  clear.append("set-cookie", requestCookieOf("", 0, origin));
  if (!waiting) return gone(clear);
  const values = { client: waiting.clientName, host: waiting.clientHost };
  const person = await webPersonOf(request.headers);
  if (!person) {
    return endScreen({
      title: agentAppsCopy.signInFirstTitle,
      heading: agentAppsCopy.signInFirstHeading,
      body: words(agentAppsCopy.signInFirstBody, values),
      link: { href: "/account/signin", label: agentAppsCopy.signInFirst },
    });
  }
  if (!(await servedIn(person.market, person.subjectHash))) {
    return stop(agentAppsCopy.notHereBody, 403, clear);
  }
  // A client that registered itself signs in only those registration is on for, as them: at
  // `internal` first (AGR-s1-6).
  if (
    isRegisteredClientId(waiting.clientId) &&
    !(await registrationServedIn(person.market, person.subjectHash))
  ) {
    return stop(agentAppsCopy.notHereBody, 403, clear);
  }
  const bound = await bindAuthorization(db, {
    token,
    userId: person.userId,
    now,
  });
  if (bound.outcome === "gone") return gone(clear);
  if (bound.outcome === "someone_else") {
    return stop(agentAppsCopy.someoneElseBody, 403, clear);
  }
  if (bound.outcome === "link") {
    // Not waited for: the page says the same whether or not the chat could be reached.
    void askInChat({
      userId: person.userId,
      host: waiting.clientHost,
      link: `${origin}${oauthPaths.allow}/${bound.consentToken}`,
      key: `mcp-consent:${person.sessionId}:${String(now.getTime())}`,
    }).catch((cause: unknown) => {
      logFailure("mcp consent ask", cause);
    });
  }
  const done = await finishAuthorization(db, {
    token,
    userId: person.userId,
    now,
    lifetimes: oauthLifetimes,
  });
  if (done.outcome === "gone") return gone(clear);
  if (done.outcome === "waiting") return waitForChatScreen(values);
  return seeOther(
    returnAddress(done.redirectUri, {
      ...(done.outcome === "allowed"
        ? { code: done.code }
        : { error: "access_denied" }),
      state: done.state ?? undefined,
      iss: done.issuer,
    }),
    clear
  );
}

// The yes, from their own chat's link -------------------------------------------------------------

async function showAllow(token: string) {
  if ((await servingOrigin("mcpServer")) === undefined) return notFound();
  const asked = await consentOf(db, token, new Date());
  if (!asked) return gone();
  return allowScreen({
    client: asked.clientName,
    host: asked.clientHost,
    token,
  });
}

/** Only our own page may post an answer (the account's rule, FCO6). */
function fromOurPage(request: Request, origin: string) {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return false;
  const from = request.headers.get("origin");
  if (from === null) return site === "same-origin";
  return from === origin;
}

async function formOf(request: Request, cap = 4096) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return undefined;
  const text = await request.text().catch(() => "");
  if (text.length > cap) return undefined;
  return new URLSearchParams(text);
}

async function answer(request: Request) {
  const origin = await servingOrigin("mcpServer");
  if (origin === undefined) return notFound();
  if (!fromOurPage(request, origin)) {
    return new Response(null, { status: 403, headers: noStore });
  }
  const form = await formOf(request);
  const token = form?.get("token") ?? "";
  const said = form?.get("answer");
  if (said !== "allow" && said !== "decline") return gone();
  const now = new Date();
  const asked = await consentOf(db, token, now);
  // A yes is taken only while the app may still be served to them, asked again now: the switch
  // may have gone off since the consent page (AGR-s1-9). A no is always taken.
  if (
    said === "allow" &&
    asked !== undefined &&
    (await servedPersonOf(asked.userId, asked.clientId, now)) === undefined
  ) {
    return stop(agentAppsCopy.notHereBody, 403);
  }
  const taken = await answerConsent(db, {
    consentToken: token,
    allow: said === "allow",
    now,
  });
  if (!taken || !asked) return gone();
  const values = { client: asked.clientName };
  return endScreen({
    title:
      said === "allow"
        ? agentAppsCopy.allowedHeading
        : agentAppsCopy.declinedHeading,
    heading:
      said === "allow"
        ? agentAppsCopy.allowedHeading
        : agentAppsCopy.declinedHeading,
    body: words(
      said === "allow" ? agentAppsCopy.allowedBody : agentAppsCopy.declinedBody,
      values
    ),
    link: { href: "/account", label: agentAppsCopy.backToAccount },
  });
}

// Tokens ---------------------------------------------------------------------------------------------

/** The token endpoints answer any origin (a client may run in a browser), and carry no cookie. */
const tokenHeaders = {
  ...noStore,
  "access-control-allow-origin": "*",
};

function tokenError(error: string, status = 400) {
  return Response.json({ error }, { status, headers: tokenHeaders });
}

async function tokenEndpoint(request: Request) {
  const origin = await servingOrigin("mcpServer");
  if (origin === undefined) return notFound();
  if (!(await allowed("token", request))) {
    return tokenError("slow_down", 429);
  }
  const form = await formOf(request, 8192);
  if (!form) return tokenError("invalid_request");
  const asked = readTokenRequest(form);
  if ("error" in asked) return tokenError(asked.error);
  const now = new Date();
  // Whose it is, first: nothing is issued to an app its person is no longer served, a client that
  // registered itself included once registration is off for them or its record has ended
  // (AGR-s1-9). A refresh token turned in twice still goes on, so its grant ends.
  const owner = await tokenRequestOwner(
    db,
    asked.grant === "authorization_code"
      ? { code: asked.code, now }
      : { refreshToken: asked.refreshToken, now }
  );
  if (
    owner !== undefined &&
    !owner.spent &&
    (await servedPersonOf(owner.userId, owner.clientId, now)) === undefined
  ) {
    return tokenError("invalid_grant");
  }
  const result =
    asked.grant === "authorization_code"
      ? await exchangeCode(db, {
          code: asked.code,
          clientId: asked.clientId,
          redirectUri: asked.redirectUri,
          verifier: asked.verifier,
          resource: asked.resource,
          issuer: origin,
          now,
          lifetimes: oauthLifetimes,
          grantsPerPerson: mcpServer.grantsPerPerson,
        })
      : await refreshGrant(db, {
          refreshToken: asked.refreshToken,
          clientId: asked.clientId,
          resource: asked.resource,
          now,
          lifetimes: oauthLifetimes,
        });
  if (result.outcome === "too_many") return tokenError("access_denied");
  if (result.outcome === "invalid_grant") return tokenError("invalid_grant");
  return Response.json(result.tokens, { headers: tokenHeaders });
}

async function revoke(request: Request) {
  const origin = await servingOrigin("mcpServer");
  if (origin === undefined) return notFound();
  if (!(await allowed("token", request))) {
    return tokenError("slow_down", 429);
  }
  const form = await formOf(request, 4096);
  const given = form?.get("token") ?? null;
  const clientId = form?.get("client_id") ?? null;
  if (given === null || clientId === null) {
    return tokenError("invalid_request");
  }
  await revokeByToken(db, { token: given, clientId, now: new Date() });
  // The same answer whether or not it was ours (RFC 7009 section 2.2).
  return new Response(null, { status: 200, headers: tokenHeaders });
}

// Dynamic Client Registration (RFC 7591; AGR-s1-6) ------------------------------------------------

/** A JSON body, at most `cap` bytes, or why not. */
async function jsonOf(request: Request, cap: number) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) return undefined;
  const text = await request.text().catch(() => "");
  if (new TextEncoder().encode(text).byteLength > cap) return undefined;
  try {
    const parsed = z.json().safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function registrationError(error: string, description: string, status = 400) {
  return Response.json(
    { error, error_description: description },
    { status, headers: tokenHeaders }
  );
}

/**
 * `POST /oauth/register`: a public client registers itself, about nobody, where both switches are
 * on somewhere; it fails closed on anything it cannot read, past its rate, or once the live record
 * is full. Its id signs a person in only through `/account/signin` and their yes in their own chat,
 * and only a person registration is on for.
 */
async function register(request: Request) {
  const origin = await servingOrigin("mcpServer");
  if (
    origin === undefined ||
    (await servingOrigin(registrationFeature)) === undefined
  ) {
    return notFound();
  }
  if (!(await allowed("register", request))) {
    return registrationError(
      "slow_down",
      "Too many registrations from here. Try again later.",
      429
    );
  }
  const body = await jsonOf(request, mcpServer.registrationBytes);
  if (body === undefined) {
    return registrationError(
      "invalid_client_metadata",
      "Send the client's metadata as JSON."
    );
  }
  const read = readRegistrationRequest(body, mcpServer.registeredRedirects);
  if (!read.ok) return registrationError(read.error, read.description);
  const now = new Date();
  const clientId = await registerClient(db, {
    ...read.client,
    now,
    days: mcpServer.registeredClientDays,
    most: mcpServer.registeredClientsLive,
  });
  if (clientId === "full") {
    return registrationError(
      "temporarily_unavailable",
      "Registration is not taking new clients just now.",
      503
    );
  }
  return Response.json(
    registrationAnswer({ clientId, issuedAt: now, client: read.client }),
    { status: 201, headers: tokenHeaders }
  );
}

const preflight = () =>
  new Response(null, {
    status: 204,
    headers: {
      ...tokenHeaders,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "600",
    },
  });

async function metadata() {
  const origin = await servingOrigin("agentDiscovery");
  if (
    origin === undefined ||
    (await servingOrigin("mcpServer")) === undefined
  ) {
    return notFound();
  }
  const registration = (await servingOrigin(registrationFeature)) !== undefined;
  return Response.json(authorizationServerMetadata(origin, { registration }), {
    headers: {
      "cache-control": `public, max-age=${String(agentProtocols.discoveryCacheSeconds)}`,
      "access-control-allow-origin": "*",
    },
  });
}

/** Each route, and the same quiet failure for any of them: nothing it held is logged. */
function guarded(_route: string, run: (request: Request) => Promise<Response>) {
  return async (request: Request) => {
    try {
      return await run(request);
    } catch (cause) {
      logFailure("mcp sign-in", cause);
      return new Response(null, { status: 500, headers: noStore });
    }
  };
}

export default defineChannel({
  routes: [
    GET(oauthPaths.metadata, guarded("metadata", metadata)),
    GET(oauthPaths.authorize, guarded("authorize", authorize)),
    GET(oauthPaths.consent, guarded("consent", consentPage)),
    GET(`${oauthPaths.allow}/:token`, (_request, { params }) =>
      guarded("allow", () => showAllow(params.token ?? ""))(_request)
    ),
    POST(oauthPaths.allow, guarded("answer", answer)),
    POST(oauthPaths.token, guarded("token", tokenEndpoint)),
    OPTIONS(oauthPaths.token, () => Promise.resolve(preflight())),
    POST(oauthPaths.revoke, guarded("revoke", revoke)),
    OPTIONS(oauthPaths.revoke, () => Promise.resolve(preflight())),
    POST(oauthPaths.register, guarded("register", register)),
    OPTIONS(oauthPaths.register, () => Promise.resolve(preflight())),
  ],
});
