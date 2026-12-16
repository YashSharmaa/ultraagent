/**
 * Every link shape the code builds on our own hosts, in one place (the guards round, GDC1;
 * the fresh-eyes audit's class 6, "a link that could never work"). Each shape claims the sites
 * that build it (`tests/pages/link-sites.ts` finds them by what the code does) and makes real
 * samples: an exported builder is called with made-up ids, and a builder written inline is the
 * site's own template, read from the source and filled, so the sample changes when the code does.
 *
 * `tests/pages/link-shapes.test.ts` holds every sample to the development ingress's table, both
 * Caddyfiles, `next.config.ts`' rewrites and a handler that serves it, and fails on a site in the
 * code that no shape here claims.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { fileStores, landingSite } from "@config/settings";
import { personAddressOf } from "@core/agent-protocols/a2a";
import {
  agentCard,
  cardSignatureHeader,
  clientMetadataDocument,
  protectedResourceMetadata,
} from "@core/agent-protocols/discovery";
import {
  authorizationServerMetadata,
  bearerChallenge,
  mcpResourceOf,
  oauthPaths,
} from "@core/agent-protocols/oauth";
import { inviteCodeAlphabet, inviteCodeLength } from "@core/beta/invite";
import type { JsonValue } from "@core/control-plane/types";
import { mandatePageToken } from "@core/pay-mandates/page";
import { peerTokenSigningInput } from "@core/ports/agent-peers";
import { connectorProviders, credentialKindOf } from "@core/ports/connector";
import { passTokenOf } from "@core/portal/tokens";
import { receiptAddress } from "@core/rights/receipt";
import { leaveToken } from "@db/services/status";
import { vaultSetupPath, vaultSetupRequestSchema } from "@shared/vault/schema";
import { madeFileLink, madeFileUrl } from "@agent/lib/documents/files";
import { redirectUriOf } from "@agent/lib/google-workspace/connect";
import { receiptUrl } from "@agent/lib/rights/erasure";

/**
 * Which edge a link must open behind on a development run, by the origin it is sent on
 * (`core/net/origin.ts`, decision RH3): a vendor's for most, our own TLS for the vault and a key
 * page, and none for what is never sent through a development ingress.
 */
type LinkEdge = "vendor" | "own" | "none";

/** Fills a site's template, found by its key, with a value for each `${...}` in order. */
export type Fill = (key: string, ...values: readonly string[]) => string;

export interface LinkFamily {
  readonly name: string;
  /** How a phone, a browser or a vendor opens it. */
  readonly method: "GET" | "POST";
  /** The half of the app that serves it, in production and on the ingress. */
  readonly upstream: "agent" | "web";
  readonly edge: LinkEdge;
  /** Why a shape is never sent through a development ingress (`edge: "none"`). */
  readonly noIngress?: string;
  /** Sent on the made-things host when a deployment has one (`PUBLIC_FILES_ORIGIN`). */
  readonly filesHost?: true;
  /** The sites that build it, by `siteKey`. */
  readonly sites: readonly string[];
  readonly samples: (fill: Fill) => readonly string[];
}

// Made-up values of the shapes production mints. -------------------------------------------

/** A one-time token, as every link's is minted: 32 random bytes in base64url. */
const token = () => randomBytes(32).toString("base64url");
/** A shared page's link: 33 bytes (`db/services/pages.ts`). */
const shareToken = () => randomBytes(33).toString("base64url");
/** A watch link's token: an HMAC of the hand-over's id (`watchTokenOf`). */
const watchToken = () =>
  createHmac("sha256", randomBytes(32))
    .update(randomUUID())
    .digest("base64url");
/** A beta invite's code, from the alphabet `db/services/beta.ts` draws from. */
const inviteCode = () =>
  `inv-${Array.from(
    { length: inviteCodeLength },
    (_, index) => inviteCodeAlphabet[(index * 7) % inviteCodeAlphabet.length]
  ).join("")}`;
/** A stand-in key, built here, never a real one. */
const madeUpKey = () => randomBytes(32).toString("base64");
const ours = "https://agent.example.test";
const market = Object.keys(controlPlane.markets)[0] ?? "in";

/** The OAuth providers with a fixed return (`agent/channels/connect.ts`). */
const oauthProviders = connectorProviders.filter(
  (provider) => credentialKindOf[provider] === "oauth"
);

// The agent protocols' own documents and addresses (P2 to P6), from their own builders. ---------

/** A document's field that is an address, or nothing (which the test reads as a builder that gave none). */
const addressIn = (value: JsonValue | undefined) =>
  z.string().catch("").parse(value);
