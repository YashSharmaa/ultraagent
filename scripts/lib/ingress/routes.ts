/**
 * The one table of what may come in from a phone, a vendor or a preview fetcher, to which half
 * of the app, with how much body and whether the query string goes along (decision RH1, which
 * amends CB4 and LK5). The development ingress (`scripts/lib/live-gate.ts`) enforces it in front of
 * a development run, the droplet edge's Caddy (`deploy/edge/Caddyfile`) carries the same paths,
 * and `tests/deployment-routing.test.ts` reads it against `deploy/Caddyfile` and against every
 * route the agent's channels serve, so development and production cannot drift apart.
 *
 * Everything not here is an empty 404 at the ingress. Two upstreams: the agent's server (webhooks,
 * pages and files made for someone, connect links and their callbacks, the live view, the rights
 * links) and the web app (`/grant`, the memory page, the vault, `/trust`, `/status`, `/waitlist`).
 * Pure, with no Node builtin, so the tests and both ingresses read the same values.
 */

import { connectorProviders, credentialKindOf } from "@core/ports/connector";

/** Which half of the app a route reaches. */
type IngressUpstream = "agent" | "web";

/**
 * `DELETE` and `OPTIONS` only where a protocol asks for them: our MCP server answers `GET` and
 * `DELETE` with a 405 as Streamable HTTP says, and its token endpoints a browser's preflight.
 */
type IngressMethod = "GET" | "HEAD" | "POST" | "PUT" | "DELETE" | "OPTIONS";

/**
 * Who ends TLS in front of the ingress. Behind a vendor's edge (a quick or named Cloudflare
 * tunnel, ngrok) that vendor can read every page and every token in an address, so what is typed
 * as a secret stays closed there (decision N2). Behind our own TLS (the droplet edge, or a
 * deployment's Caddy) it opens.
 */
export type IngressEdge = "vendor" | "own";

export interface IngressRoute {
  /** For the tests and the doctor. */
  readonly name: string;
  /** Matched against the path alone, decoded nowhere, with no query or fragment. */
  readonly path: RegExp;
  readonly methods: readonly IngressMethod[];
  readonly upstream: IngressUpstream;
  /** The most a request body may hold, in bytes. Nought: no body at all. */
  readonly bodyCap: number;
  /** Whether the query string reaches the upstream. Only where the route reads one. */
  readonly query: "kept" | "dropped";
  /** A WebSocket upgrade, for the live view's socket. */
  readonly upgrade?: true;
  /** Typed secrets: open only behind our own TLS. */
  readonly ownTlsOnly?: true;
  /**
   * Paths this route takes, as a phone would send them: the tests check each matches here, that
   * `deploy/Caddyfile` sends it to this route's upstream in production, and that the droplet
   * edge passes it.
   */
  readonly samples: readonly string[];
  /** The Caddy path matchers that cover it at the droplet edge (`deploy/edge/Caddyfile`). */
  readonly edge: readonly string[];
}

const kb = 1024;
const mb = 1024 * kb;

/** One-time links, a made file, a live view: 32 random bytes in base64url. */
const token = "[A-Za-z0-9_-]{43}";
/** A made file's link (32 bytes) or a page's share link (33). */
const fileToken = "[A-Za-z0-9_-]{43,44}";
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/**
 * A payment permission page's link: the desk's signed body, a dot and its Ed25519 signature, in
 * base64url. Its shape is checked by the page itself; here only its alphabet and its length.
 */
const mandatePageToken = "[A-Za-z0-9_.-]{43,600}";
/**
 * A market's id, as an upload link names the market whose store keeps the file. The agent's route
 * turns away any id that is not a market, so the shape here is only a token's.
 */
const market = "[A-Za-z0-9_-]{2,43}";

/** The providers with a fixed OAuth return here (`agent/channels/connect.ts`). A key has none. */
const callbackProviders = connectorProviders.filter(
  (provider) => credentialKindOf[provider] === "oauth"
);

const exactly = (pattern: string) => new RegExp(`^${pattern}$`, "u");

