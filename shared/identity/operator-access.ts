import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";

/**
 * Who may see the operator console, which is nobody's user account. One token from the
 * environment, compared in constant time, and a short-lived signed cookie after it. There is
 * no session table: a cookie is proved by a key derived from the token, so changing the token
 * ends every session at once. Unset, or too short to be worth guessing, means the console
 * does not exist. See docs/architecture.md section 14.
 */

/** Rate limits slow a guess. This is what makes one hopeless, whatever gets past them. */
const shortestToken = 32;
const sessionMs = 30 * 60 * 1000;

export const operatorCookie = {
  name: "ops_session",
  path: "/ops",
  maxAgeSeconds: sessionMs / 1000,
} as const;

const sessionPattern =
  /^v1\.(\d{13,16})\.([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/u;

export function operatorToken() {
  const token = readEnvironmentVariable("OPS_ACCESS_TOKEN");
  return token !== undefined && token.length >= shortestToken
    ? token
    : undefined;
}

function digest(text: string) {
  return createHash("sha256").update(text).digest();
}

/** Hashed first, so neither how long the secret is nor where a guess differs can show. */
export function sameText(left: string, right: string) {
  return timingSafeEqual(digest(left), digest(right));
}

/**
 * A signature over `body` under a key for one purpose alone, derived from the token, or nothing
 * while the console is off: each signed value of the console has its own key, so one can never
 * stand for another, and a new token ends every one of them with the sessions (the notice a
 * founder's change sends back to its page, decision PRG121). It proves only that its signer holds
 * the token, as every sitting does, so a founder's own say is signed under the server's own secret
 * as well (`shared/identity/founder-access.ts`, decision PRG125).
 */
export function operatorMacOf(purpose: string, body: string) {
  const token = operatorToken();
  if (token === undefined) return undefined;
  const key = createHmac("sha256", token).update(purpose).digest();
  return createHmac("sha256", key).update(body).digest("base64url");
}

export function isOperatorToken(given: string) {
  const token = operatorToken();
  return token !== undefined && sameText(given, token);
}

/** For a server's own call on an operator's behalf, as `Authorization: Bearer <token>`. */
export function holdsOperatorBearer(authorization: string | null) {
  return (
    authorization?.startsWith("Bearer ") === true &&
    isOperatorToken(authorization.slice("Bearer ".length))
  );
}

function signature(token: string, body: string) {
  const key = createHmac("sha256", token)
    .update("operator-session-v1")
    .digest();
  return createHmac("sha256", key).update(body).digest("base64url");
}

/** A new session, or nothing when the console is off. The id only ties rows to one sitting. */
export function mintOperatorSession(now: number) {
  const token = operatorToken();
  if (!token) return undefined;
  const id = randomBytes(16).toString("hex");
  const body = `v1.${String(now + sessionMs)}.${id}`;
  return { id, value: `${body}.${signature(token, body)}` };
}

/** The session this cookie proves, or nothing. Whatever else it could be, it is nothing. */
export function readOperatorSession(value: string | undefined, now: number) {
  const token = operatorToken();
  if (!token || value === undefined) return undefined;
  const parts = sessionPattern.exec(value);
  const [, expires, id, given] = parts ?? [];
  if (expires === undefined || id === undefined || given === undefined) {
    return undefined;
  }
  if (!sameText(given, signature(token, `v1.${expires}.${id}`))) {
    return undefined;
  }
  const expiresAt = Number(expires);
  return expiresAt > now && expiresAt <= now + sessionMs
    ? { id, expiresAt }
    : undefined;
}