const product = controlPlane.product.name;
/** A person's A2A handle: 16 random bytes in base64url (`core/agent-protocols/a2a.ts`). */
const handle = () => randomBytes(16).toString("base64url");
/** Our own call to another agent: the `jku` its header names is our key set. */
const ourTokenKeySet = () => {
  const signing = peerTokenSigningInput({
    origin: ours,
    kid: "made-up-key",
    audience: "https://agents.peer.example/a2a/v1/u/someone",
    nowSeconds: 1_800_000_000,
    jti: token(),
  });
  const [header = ""] = signing.token(new Uint8Array(64)).split(".");
  const read = z
    .looseObject({ jku: z.string() })
    .safeParse(JSON.parse(Buffer.from(header, "base64url").toString()));
  return read.success ? read.data.jku : "";
};
/** The resource metadata's address in our MCP server's bearer challenge (RFC 9728, 5.1). */
const challengedMetadata = () =>
  /resource_metadata="(?<at>[^"]+)"/u.exec(bearerChallenge({ origin: ours }))
    ?.groups?.at ?? "";

export const linkFamilies: readonly LinkFamily[] = [
  // The agent's own routes ----------------------------------------------------------------
  {
    name: "made file or page",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    filesHost: true,
    sites: [
      "agent/lib/documents/files.ts origin ${}/files/${}",
      "agent/channels/files.ts origin ${}/card.png",
    ],
    samples: (fill) => {
      const link = madeFileLink(token()) ?? "";
      return [
        madeFileUrl(token()),
        link,
        madeFileLink(shareToken()) ?? "",
        fill("agent/channels/files.ts origin ${}/card.png", link),
      ];
    },
  },
  {
    name: "upload link",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    filesHost: true,
    sites: ["agent/tools/upload_link.ts origin ${}/files/upload/${}/${}"],
    samples: (fill) => [
      fill(
        "agent/tools/upload_link.ts origin ${}/files/upload/${}/${}",
        ours,
        market,
        token()
      ),
    ],
  },
  {
    name: "live view",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/lib/live/offer.ts origin ${}/live/${}",
      "agent/lib/live/watch.ts origin ${}/live/${}",
      "agent/lib/live/watch.ts origin ${}/live/take/${}",
    ],
    samples: (fill) => [
      fill("agent/lib/live/offer.ts origin ${}/live/${}", ours, token()),
      fill("agent/lib/live/watch.ts origin ${}/live/${}", ours, watchToken()),
      fill(
        "agent/lib/live/watch.ts origin ${}/live/take/${}",
        ours,
        watchToken()
      ),
    ],
  },
  {
    name: "pay by UPI",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/lib/commerce/pay-links.ts origin ${}/pay/${}",
      "agent/lib/groups/splits.ts origin ${}/pay/${}",
    ],
    samples: (fill) => [
      fill("agent/lib/commerce/pay-links.ts origin ${}/pay/${}", ours, token()),
      fill("agent/lib/groups/splits.ts origin ${}/pay/${}", ours, token()),
    ],
  },
  {
    name: "the Mini App",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/lib/app/menu.ts origin ${}/app",
      "agent/lib/app/chat.ts origin ${}/app/o/${}",
    ],
    samples: (fill) => [
      fill("agent/lib/app/menu.ts origin ${}/app", ours),
      fill("agent/lib/app/chat.ts origin ${}/app/o/${}", ours, token()),
    ],
  },
  {
    name: "the memory page in Telegram",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: ["agent/tools/memory_page.ts origin ${}/app-open/memory/${}"],
    samples: (fill) => [
      fill(
        "agent/tools/memory_page.ts origin ${}/app-open/memory/${}",
        ours,
        token()
      ),
    ],
  },
  {
    name: "connect link",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/lib/google-workspace/connect.ts origin ${}/connect/link/${}",
      // The web account's connect goes through `connectLink` too (WEB-1), so it builds none.
      "agent/lib/app/actions.ts origin ${}/connect/link/${}",
    ],
    samples: (fill) => [
      fill(
        "agent/lib/google-workspace/connect.ts origin ${}/connect/link/${}",
        ours,
        token()
      ),
      fill(
        "agent/lib/app/actions.ts origin ${}/connect/link/${}",
        ours,
        token()
      ),
    ],
  },
  {
    // Another app, through the connection service (the apps round); a key app's on the keys address.
    name: "an app's connect link",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/lib/apps/connection/connect.ts origin ${}/connect/apps/link/${}",
    ],
    samples: (fill) => [
      fill(
        "agent/lib/apps/connection/connect.ts origin ${}/connect/apps/link/${}",
        ours,
        token()
      ),
    ],
  },
  {
    name: "an OAuth provider's return",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/lib/google-workspace/connect.ts origin ${}/connect/${}/callback",
    ],
    samples: () =>
      oauthProviders.map(
        (provider) => `${redirectUriOf(provider)}?state=${token()}&code=c`
      ),
  },
  {
    name: "the Drive Picker's return",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: ["agent/lib/documents/stores.ts origin ${}${}"],
    samples: (fill) => [
      `${fill("agent/lib/documents/stores.ts origin ${}${}", ours, fileStores.pickerPath)}?state=s&picked_file_ids=f`,
    ],
  },
  {
    name: "export",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: ["agent/lib/rights/desk.ts origin ${}/rights/export/${}"],
    samples: (fill) => [
      fill(
        "agent/lib/rights/desk.ts origin ${}/rights/export/${}",
        ours,
        token()
      ),
    ],
  },
  {
    name: "deletion receipt",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: ["core/rights/receipt.ts origin ${}/rights/receipt/${}"],
    samples: () => [
      receiptUrl(randomUUID()) ?? "",
      receiptAddress(ours, randomUUID()) ?? "",
    ],
  },
  {
    name: "the web account",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/channels/account.ts redirect /account/code",
      "agent/channels/account.ts redirect /account/signin",
      "agent/channels/account.ts redirect /account",
      "agent/channels/account.ts redirect /account?done=noaddress",
      // The gate refused that service when they pressed Connect (UIW6).
      "agent/channels/account.ts redirect /account?done=nothere&provider=${}",
      "agent/channels/account.ts redirect /account?done=${}&provider=${}${}",
      "agent/channels/account.ts redirect /account/signin?out=1",
      "agent/channels/connect.ts redirect /account?done=${}&provider=${}",
      // Another app's disconnect, by how it came out (the apps round).
      "agent/channels/account.ts redirect /account?done=app&result=${}&app=${}",
      // The one account page (ACW1 to ACW9): a detail saved, every app disconnected (whole, with
      // nothing to do, or naming what did not finish), and the delete's code screen.
      "agent/channels/account.ts redirect /account?done=name",
      "agent/channels/account.ts redirect /account?done=email",
      "agent/channels/account.ts redirect /account?done=all-disconnected",
      "agent/channels/account.ts redirect /account?done=all",
      "agent/channels/account.ts redirect /account?${}",
      "agent/channels/account.ts redirect /account/delete/code",
    ],
    samples: (fill) => [
      fill("agent/channels/account.ts redirect /account?done=name"),
      fill("agent/channels/account.ts redirect /account?done=email"),
      fill("agent/channels/account.ts redirect /account?done=all-disconnected"),
      fill("agent/channels/account.ts redirect /account?done=all"),
      fill(
        "agent/channels/account.ts redirect /account?${}",
        "done=partly-disconnected&left=slack&apps=hubspot"
      ),
      fill("agent/channels/account.ts redirect /account/delete/code"),
      // The account page's own rows: a chat by its row, a detail, every app, deleting.
      "/account/chat?via=telegram",
      "/account/name",
      "/account/email",
      "/account/disconnect-all",
      "/account/delete",
      fill("agent/channels/account.ts redirect /account/code"),
      fill("agent/channels/account.ts redirect /account/signin"),
      fill("agent/channels/account.ts redirect /account"),
      fill("agent/channels/account.ts redirect /account?done=noaddress"),
      fill(
        "agent/channels/account.ts redirect /account?done=nothere&provider=${}",
        "linear"
      ),
      // The quiet nav's Chat on every signed-in page (WEB-4): on to their own chat from here.
      "/account/chat",
      fill(
        "agent/channels/account.ts redirect /account?done=${}&provider=${}${}",
        "disconnected",
        "google",
        ""
      ),
      fill(
        "agent/channels/account.ts redirect /account?done=${}&provider=${}${}",
        "incomplete",
        "google",
        "&left=team_items.code_projects"
      ),
      fill("agent/channels/account.ts redirect /account/signin?out=1"),
      fill(
        "agent/channels/account.ts redirect /account?done=app&result=${}&app=${}",
        "unsupported_key",
        "airtable"
      ),
      fill(
        "agent/channels/connect.ts redirect /account?done=${}&provider=${}",
        "connected",
        "google"
      ),
    ],
  },
  {
    // The web's People and Invites (WD5, WD6, WD18): a person signed out goes to sign in, and every
    // form of People and Invites comes back to its page, with its flash.
    name: "the web's places",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/channels/places.ts redirect /account/signin",
      "agent/channels/places.ts redirect /account/people",
      "agent/channels/places.ts redirect /account/people?done=${}",
      "agent/channels/places.ts redirect /account/people?done=link",
      "agent/channels/places.ts redirect /account/invites",
      "agent/channels/places.ts redirect /account/invites?done=link",
    ],
    samples: (fill) => [
      fill("agent/channels/places.ts redirect /account/signin"),
      fill("agent/channels/places.ts redirect /account/people"),
      fill(
        "agent/channels/places.ts redirect /account/people?done=${}",
        "paused"
      ),
      fill("agent/channels/places.ts redirect /account/people?done=link"),
      fill("agent/channels/places.ts redirect /account/invites?done=link"),
      // The dock's Invites, on every signed-in page (WD1); its Vault and the menu's Memory are the
      // web app's own pages, held by their own shapes.
      "/account/invites",
    ],
  },
  // The agent protocols (P2 to P6; AGP1): what another agent or a person's own MCP client opens. -----
  {
    // Our signed card's key set, our client's document, our authorization server's sign-in, the
    // metadata our MCP server's challenge names, the key set our own calls to another agent name,
    // and a calling agent's read of its own task at a person's address.
    name: "what another agent or an MCP client reads",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "core/agent-protocols/discovery.ts origin ${}${}",
      "core/ports/agent-peers.ts origin ${}${}",
    ],
    samples: () => [
      addressIn(cardSignatureHeader({ origin: ours, kid: "made-up-key" }).jku),
      addressIn(clientMetadataDocument({ product, origin: ours }).client_id),
      addressIn(authorizationServerMetadata(ours).authorization_endpoint),
      challengedMetadata(),
      ourTokenKeySet(),
      `${personAddressOf(ours, handle())}/tasks/${randomUUID()}`,
    ],
  },
  {
    // Our MCP server itself (the resource a token is bound to), its token exchange and revocation,
    // and A2A's endpoint as the card names it, where a calling agent sends a person a request.
    name: "the MCP server, its token forms and A2A's endpoint",
    method: "POST",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "core/agent-protocols/oauth.ts origin ${}${}",
      // The same server's address, as the note of their own AI apps names it (SXS2-C2-13).
      "agent/lib/mcp/served.ts origin ${}/mcp",
    ],
    samples: () => {
      const card = agentCard({ product, origin: ours, version: "1.0.0" });
      return [
        mcpResourceOf(ours),
        addressIn(
          protectedResourceMetadata({ product, origin: ours }).resource
        ),
        addressIn(authorizationServerMetadata(ours).token_endpoint),
        addressIn(authorizationServerMetadata(ours).revocation_endpoint),
        `${addressIn(card.url)}/message:send`,
      ];
    },
  },
  {
    // A person's own address for other agents, at the handle they turned on (AGP5).
    name: "a person's A2A address",
    method: "POST",
    upstream: "agent",
    edge: "vendor",
    sites: ["core/agent-protocols/a2a.ts origin ${}${}/${}"],
    samples: () => [
      `${personAddressOf(ours, handle())}/message:send`,
      `${personAddressOf(ours, handle())}/tasks/${randomUUID()}:cancel`,
    ],
  },
  {
    // An app's sign-in in the browser: the account's sign-in sends a browser holding one back to
    // its page (AGB-p3-3), and the person's yes is a one-time link sent to their own chat.
    name: "an app's sign-in and the yes from their chat",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: [
      "agent/channels/account.ts redirect /oauth/consent",
      "agent/channels/oauth.ts origin ${}${}/${}",
    ],
    samples: (fill) => [
      fill("agent/channels/account.ts redirect /oauth/consent"),
      fill(
        "agent/channels/oauth.ts origin ${}${}/${}",
        ours,
        oauthPaths.allow,
        token()
      ),
    ],
  },
  {
    // A payment permission's own page, from a link their chat is sent (AP2's trusted surface,
    // AGB-p6-p7-3): the token is the desk's signed one.
    name: "a payment permission's page",
    method: "GET",
    upstream: "agent",
    edge: "vendor",
    sites: ["agent/lib/commerce/mandate-page.ts origin ${}/pay/mandate/${}"],
    samples: (fill) => [
      fill(
        "agent/lib/commerce/mandate-page.ts origin ${}/pay/mandate/${}",
        ours,
        mandatePageToken({
          crypto: {
            digest: () => "0".repeat(64),
            keyId: "made-up-key",
            sign: () => randomBytes(64).toString("base64url"),
            verify: () => false,
            randomId: () => randomBytes(16).toString("hex"),
          },
          mandate: { id: randomUUID(), termsHash: "0".repeat(64) },
          market,
          endsAt: Date.now() + 10 * 60_000,
        })
      ),
    ],
  },
  // Where a vendor is pointed at us by the operator's tool. -----------------------------------
  {
    name: "iMessage webhook",
    method: "POST",
    upstream: "agent",
    edge: "vendor",
    sites: ["scripts/ctl/commands.ts webhook /webhooks/imessage"],
    samples: (fill) => [
      `${ours}${fill("scripts/ctl/commands.ts webhook /webhooks/imessage")}`,
    ],
  },
  {
    name: "Telegram webhook",
    method: "POST",
    upstream: "agent",
    edge: "none",
    noIngress:
      "a development run polls Telegram; production's Caddy takes the webhook",
    sites: ["scripts/ctl/commands.ts webhook /webhooks/telegram"],
    samples: (fill) => [
      `${ours}${fill("scripts/ctl/commands.ts webhook /webhooks/telegram")}`,
    ],
  },
  // The web app's pages ----------------------------------------------------------------------
  {
    name: "one-time link",
    method: "GET",
    upstream: "web",
    edge: "vendor",
    sites: ["agent/lib/web-link.ts origin ${}/grant/${}"],
    samples: (fill) => [
      fill("agent/lib/web-link.ts origin ${}/grant/${}", ours, token()),
    ],
  },
  {
    name: "the wallet's one-time link and where it lands",
    method: "GET",
    upstream: "web",
    edge: "none",
    noIngress:
      "the wallet's link goes only on a deployment or with no ingress in front (`publicWalletOrigin`, LK6, AF12)",
    sites: [
      "agent/lib/link-auth.ts origin ${}/grant/${}",
      "agent/lib/link-auth.ts grant /api/link?attempt=${}",
    ],
    samples: (fill) => [
      fill("agent/lib/link-auth.ts origin ${}/grant/${}", ours, token()),
      fill("agent/lib/link-auth.ts grant /api/link?attempt=${}", randomUUID()),
    ],
  },
  {
    name: "where a one-time link lands: the memory page",
    method: "GET",
    upstream: "web",
    edge: "vendor",
    sites: [
      "agent/tools/memory_page.ts grant /memory",
      "app/memory/entries/route.ts redirect /memory?done=${}#memory",
    ],
    samples: (fill) => [
      fill("agent/tools/memory_page.ts grant /memory"),
      fill(
        "app/memory/entries/route.ts redirect /memory?done=${}#memory",
        "saved"
      ),
    ],
  },
  {
    name: "where a one-time link lands: the vault",
    method: "GET",
    upstream: "web",
    edge: "own",
    sites: [
      "agent/tools/vault.ts grant /vault?import=chrome",
      "agent/tools/vault.ts grant vaultSetupPath(...)",
      "app/api/link/route.ts redirect /vault/confirm?next=${}",
    ],
    samples: (fill) => [
      fill("agent/tools/vault.ts grant /vault?import=chrome"),
      vaultSetupPath(
        vaultSetupRequestSchema.parse({ kind: "address", target: "vault" })
      ),
      vaultSetupPath(
        vaultSetupRequestSchema.parse({
          kind: "login",
          target: "vault",
          label: "Made-up shop",
          identifierType: "email",
          origin: "https://shop.example.test",
        })
      ),
      fill(
        "app/api/link/route.ts redirect /vault/confirm?next=${}",
        encodeURIComponent("/api/link?attempt=a")
      ),
    ],
  },
  {
    name: "the link has run out",
    method: "GET",
    upstream: "web",
    edge: "vendor",
    sites: [
      "app/grant/[token]/open/route.ts redirect /vault/expired",
      "app/memory/entries/route.ts redirect /vault/expired",
      "app/memory/export/route.ts redirect /vault/expired",
      "app/vault/confirm/page.tsx redirect /vault/expired",
      "proxy.ts url /vault/expired",
    ],
    samples: (fill) => [
      fill("app/grant/[token]/open/route.ts redirect /vault/expired"),
      fill("app/memory/entries/route.ts redirect /vault/expired"),
      fill("app/memory/export/route.ts redirect /vault/expired"),
      fill("app/vault/confirm/page.tsx redirect /vault/expired"),
      fill("proxy.ts url /vault/expired"),
    ],
  },
  {
    name: "the trust page and the health policy",
    method: "GET",
    upstream: "web",
    edge: "vendor",
    sites: [
      "agent/lib/messaging/onboarding.ts origin ${}/trust",
      "agent/lib/messaging/text-first.ts origin ${}/trust",
      "agent/lib/messaging/health.ts origin ${}${}",
    ],
    samples: (fill) => [
      fill("agent/lib/messaging/onboarding.ts origin ${}/trust", ours),
      fill("agent/lib/messaging/text-first.ts origin ${}/trust", ours),
      fill(
        "agent/lib/messaging/health.ts origin ${}${}",
        ours,
        controlPlane.pages.healthPolicy
      ),
    ],
  },
  {
    name: "the waitlist",
    method: "GET",
    upstream: "web",
    edge: "vendor",
    sites: [
      "agent/lib/messaging/admission.ts origin ${}/waitlist",
      // The welcome note's way off the list: the app's own waitlist page (WLM5).
      "agent/lib/messaging/waitlist-welcome.ts url /waitlist",
      // The same way off, in the note that carries a lead's invite (WLM34).
      "agent/lib/messaging/waitlist-invite.ts url /waitlist",
    ],
    samples: (fill) => [
      fill("agent/lib/messaging/admission.ts origin ${}/waitlist", ours),
      fill("agent/lib/messaging/waitlist-welcome.ts url /waitlist"),
      fill("agent/lib/messaging/waitlist-invite.ts url /waitlist"),
    ],
  },
  {
    name: "the sign-up page, an invite and the team pass",
    method: "GET",
    upstream: "web",
    edge: "vendor",
    sites: [
      "agent/lib/messaging/invites.ts origin ${}/?pass=${}",
      "agent/lib/messaging/invites.ts origin ${}/i/${}",
      // A founder's invite link on Invites (WD6): the sign-up page with its code.
      "agent/lib/account/invites.ts origin ${}/i/${}",
      // A lead's invite, in the button of the note a founder sends from the console (WLM31).
      "agent/lib/messaging/waitlist-invite.ts url /i/${}",
      "compose/status.ts url /",
      // The acceptance email's link to the sign-up page on the app's host (OBP1).
      "scripts/ctl/beta.ts url ${}",
      "app/_portal/page.ts url /brand/share.jpg",
    ],
    samples: (fill) => [
      fill("agent/lib/account/invites.ts origin ${}/i/${}", ours, inviteCode()),
      fill(
        "agent/lib/messaging/invites.ts origin ${}/?pass=${}",
        ours,
        encodeURIComponent(
          passTokenOf(
            Date.now() + 60_000,
            randomBytes(32).toString("base64url")
          )
        )
      ),
      fill(
        "agent/lib/messaging/invites.ts origin ${}/i/${}",
        ours,
        inviteCode()
      ),
      fill("agent/lib/messaging/waitlist-invite.ts url /i/${}", inviteCode()),
      fill("compose/status.ts url /"),
      fill("scripts/ctl/beta.ts url ${}", landingSite.startPath),
      fill("app/_portal/page.ts url /brand/share.jpg"),
    ],
  },
  {
    name: "status mail: confirm and leave",
    method: "GET",
    upstream: "web",
    edge: "vendor",
    sites: [
      "compose/status.ts origin ${}/status/confirm/${}",
      "compose/status.ts origin ${}/status/leave/${}",
      "app/status/confirm/[token]/open/route.ts redirect /status?result=${}",
      "app/status/confirm/[token]/open/route.ts redirect /status?result=busy",
      "app/status/leave/[token]/open/route.ts redirect /status?result=left",
      "app/status/leave/[token]/open/route.ts redirect /status?result=gone",
      "app/status/leave/[token]/open/route.ts redirect /status?result=busy",
    ],
    samples: (fill) => [
      fill("compose/status.ts origin ${}/status/confirm/${}", ours, token()),
      fill(
        "compose/status.ts origin ${}/status/leave/${}",
        ours,
        leaveToken(randomUUID(), madeUpKey())
      ),
      fill(
        "app/status/confirm/[token]/open/route.ts redirect /status?result=${}",
        "confirmed"
      ),
      fill(
        "app/status/confirm/[token]/open/route.ts redirect /status?result=busy"
      ),
      fill(
        "app/status/leave/[token]/open/route.ts redirect /status?result=left"
      ),
      fill(
        "app/status/leave/[token]/open/route.ts redirect /status?result=gone"
      ),
      fill(
        "app/status/leave/[token]/open/route.ts redirect /status?result=busy"
      ),
    ],
  },
  {
    name: "status mail: one-click leave (RFC 8058)",
    method: "POST",
    upstream: "web",
    edge: "vendor",
    sites: ["compose/status.ts origin ${}/open"],
    samples: (fill) => [
      fill(
        "compose/status.ts origin ${}/open",
        fill(
          "compose/status.ts origin ${}/status/leave/${}",
          ours,
          leaveToken(randomUUID(), madeUpKey())
        )
      ),
    ],
  },
  {
    name: "the operator console",
    method: "GET",
    upstream: "web",
    edge: "none",
    noIngress:
      "`/ops` is served on a deployment alone: no ingress row passes it, and its link is sent only in production (`opsOrigin`)",
    sites: [
      "app/ops/(console)/_lib/view.ts redirect /ops/login",
      "app/ops/(console)/traces/(search)/page.tsx redirect /ops/traces/${}",
      "app/ops/login/page.tsx redirect /ops",
      "app/ops/session/route.ts redirect /ops/login",
      "app/ops/session/route.ts redirect /ops/login?error=denied",
      "app/ops/session/route.ts redirect /ops",
      "proxy.ts url /ops/login",
      // The founders' alert line and digest, found dead by this guard (GDC2) and fixed by GDV2.
      "core/proactive/operators.ts origin open ${}/ops/${}",
      // A founder's change to the prompt registry, back to its artifact's page with what came of
      // it, or on to sign in with no sitting (PRG117, PRG121).
      "app/ops/(console)/prompts/change/[...id]/route.ts redirect /ops/prompts/${}${}",
      "app/ops/(console)/prompts/change/[...id]/route.ts redirect /ops/login",
      // A founder's invite or removal of a waitlist lead, back to the waitlist's page with what
      // came of it, or on to sign in with no sitting (WLM35).
      "app/ops/(console)/waitlist/change/route.ts redirect /ops/waitlist${}",
      "app/ops/(console)/waitlist/change/route.ts redirect /ops/login",
      // A founder's sign-in on the agent's side, back to the console page it was asked from (PRG117).
      "agent/channels/account.ts redirect /ops/prompts${}?founder=${}${}",
    ],
    samples: (fill) => [
      fill("app/ops/(console)/_lib/view.ts redirect /ops/login"),
      fill(
        "app/ops/(console)/traces/(search)/page.tsx redirect /ops/traces/${}",
        randomUUID()
      ),
      fill("app/ops/login/page.tsx redirect /ops"),
      fill("app/ops/session/route.ts redirect /ops/login"),
      fill("app/ops/session/route.ts redirect /ops/login?error=denied"),
      fill("app/ops/session/route.ts redirect /ops"),
      fill("proxy.ts url /ops/login"),
      fill(
        "app/ops/(console)/prompts/change/[...id]/route.ts redirect /ops/prompts/${}${}",
        "question/signs-as-them",
        ""
      ),
      fill(
        "app/ops/(console)/waitlist/change/route.ts redirect /ops/waitlist${}",
        ""
      ),
      fill("app/ops/(console)/waitlist/change/route.ts redirect /ops/login"),
      fill(
        "app/ops/(console)/prompts/change/[...id]/route.ts redirect /ops/login"
      ),
      fill(
        "agent/channels/account.ts redirect /ops/prompts${}?founder=${}${}",
        "/question/signs-as-them",
        "code",
        ""
      ),
      fill(
        "agent/channels/account.ts redirect /ops/prompts${}?founder=${}${}",
        "",
        "wrong",
        "&left=4"
      ),
      ...opsPagesNamed.map((page) =>
        fill(
          "core/proactive/operators.ts origin open ${}/ops/${}",
          ours,
          page
        ).replace(/^open /u, "")
      ),
    ],
  },
];

