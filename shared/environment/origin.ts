import { filesOriginOf, publicOriginsOf } from "@core/net/origin";
import { env } from "@shared/environment";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";

/** This deployment's public address. It is set, and nothing here guesses it from a request. */
export function applicationOrigin() {
  if (env.BETTER_AUTH_URL) return new URL(env.BETTER_AUTH_URL).origin;

  throw new Error(
    "The application origin is unavailable. Set BETTER_AUTH_URL."
  );
}

/**
 * Where the agent's server is, from anywhere that needs to ask it something. Replicas sit behind
 * the deployment's own network, and the public address does not serve its internal routes.
 */
export function agentOrigin() {
  const inside = readEnvironmentVariable("EVE_NEXT_PRODUCTION_ORIGIN");
  return inside ? new URL(inside).origin : applicationOrigin();
}

/** What this process says about its own addresses, for the one rule in `core/net/origin.ts`. */
function originFacts() {
  let application: string | undefined;
  try {
    application = applicationOrigin();
  } catch {
    application = undefined;
  }
  return {
    application,
    files: readEnvironmentVariable("PUBLIC_FILES_ORIGIN"),
    production: isProductionEnvironment(),
    behindIngress: readEnvironmentVariable("LIVE_TUNNEL") !== undefined,
    webServed: readEnvironmentVariable("WEB_APP_ORIGIN") !== undefined,
    ownTls: readEnvironmentVariable("INGRESS_EDGE") === "own",
  };
}

/**
 * This deployment's address where a person's phone can open it, or undefined (decision LK1). A
 * development run's default, `http://localhost:3000`, is no such address, so nothing links to it:
 * a page goes as a picture and a file goes as itself. `pnpm dev:telegram:tunnel` sets the
 * tunnel's or the edge's https address, so then it is that.
 */
export function publicOrigin() {
  return publicOriginsOf(originFacts()).app;
}

/**
 * The same for the web app's own pages (`/grant`, the memory page, `/trust`, `/waitlist`). A
 * deployment always serves them. Behind a development ingress they open only when the web app
 * runs beside the agent (`WEB_APP_ORIGIN`, set by `pnpm dev:telegram`), because the ingress
 * passes them to it and to nothing else (decision RH3).
 */
export function publicWebOrigin() {
  return publicOriginsOf(originFacts()).web;
}

/**
 * Where a page or a file made for someone opens on a phone: `PUBLIC_FILES_ORIGIN`, a host of its
 * own with no cookie on it, when the deployment has one, otherwise `publicOrigin()` (RH3).
 */
export function publicFilesOrigin() {
  return publicOriginsOf(originFacts()).files;
}

/**
 * Where the vault's one-time link may go: the web app's address, on a deployment or behind our own
 * TLS (the droplet edge). Behind a vendor's edge the ingress keeps the vault closed, because that
 * vendor could read what is typed there (decisions N2 and RH1), so no link is sent to it.
 */
export function publicVaultOrigin() {
  return publicOriginsOf(originFacts()).vault;
}

/**
 * Where a connect link may go: an address of ours a phone opens and that stays the same, so the
 * provider's return to it can be registered (decision RH3). Not a quick tunnel's.
 */
export function publicConnectOrigin() {
  return publicOriginsOf(originFacts()).connect;
}

/**
 * Where a key page's link may go (8G): a connect address, behind our own TLS only, because what is
 * typed there is a secret a vendor's edge could read (N2, RH3).
 */
export function publicKeyOrigin() {
  return publicOriginsOf(originFacts()).keys;
}

/**
 * Where the Link wallet's one-time link may go: the web app's address, on a deployment or with no
 * ingress in front (AF12). Behind a development ingress the wallet's own routes are not passed, so
 * no link that would dead-end is sent (LK6).
 */
export function publicWalletOrigin() {
  return publicOriginsOf(originFacts()).wallet;
}

/** Where a made file's own page links it, phone or not: the files host, or this deployment's. */
export function filesOrigin() {
  return filesOriginOf(originFacts()) ?? applicationOrigin();
}
