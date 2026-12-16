/**
 * Web Bot Auth (agent protocols, P7; AGP12, decision AGB-p6-p7-6): the browser our agent drives
 * signs each request it sends with an HTTP Message Signature (RFC 9421) that names our agent, so a
 * site can tell it is an agent and whose, which is what "no stealth browsing" means said in a
 * protocol. As draft-ietf-webbotauth-httpsig-protocol-01 has it (read 2026-11-25):
 *
 * - three headers: `Signature-Agent`, a Dictionary whose member is our origin as a String,
 *   `Signature-Input` and `Signature`, under one label;
 * - the signature covers `@authority` and that `signature-agent` member, with `created`, `expires`
 *   (at most a day on), `keyid` (the key's JWK thumbprint) and `tag="web-bot-auth"`;
 * - our keys at `/.well-known/http-message-signatures-directory`, a JWKS served as
 *   `application/http-message-signatures-directory+json`, the response itself signed with
 *   `tag="http-message-signatures-directory"` over `@authority;req` and its `Content-Digest`.
 *
 * The key is our agent's own (`AGENT_CARD_SIGNING_KEY`), the one the agent card's key set publishes:
 * both say "this is our agent". Pure, and here beside the ports because the browser adapter signs
 * with it and the discovery channel serves the directory: the signature itself is the caller's,
 * Ed25519 over the bytes.
 */
import type { JsonObject } from "../control-plane/types";

export const webBotAuthPaths = {
  directory: "/.well-known/http-message-signatures-directory",
} as const;

export const directoryMediaType =
  "application/http-message-signatures-directory+json";

/** The label of our one signature on a request. */
const label = "sig1";
const requestTag = "web-bot-auth";
const directoryTag = "http-message-signatures-directory";

/** RFC 9421's `@authority`: the host, lower case, with a port only where it is not the default. */
export function authorityOf(url: string): string | undefined {
  const parsed = URL.parse(url);
  if (parsed === null) return undefined;
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return undefined;
  }
  return parsed.host.toLowerCase();
}

/** A String Item (RFC 9651, 3.3.3): quotes and backslashes escaped, printable ASCII only. */
function stringItem(text: string) {
  if (!/^[\x20-\x7e]*$/u.test(text)) {
    throw new TypeError("A structured string is printable ASCII.");
  }
  return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** Standard base64, with padding, as a Byte Sequence carries it (RFC 9651, 3.3.5). */
function base64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return btoa(binary);
}

const encoder = new TextEncoder();

function params(input: {
  readonly created: number;
  readonly expires: number;
  readonly keyid: string;
  readonly tag: string;
  readonly nonce?: string | undefined;
}) {
  const nonce =
    input.nonce === undefined ? "" : `;nonce=${stringItem(input.nonce)}`;
  return `;created=${String(input.created)};expires=${String(input.expires)};keyid=${stringItem(input.keyid)};alg="ed25519"${nonce};tag=${stringItem(input.tag)}`;
}

/**
 * The three headers for one request, given what signs it. `agent` is our https origin, `keyid` our
 * key's thumbprint, `created` and `expires` seconds since 1970. `nonce`, when given, lets a site
 * refuse a replay (RFC 9421, 7.2.2). Undefined for an address with no authority to sign.
 */
export function signedRequestHeaders(input: {
  readonly url: string;
  readonly agent: string;
  readonly keyid: string;
  readonly created: number;
  readonly expires: number;
  readonly nonce?: string | undefined;
  readonly sign: (bytes: Uint8Array) => Uint8Array;
}) {
  const authority = authorityOf(input.url);
  if (authority === undefined) return undefined;
  const member = stringItem(input.agent);
  const covered = `("@authority" "signature-agent";key="${label}")`;
  const signatureParams = `${covered}${params({ ...input, tag: requestTag })}`;
  const base = [
    `"@authority": ${authority}`,
    `"signature-agent";key="${label}": ${member}`,
    `"@signature-params": ${signatureParams}`,
  ].join("\n");
  const signature = input.sign(encoder.encode(base));
  return {
    "signature-agent": `${label}=${member}`,
    "signature-input": `${label}=${signatureParams}`,
    signature: `${label}=:${base64(signature)}:`,
  };
}

/** Our key directory: a JWKS of the one key, its `kid` its thumbprint, as the draft asks. */
export function keyDirectory(publicJwk: {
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
      },
    ],
  };
}

/**
 * The directory response's own signature (the draft's section 5): over the request's
 * `@authority` and the response's `Content-Digest`, tagged as a directory, so a site can check we
 * hold the key it lists. `contentDigest` is the header's value, `sha-256=:<base64>:`.
 */
export function signedDirectoryHeaders(input: {
  readonly authority: string;
  readonly contentDigest: string;
  readonly keyid: string;
  readonly created: number;
  readonly expires: number;
  readonly sign: (bytes: Uint8Array) => Uint8Array;
}) {
  const covered = `("@authority";req "content-digest")`;
  const signatureParams = `${covered}${params({ ...input, tag: directoryTag })}`;
  const base = [
    `"@authority";req: ${input.authority.toLowerCase()}`,
    `"content-digest": ${input.contentDigest}`,
    `"@signature-params": ${signatureParams}`,
  ].join("\n");
  return {
    "content-digest": input.contentDigest,
    "signature-input": `binding=${signatureParams}`,
    signature: `binding=:${base64(input.sign(encoder.encode(base)))}:`,
  };
}

/** `Content-Digest` (RFC 9530) for a body, given its sha-256 bytes. */
export function contentDigestOf(sha256: Uint8Array) {
  return `sha-256=:${base64(sha256)}:`;
}