/** The `/ops` pages the founders' alert and digest lines name, read from those calls. */
const opsPagesNamed = [
  ...readFileSync("core/proactive/operators.ts", "utf8").matchAll(
    /whereToLook\(\s*input\.opsOrigin,\s*"(?<page>[^"]+)"/gu
  ),
].map(({ groups }) => groups?.page ?? "");

/** The `/pay/setup` pages' known issue, in its own words. */
const setupPagesIssue = "the setup pages (`/pay/setup`, `/pay/back`, PY-10)";

/**
 * Shapes the code builds that nothing serves, each held to its open known issue. The test holds
 * each sample to still being unserved, so the day one is served it has to move up into the shapes
 * and be checked in full.
 */
export const unservedLinks: readonly {
  readonly site: string;
  /** Words the open known issue carries. */
  readonly knownIssue: string;
  readonly samples: (fill: Fill) => readonly string[];
}[] = [
  // Built by the mandate rails, which nothing calls yet (no processor account; WTP9, WTP11).
  {
    site: "adapters/mandate-payments/square/port.ts url /pay/setup/square",
    knownIssue: setupPagesIssue,
    samples: (fill) => [
      fill("adapters/mandate-payments/square/port.ts url /pay/setup/square"),
    ],
  },
  {
    site: "adapters/mandate-payments/paytm/port.ts url /pay/setup/paytm",
    knownIssue: setupPagesIssue,
    samples: (fill) => [
      fill("adapters/mandate-payments/paytm/port.ts url /pay/setup/paytm"),
    ],
  },
  // Our MCP client's own sign-in return, which our client document names: no route yet (P1's
  // Granola follow-up), so no server a person signs in to is mounted until it is built.
  {
    site: "core/agent-protocols/discovery.ts origin ${}${}",
    knownIssue:
      "the sign-in return `/connect/mcp/callback` that our client document names has no route",
    samples: () => {
      const { redirect_uris: returns } = clientMetadataDocument({
        product,
        origin: ours,
      });
      return [addressIn(Array.isArray(returns) ? returns[0] : undefined)];
    },
  },
  {
    site: "adapters/mandate-payments/cashfree-reserve-pay/port.ts url /pay/setup/cashfree-reserve-pay",
    knownIssue: setupPagesIssue,
    samples: (fill) => [
      fill(
        "adapters/mandate-payments/cashfree-reserve-pay/port.ts url /pay/setup/cashfree-reserve-pay"
      ),
    ],
  },
];

