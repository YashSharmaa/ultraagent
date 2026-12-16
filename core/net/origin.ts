/**
 * Whether a phone anywhere can open an address of ours (decision LK1), and the one rule for which
 * of our addresses a link in chat may use (decision RH3). A link to this machine, a private
 * network or a name only this network knows is a dead link in someone's chat ("This site can't
 * be reached"), so nothing sends one: an address has to be https on a public name. Pure: the
 * environment is read in `shared/environment/origin.ts`, and handed in here.
 */

const privateHost =
  /^(?:localhost|.*\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|\[f[cd][0-9a-f:]*\]|\[fe80:[0-9a-f:]*\]|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa|[^.]+)$/iu;

/** The origin of an address a phone can open, or undefined for one it cannot. */
export function phoneReachableOrigin(address: string | undefined) {
  if (address === undefined) return undefined;
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" || privateHost.test(url.hostname)) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

/** What a deployment says about its own addresses, read from its environment by the caller. */
export interface OriginFacts {
  /** `BETTER_AUTH_URL`: where every link starts and every OAuth return comes back to. */
  readonly application: string | undefined;
  /** `PUBLIC_FILES_ORIGIN`: a host of its own for pages and files made for someone. */
  readonly files: string | undefined;
  /** A production server, which always runs the web app beside it (compose.yaml's `web`). */
  readonly production: boolean;
  /**
   * A development run behind an ingress (`LIVE_TUNNEL`), which passes the web app's pages only
   * when one runs beside the agent (`WEB_APP_ORIGIN`). A development run with no ingress in front
   * serves whatever its own address serves.
   */
  readonly behindIngress: boolean;
  readonly webServed: boolean;
  /**
   * Who ends TLS in front (`INGRESS_EDGE`): our own Caddy (the droplet edge, or compose.yaml's
   * own ingress, which states `own`), or a vendor's edge, which can read what is typed into a page
   * (a host behind a vendor's tunnel, whose compose.tunnel.yaml states `vendor`).
   */
  readonly ownTls: boolean;
}

export interface PublicOrigins {
  /** Where the agent's own routes open on a phone: pages, files, the live view, rights links. */
  readonly app: string | undefined;
  /** Where the web app's pages open on a phone: `/grant`, the memory page, `/trust`. */
  readonly web: string | undefined;
  /** Where a page or file made for someone opens: its own host, or the app's. */
  readonly files: string | undefined;
  /**
   * Where the vault opens: the web app's address, only on positive proof that this deployment
   * serves `/vault`: our own TLS in front (`ownTls`), or a development run with no ingress, which
   * serves whatever its own address does. A production server alone is no proof: a host
   * behind a vendor's edge refuses `/vault` (deploy/au-host/Caddyfile), and its dock's Vault and
   * any vault link led to an empty 404 (the site audit of 2026-11-28).
   */
  readonly vault: string | undefined;
  /**
   * Where a connect link may send someone: an address that stays the same, so the provider's
   * return to it can be registered. A quick tunnel's name is new on every start, so never there.
   */
  readonly connect: string | undefined;
  /**
   * Where a page that takes a key typed as a secret may send someone (8G, P4's `key` kind): a
   * connect address, and only behind our own TLS, as the vault's is (N2, RH3).
   */
  readonly keys: string | undefined;
  /**
   * Where a wallet's one-time link may go (decision LK6, AF12): the web app's address on a
   * deployment or with no ingress in front. Behind a development ingress, never: the grant sends
   * the browser on to `/api/link` and the wallet's own return, which no ingress row passes.
   */
  readonly wallet: string | undefined;
}

/** The names a quick tunnel hands out, new on every start. */
const ephemeralHost =
  /\.(?:trycloudflare\.com|ngrok-free\.app|ngrok-free\.dev|ngrok\.io)$/iu;

/** Whether an address is a quick tunnel's, which no provider's return can be registered for. */
export function isEphemeralOrigin(origin: string) {
  try {
    return ephemeralHost.test(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/**
 * Which of our addresses a phone can open (decision RH3). A files host that is set but cannot be
 * opened is none, rather than the app's address in its place: a deployment that named one meant
 * made things to live apart from the vault's cookie, and the doctor names it.
 */
export function publicOriginsOf(facts: OriginFacts): PublicOrigins {
  const app = phoneReachableOrigin(facts.application);
  const web =
    app !== undefined &&
    (facts.production || !facts.behindIngress || facts.webServed)
      ? app
      : undefined;
  const files =
    facts.files === undefined ? app : phoneReachableOrigin(facts.files);
  const vault =
    web !== undefined &&
    (facts.ownTls || (!facts.production && !facts.behindIngress))
      ? web
      : undefined;
  const connect =
    app !== undefined && !isEphemeralOrigin(app) ? app : undefined;
  const keys =
    connect !== undefined &&
    (facts.production || !facts.behindIngress || facts.ownTls)
      ? connect
      : undefined;
  const wallet = facts.production || !facts.behindIngress ? web : undefined;
  return { app, web, files, vault, connect, keys, wallet };
}

/**
 * Where a made file opens, as its own page links it: the files host when one is set, otherwise
 * this deployment's own address. Not checked for a phone: that is `publicOriginsOf`.
 */
export function filesOriginOf(
  facts: Pick<OriginFacts, "application" | "files">
) {
  const files = facts.files ?? facts.application;
  if (files === undefined) return undefined;
  try {
    return new URL(files).origin;
  } catch {
    return undefined;
  }
}