/** Stand-ins of the right shape, for the samples below. */
const sampleToken = "A".repeat(43);
const sampleShareToken = "B".repeat(44);
const sampleId = "0f0e0d0c-0b0a-4908-8706-050403020100";
const read: readonly IngressMethod[] = ["GET", "HEAD"];

export const ingressRoutes: readonly IngressRoute[] = [
  // A UPI payment handed to the person's own app (FN6): a page that moves no money and takes
  // nothing in, and sends their phone on to `upi://pay`.
  {
    name: "pay by upi page",
    path: exactly(`/pay/${token}`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [`/pay/${sampleToken}`],
    edge: ["/pay/*"],
  },
  // A payment permission's own page (P6; AP2's non-agentic trusted surface, AGB-p6-p7-3), in
  // `agent/channels/pay-mandate.ts`: its link's token is the desk's signed one, a base64url body and
  // an Ed25519 signature, and its form posts the answer back, once, from our own page.
  {
    name: "payment permission page",
    path: exactly(`/pay/mandate/${mandatePageToken}`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [`/pay/mandate/${"C".repeat(180)}.${"D".repeat(86)}`],
    edge: ["/pay/*"],
  },
  {
    name: "payment permission answer",
    path: exactly("/pay/mandate"),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 2 * kb,
    query: "dropped",
    samples: ["/pay/mandate"],
    edge: ["/pay/*"],
  },
  // The live view (BW12): its inert page, its open and relink steps, a reload, and the socket.
  {
    name: "live view page",
    // `/live/take/<token>` is the same inert page, opened from [Take over] on a watched job (6C).
    path: exactly(`/live/(?:${token}|take/${token}|v/${uuid})`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [
      `/live/${sampleToken}`,
      `/live/take/${sampleToken}`,
      `/live/v/${sampleId}`,
    ],
    edge: ["/live/*"],
  },
  {
    name: "live view open and relink",
    path: exactly(`/live/${token}/(?:open|relink)`),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 8 * kb,
    query: "dropped",
    samples: [`/live/${sampleToken}/open`, `/live/${sampleToken}/relink`],
    edge: ["/live/*"],
  },
  {
    name: "live view socket",
    path: exactly(`/live/v/${uuid}/ws`),
    methods: ["GET"],
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    upgrade: true,
    samples: [`/live/v/${sampleId}/ws`],
    edge: ["/live/*"],
  },
  // Pages and files made for someone, a page's own card picture, and a shared page.
  {
    name: "made file or page",
    path: exactly(`/files/${fileToken}(?:/card\\.png)?`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [
      `/files/${sampleToken}`,
      `/files/${sampleShareToken}`,
      `/files/${sampleToken}/card.png`,
    ],
    edge: ["/files/*"],
  },
  {
    name: "made file button, share and unshare",
    path: exactly(`/files/${fileToken}(?:/share|/unshare)?`),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: kb,
    query: "dropped",
    samples: [
      `/files/${sampleToken}`,
      `/files/${sampleToken}/share`,
      `/files/${sampleToken}/unshare`,
    ],
    edge: ["/files/*"],
  },
  // An upload link for a file too large for the chat (HX19): its page, its start and done steps,
  // and its parts, each at most 8 MiB, into the conversation's kept files for a code job.
  {
    name: "upload link page",
    path: exactly(`/files/upload/${market}/${token}`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [`/files/upload/in/${sampleToken}`],
    edge: ["/files/*"],
  },
  {
    name: "upload link start and done",
    path: exactly(`/files/upload/${market}/${token}/(?:start|done)`),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: kb,
    query: "dropped",
    samples: [
      `/files/upload/in/${sampleToken}/start`,
      `/files/upload/in/${sampleToken}/done`,
    ],
    edge: ["/files/*"],
  },
  {
    name: "upload link part",
    path: exactly(`/files/upload/${market}/${token}/part/[0-9]{1,6}`),
    methods: ["PUT"],
    upstream: "agent",
    bodyCap: 8 * mb,
    query: "dropped",
    samples: [`/files/upload/in/${sampleToken}/part/0`],
    edge: ["/files/*"],
  },
  // The memory page as a Telegram Mini App (6E, decision PR5): its inert page, and the step that
  // confirms Telegram's signed opening from the page itself.
  {
    name: "memory page in Telegram",
    path: exactly(`/app-open/memory/${token}`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [`/app-open/memory/${sampleToken}`],
    edge: ["/app-open/*"],
  },
  {
    name: "memory page in Telegram confirm",
    path: exactly("/app-open/confirm"),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 8 * kb,
    query: "dropped",
    samples: ["/app-open/confirm"],
    edge: ["/app-open/*"],
  },
  // The Mini App (9D, AP1): its inert page from the menu button and from a one-time link, then its
  // session and its screens, JSON both ways with the session in a header.
  {
    name: "app page",
    path: exactly(`/app(?:/o/${token})?`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: ["/app", `/app/o/${sampleToken}`],
    edge: ["/app", "/app/*"],
  },
  // `finish-connect`: the bot's own app opened from a connect page with its code (SXSY4-3).
  {
    name: "app session and screens",
    path: exactly(
      "/app/(?:session|session/check|api/read|api/do|finish-connect)"
    ),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 64 * kb,
    query: "dropped",
    samples: [
      "/app/session",
      "/app/session/check",
      "/app/api/read",
      "/app/api/do",
      "/app/finish-connect",
    ],
    edge: ["/app/*"],
  },
  // The web account (the face round, FCO1): signing in with a code sent to one's own chat, the
  // welcome, the account page and its flash (`?done=`), the disconnect confirm, and the nav's Chat,
  // which sends a signed-in browser on to its own chat (WEB-4). A number and a
  // code are typed here, never a secret of a vendor's, so it opens behind any edge.
  {
    name: "account pages",
    path: exactly(
      "/account(?:/signin|/code|/welcome|/disconnect|/chat|/apps/disconnect|/name|/email|/disconnect-all|/delete|/delete/code)?"
    ),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "kept",
    samples: [
      "/account",
      "/account/signin",
      "/account/code",
      "/account/welcome",
      "/account/disconnect",
      "/account/chat",
      // Another app's disconnect confirm (the apps round).
      "/account/apps/disconnect",
      // The one account page's own screens (ACW1 to ACW9): a detail changed, every app
      // disconnected at once, and deleting the account with a code from their chat.
      "/account/name",
      "/account/email",
      "/account/disconnect-all",
      "/account/delete",
      "/account/delete/code",
    ],
    edge: ["/account", "/account/*"],
  },
  {
    name: "account forms",
    path: exactly(
      "/account/(?:signin|code|connect|disconnect|signout|apps/connect|apps/disconnect|agents/disconnect|name|email|disconnect-all|delete|delete/code)"
    ),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 2 * kb,
    query: "dropped",
    samples: [
      "/account/signin",
      "/account/code",
      "/account/connect",
      "/account/disconnect",
      "/account/signout",
      "/account/apps/connect",
      "/account/apps/disconnect",
      // An AI app connected to our MCP server, disconnected (P3).
      "/account/agents/disconnect",
      "/account/name",
      "/account/email",
      "/account/disconnect-all",
      "/account/delete",
      "/account/delete/code",
    ],
    edge: ["/account/*"],
  },
  // The web's People and Invites (WD5, WD6, WD18), in the account's session: their pages and the
  // forms of People (Accept, Not now, Decline, a new link to connect, Pause) and Invites (a new
  // invite link). Nothing typed here.
  {
    name: "places pages",
    path: exactly("/account/(?:people|invites)"),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "kept",
    samples: ["/account/people", "/account/invites"],
    edge: ["/account/*"],
  },
  {
    name: "places forms",
    path: exactly("/account/(?:people/(?:answer|link|agents)|invites/link)"),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 2 * kb,
    query: "dropped",
    samples: [
      "/account/people/answer",
      "/account/people/link",
      "/account/people/agents",
      "/account/invites/link",
    ],
    edge: ["/account/*"],
  },
  // Connecting an account: the inert link, its button, and each provider's fixed return.
  {
    name: "connect link",
    path: exactly(`/connect/link/${token}`),
    methods: ["GET", "HEAD", "POST"],
    upstream: "agent",
    bodyCap: 4 * kb,
    query: "dropped",
    samples: [`/connect/link/${sampleToken}`],
    edge: ["/connect/*"],
  },
  {
    name: "connect callback",
    path: exactly(`/connect/(?:${callbackProviders.join("|")})/callback`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    // OAuth's `code` and `state` come back in the query.
    query: "kept",
    samples: ["/connect/google/callback", "/connect/microsoft/callback"],
    edge: ["/connect/*"],
  },
  // Where Google's Picker sends someone back after one tap on a Drive folder they pasted (DFO3,
  // `fileStores.pickerPath`, served by `agent/channels/connect.ts`). A redirect the vendor makes, so
  // as the callback above: a GET with no body, its `state` and `picked_file_ids` in the query
  // (decision DX3: the bot answered it and the ingress did not, so nothing picked on a
  // phone came back).
  {
    name: "drive picker return",
    path: exactly("/connect/google/picked"),
    methods: ["GET"],
    upstream: "agent",
    bodyCap: 0,
    query: "kept",
    samples: ["/connect/google/picked"],
    edge: ["/connect/*"],
  },
  // A key typed on our own page (8G, decision IV3): a secret, so only behind our own TLS.
  {
    name: "connect key",
    path: exactly(`/connect/key/${token}`),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 4 * kb,
    query: "dropped",
    ownTlsOnly: true,
    samples: [`/connect/key/${sampleToken}`],
    edge: ["/connect/*"],
  },
  // Another app, through the connection service (the apps round, CMCMPCONN3): its inert link and
  // press, a key typed on our own page (a secret, so only behind our own TLS), and the service's
  // return, whose one `session_uri` comes in the query, with the cookie that names the browser.
  {
    name: "app connect link",
    path: exactly(`/connect/apps/link/${token}`),
    methods: ["GET", "HEAD", "POST"],
    upstream: "agent",
    bodyCap: 4 * kb,
    query: "dropped",
    samples: [`/connect/apps/link/${sampleToken}`],
    edge: ["/connect/*"],
  },
  {
    name: "app connect key",
    path: exactly(`/connect/apps/key/${token}`),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 16 * kb,
    query: "dropped",
    ownTlsOnly: true,
    samples: [`/connect/apps/key/${sampleToken}`],
    edge: ["/connect/*"],
  },
  {
    name: "app connect return",
    path: exactly("/connect/apps/verify"),
    methods: ["GET"],
    upstream: "agent",
    bodyCap: 0,
    query: "kept",
    samples: ["/connect/apps/verify"],
    edge: ["/connect/*"],
  },
  // The sign-up page's routes (decision FI1): its tags, the public state per country and for one
  // person as they type (TV1), an invite read and never spent, the code by text and the code typed
  // back (SMS1), the tap, and whether their message has arrived.
  {
    name: "portal",
    path: exactly(
      "/portal/(?:prepare|markets|view|start|code|verify|tap|status|invite/[A-Za-z0-9_-]{1,64})"
    ),
    methods: ["GET", "HEAD", "POST"],
    upstream: "agent",
    bodyCap: 4 * kb,
    // `device`, the team pass, and the watch token the page keeps are read from the query.
    query: "kept",
    samples: [
      "/portal/prepare",
      "/portal/markets",
      "/portal/view",
      "/portal/start",
      "/portal/code",
      "/portal/verify",
      "/portal/tap",
      "/portal/status",
      "/portal/invite/inv-abcdefghjkmn",
    ],
    edge: ["/portal/*"],
  },
  // A person's export and their deletion receipt.
  {
    name: "export",
    path: exactly(`/rights/export/${token}`),
    methods: ["GET", "HEAD", "POST"],
    upstream: "agent",
    bodyCap: kb,
    query: "dropped",
    samples: [`/rights/export/${sampleToken}`],
    edge: ["/rights/*"],
  },
  {
    name: "deletion receipt",
    path: exactly(`/rights/receipt/${uuid}`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [`/rights/receipt/${sampleId}`],
    edge: ["/rights/*"],
  },
  // Vendors calling in. Each checks its own signature, and Linq names its version in the query.
  {
    name: "iMessage webhook",
    path: exactly("/webhooks/imessage"),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: mb,
    query: "kept",
    samples: ["/webhooks/imessage"],
    edge: ["/webhooks/imessage"],
  },
  {
    name: "agent mail webhook",
    path: exactly("/webhooks/agent-mail"),
    methods: ["POST"],
    upstream: "agent",
    // What `agent/channels/agent-mail.ts` itself refuses past (AF11, amending RH1's 10 MB).
    bodyCap: 64 * kb,
    query: "dropped",
    samples: ["/webhooks/agent-mail"],
    edge: ["/webhooks/agent-mail"],
  },
  {
    name: "mail push webhook",
    path: exactly("/webhooks/mail-push/google"),
    methods: ["POST"],
    upstream: "agent",
    // Gmail's push through Pub/Sub, a few hundred bytes; `agent/channels/mail-push.ts` refuses past
    // `mailPush.bodyCapBytes` (GPU1). Its OIDC token is checked there.
    bodyCap: 16 * kb,
    query: "dropped",
    samples: ["/webhooks/mail-push/google"],
    edge: ["/webhooks/mail-push/google"],
  },
  {
    name: "agent health",
    path: exactly("/eve/v1/health"),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: ["/eve/v1/health"],
    edge: ["/eve/v1/health"],
  },
  // The web app: a one-time link and its button, then the page it opened.
  {
    name: "one-time link",
    path: exactly(`/grant/${token}(?:/open)?`),
    methods: ["GET", "HEAD", "POST"],
    upstream: "web",
    bodyCap: 4 * kb,
    query: "dropped",
    samples: [`/grant/${sampleToken}`, `/grant/${sampleToken}/open`],
    edge: ["/grant/*"],
  },
  {
    name: "memory page",
    path: exactly("/memory(?:/entries|/export)?"),
    methods: ["GET", "HEAD", "POST"],
    upstream: "web",
    bodyCap: 64 * kb,
    query: "kept",
    samples: ["/memory", "/memory/entries", "/memory/export"],
    edge: ["/memory", "/memory/*"],
  },
  // Where a spent link or an ended session lands (`/grant`, `/memory` and the proxy send people
  // here): a page that says so and takes nothing in, so it opens behind any edge (AF8).
  {
    name: "link run out",
    path: exactly("/vault/expired"),
    methods: read,
    upstream: "web",
    bodyCap: 0,
    query: "dropped",
    samples: ["/vault/expired"],
    edge: ["/vault/*"],
  },
  {
    name: "vault",
    path: exactly("/vault(?:/confirm)?"),
    methods: ["GET", "HEAD", "POST"],
    upstream: "web",
    bodyCap: 2 * mb,
    query: "kept",
    ownTlsOnly: true,
    samples: ["/vault", "/vault/confirm"],
    edge: ["/vault", "/vault/*"],
  },
  {
    name: "vault calls",
    path: exactly("/api/trpc/[A-Za-z0-9_.,-]+"),
    methods: ["GET", "POST"],
    upstream: "web",
    bodyCap: 2 * mb,
    query: "kept",
    ownTlsOnly: true,
    samples: ["/api/trpc/vault.save"],
    edge: ["/api/trpc/*"],
  },
  // The public pages: the record of what this is, our status page, the waitlist.
  // An invite link opens the sign-up page with the invite on it (design 1.10, FI6).
  {
    name: "invite page",
    path: exactly("/i/inv-[a-z0-9]{12}"),
    methods: read,
    upstream: "web",
    bodyCap: 0,
    query: "dropped",
    samples: ["/i/inv-abcdefghjkmn"],
    edge: ["/i/*"],
  },
  {
    name: "public pages",
    path: exactly(
      `/(?:trust(?:/(?:privacy|terms|health|crisis))?|waitlist(?:/(?:join|leave|lead(?:/leave)?))?|status(?:/(?:v1|subscribe|(?:confirm/${token}|leave/${uuid}\\.${token})(?:/open)?))?)?`
    ),
    methods: ["GET", "HEAD", "POST"],
    upstream: "web",
    bodyCap: 8 * kb,
    query: "kept",
    samples: [
      "/",
      "/trust",
      "/trust/privacy",
      "/trust/crisis",
      "/waitlist",
      "/waitlist/join",
      // The landing site's own waitlist form and its leave (JWL5, JWL8).
      "/waitlist/lead",
      "/waitlist/lead/leave",
      "/status",
      "/status/v1",
      `/status/confirm/${sampleToken}/open`,
      // A leave link is the subscriber's id and its mac (`leaveToken`, db/services/status.ts; AF9).
      `/status/leave/${sampleId}.${sampleToken}`,
      `/status/leave/${sampleId}.${sampleToken}/open`,
    ],
    edge: [
      "/",
      "/trust",
      "/trust/*",
      "/waitlist",
      "/waitlist/*",
      "/status",
      "/status/*",
    ],
  },
  // Discovery for other agents and MCP clients (agent protocols, P2; AGP1): our signed agent card,
  // its key set and the two OAuth metadata documents, in `agent/channels/discovery.ts`. Public,
  // about nobody, and nothing taken in.
  {
    name: "agent discovery",
    path: exactly(
      "/(?:\\.well-known/(?:agent-card\\.json|jwks\\.json|oauth-protected-resource/mcp|oauth-authorization-server|http-message-signatures-directory)|oauth/client\\.json)"
    ),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [
      "/.well-known/agent-card.json",
      "/.well-known/jwks.json",
      "/.well-known/oauth-protected-resource/mcp",
      // Our MCP server's own authorization server's metadata (P3).
      "/.well-known/oauth-authorization-server",
      "/oauth/client.json",
      // Web Bot Auth's key directory, for the key our browser signs with (P7).
      "/.well-known/http-message-signatures-directory",
    ],
    edge: [
      "/.well-known/agent-card.json",
      "/.well-known/jwks.json",
      "/.well-known/http-message-signatures-directory",
      "/.well-known/oauth-protected-resource/*",
      "/.well-known/oauth-authorization-server",
      "/oauth/*",
    ],
  },
  // Our MCP server (P3; AGP1, AGP4): one JSON-RPC message per POST from a person's own MCP client,
  // with its bearer token, in `agent/channels/mcp-server.ts`. No stream and no session: `GET` and
  // `DELETE` reach it only to be told 405, as Streamable HTTP asks.
  {
    name: "mcp server",
    path: exactly("/mcp"),
    methods: ["POST", "GET", "DELETE"],
    upstream: "agent",
    bodyCap: 64 * kb,
    query: "dropped",
    samples: ["/mcp"],
    edge: ["/mcp"],
  },
  // Its sign-in (P3; AGP3), in `agent/channels/oauth.ts`: the client's request, which reads its
  // query, and the signed-in browser's wait for the yes in chat.
  {
    name: "mcp sign-in pages",
    path: exactly("/oauth/(?:authorize|consent)"),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "kept",
    samples: ["/oauth/authorize", "/oauth/consent"],
    edge: ["/oauth/*"],
  },
  // The page the person's chat's one-time link opens, with Allow and Don't allow.
  {
    name: "mcp sign-in yes page",
    path: exactly(`/oauth/allow/${token}`),
    methods: read,
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: [`/oauth/allow/${sampleToken}`],
    edge: ["/oauth/*"],
  },
  // The answer from that page, a client's token exchange and its revocation (RFC 6749, 7009), and
  // a client's registration where it registers instead of naming a metadata document (RFC 7591).
  {
    name: "mcp sign-in forms",
    path: exactly("/oauth/(?:allow|token|revoke|register)"),
    methods: ["POST"],
    upstream: "agent",
    bodyCap: 8 * kb,
    query: "dropped",
    samples: [
      "/oauth/allow",
      "/oauth/token",
      "/oauth/revoke",
      "/oauth/register",
    ],
    edge: ["/oauth/*"],
  },
  // A2A (P4; AGP1, AGP5), in `agent/channels/a2a.ts`: another agent's request to one of our people
  // at the handle they gave it, `/a2a/v1/u/<handle>/message:send`, and its own task read or taken
  // back (`.../tasks/<id>`, `.../tasks/<id>:cancel`), each with its own signed bearer token. The
  // card's own endpoint with no handle is there only to say nobody is. Any segments pass here, and
  // the channel itself answers a path it does not serve with 404.
  {
    name: "a2a",
    path: exactly("/a2a/v1(?:/[A-Za-z0-9_.:-]{1,80}){1,5}"),
    methods: ["GET", "POST"],
    upstream: "agent",
    bodyCap: 64 * kb,
    query: "dropped",
    samples: [
      `/a2a/v1/u/${"A".repeat(22)}/message:send`,
      `/a2a/v1/u/${"A".repeat(22)}/tasks/0f0e0d0c-0b0a-4908-8706-050403020100`,
      `/a2a/v1/u/${"A".repeat(22)}/tasks/0f0e0d0c-0b0a-4908-8706-050403020100:cancel`,
      "/a2a/v1/message:send",
    ],
    edge: ["/a2a/*"],
  },
  // A browser-based client's preflight before those two and a registration, with no body.
  {
    name: "mcp sign-in preflight",
    path: exactly("/oauth/(?:token|revoke|register)"),
    methods: ["OPTIONS"],
    upstream: "agent",
    bodyCap: 0,
    query: "dropped",
    samples: ["/oauth/token", "/oauth/revoke", "/oauth/register"],
    edge: ["/oauth/*"],
  },
  // What those pages load, and the mark's pictures a browser, a home screen or a link preview
  // fetches: the icons, the manifest, and the brand kit's own files (face round, FCS45).
  {
    name: "web app assets",
    path: exactly(
      "/(?:_next/static/[A-Za-z0-9_./-]+|fonts/[a-z0-9-]+\\.woff2|icon\\.svg|apple-icon\\.png|favicon\\.ico|manifest\\.webmanifest|brand/[a-z0-9-]+\\.(?:svg|png|jpg|webp))"
    ),
    methods: read,
    upstream: "web",
    bodyCap: 0,
    query: "dropped",
    samples: [
      "/_next/static/chunks/app.js",
      "/fonts/vault-variable.woff2",
      "/icon.svg",
      "/apple-icon.png",
      "/favicon.ico",
      "/manifest.webmanifest",
      "/brand/share.jpg",
      "/brand/dot.webp",
    ],
    edge: [
      "/_next/static/*",
      "/fonts/*",
      "/icon.svg",
      "/apple-icon.png",
      "/favicon.ico",
      "/manifest.webmanifest",
      "/brand/*",
    ],
  },
];

/** The path alone, with no query or fragment. */
export function pathOf(url: string | undefined) {
  const raw = url ?? "/";
  const cut = raw.search(/[?#]/u);
  return cut === -1 ? raw : raw.slice(0, cut);
}

/**
 * The route a request takes, or undefined for an empty 404. A path that tries to climb out
 * (`..`, an encoded slash or dot) matches nothing, because no pattern here allows them.
 */
export function routeFor(input: {
  readonly method: string;
  readonly url: string | undefined;
  readonly edge: IngressEdge;
  /** No web app beside the agent: its routes are 404 too, rather than a 502. */
  readonly webServed: boolean;
  /** A WebSocket upgrade, which only the live view's socket takes. */
  readonly upgrade?: boolean;
}) {
  const path = pathOf(input.url);
  return ingressRoutes.find(
    (route) =>
      route.methods.some((method) => method === input.method) &&
      route.path.test(path) &&
      (route.upgrade === true) === (input.upgrade === true) &&
      (route.upstream === "agent" || input.webServed) &&
      (route.ownTlsOnly !== true || input.edge === "own")
  );
}

/**
 * The paths the droplet edge's Caddy passes through to the machine's ingress, which then applies this
 * table exactly. Caddy refuses everything else before it crosses WireGuard.
 */
export function edgePaths() {
  return [...new Set(ingressRoutes.flatMap((route) => route.edge))].toSorted();
}