/**
 * Sites the walk finds that are no link a phone or a vendor opens on our hosts, each with why: an
 * address on someone else's host, or one we ask from inside.
 */
export const notOurLinks = {
  "adapters/page-read/own-reader/port.ts origin ${}/":
    "the origin of the page that named a picture, sent as the referrer when our reader fetches that picture (OPA5); never shown to a person",
  "core/groceries/site-run.ts origin ${}${}":
    "a grocery shop's own site and its cart path, from the site table",
  "core/groceries/sites.ts origin ${}${}":
    "a grocery shop's own start page or cart, from the site table",
  "adapters/apps/composio/relay/port.ts origin ${}${}":
    "Microsoft Graph's own address for a relayed request, our Outlook adapter's own URL with its query moved to parameters, checked against the relay's route table before it is built (OLK3)",
  "adapters/connector/salesforce-oauth/port.ts origin ${}${}":
    "Salesforce's own sign-in, token, revoke and check addresses, on its login host or the org's",
  "adapters/crm/salesforce/port.ts origin ${}${}${}":
    "the person's own Salesforce org's API",
  "adapters/crm/salesforce/port.ts origin ${}/lightning/r/${}/${}/view":
    "a record's page in the person's own Salesforce org",
  "adapters/crm/salesforce/port.ts origin ${}/lightning/r/Lead/${}/view":
    "a lead's page in the person's own Salesforce org",
  "adapters/channel/telegram/wire.ts origin ${}/${}bot${}/${}":
    "Telegram's Bot API",
  "adapters/llm/azure-openai/definition.ts origin ${}/openai/v1/models":
    "the vendor's endpoint, for the doctor's reachability check",
  "adapters/llm/azure-openai/port.ts origin ${}/openai":
    "the vendor's endpoint",
  "adapters/meeting-notes/granola-mcp/oauth.ts origin ${}/.well-known/oauth-protected-resource":
    "the vendor's OAuth discovery",
  "adapters/meeting-notes/granola-mcp/oauth.ts origin ${}/.well-known/oauth-authorization-server":
    "the vendor's OAuth discovery",
  "adapters/payments/shopify-cart/port.ts url /cart/${}": "the shop's own cart",
  "adapters/tickets/ticketmaster-link/port.ts url /search":
    "the vendor's search page",
  "agent/subagents/browser-agent/lib/reading.ts origin ${}${}":
    "a page the browser read, without its query, kept on the run as a key for the pages the screen's second reading released (SRH27); never opened or sent",
  "adapters/video-links/open-graph-video/port.ts origin ${}${}":
    "the video page the person sent, without its query (cold audit 191)",
  "adapters/video-links/youtube/port.ts origin ${}/api/timedtext?":
    "YouTube's captions",
  "adapters/video-links/youtube/port.ts origin ${}/watch?v=${}&hl=en":
    "YouTube's page",
  "adapters/video-links/youtube/port.ts origin ${}/watch?v=${}":
    "YouTube's page",
  "app/_lib/agent-record.ts origin ${}${}":
    "the web app asking the agent inside the deployment's network (`agentOrigin`)",
  // Found once the walk read any path put on an origin (GDV4).
  "agent/lib/schedules/request.ts url ${}":
    "the scheduler asking the agent's own `/internal` routes inside the deployment",
  "compose/flow-route.ts url ${}":
    "the workflow queue route, asked from outside only to prove it is shut",
  "core/bookings/food-sites/driver.ts url ${}": "a food site's own pages",
  "core/browser/commit.ts url ${}":
    "the page a browser step was going to, on its own site",
  "core/commerce/after-sale/recipes.ts url ${}": "a store's own orders page",
  "core/commerce/after-sale/stores.ts url ${}":
    "a store's own order and returns pages",
  "core/ports/booking/deep-link.ts url ${}":
    "a vendor's deep link, held to the vendor's own host",
  "core/telemetry/alerts.ts origin ${}${}":
    "a number, not an address: the drift alert's epoch (`driftEpochOrigin`)",
  "core/commerce/after-sale/recipes.ts origin ${}${}": "a store's own site",
  // Another business's agent, on its own origin (P5): its signed card, and the key set its card's
  // signature names, held to that same origin.
  "adapters/agent-peers/a2a/port.ts origin ${}${}":
    "another agent's card, read on its own origin",
  "adapters/agent-peers/a2a/port.ts url ${}":
    "the key set another agent's card names (`jku`), held to that agent's own origin",
  "core/commerce/fine-print.ts origin ${}/": "a store's own site",
  "core/commerce/fine-print.ts origin ${}${}": "a store's own site",
  "core/commerce/refused-stores.ts origin ${}${}": "a store's own site",
  "core/orchestration/report.ts origin ${}${}":
    "a store's own cart page the browser read, with no query or fragment (`cartLinkOf`, COB6)",
  "scripts/ctl/reach.ts origin ${}${}":
    "the doctor asking our routes from outside, with each kind's sample (`pnpm ctl doctor --public-url`)",
} satisfies Readonly<Record<string, string>>;
