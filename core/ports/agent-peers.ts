/**
 * Other agents, reached over A2A (agent protocols, P4 and P5; decisions AGP5, AGP6, AGB-p4-p5-1 to
 * AGB-p4-p5-4). Three things, each through the gate for the person's market:
 *
 * - `find`: another agent's card, read from the domain the person named and verified against the
 *   key set on that same origin (A2A 1.0, section 8.4: a JWS over the card's RFC 8785 form). What
 *   the card says about itself is a hint only: it grants nothing.
 * - `ask`: one message of the person's, sent to that agent's own endpoint after their yes, with our
 *   own signed bearer token, and what it answered.
 * - `verifyCaller`: an agent calling one of our people's handles proves its own https origin with a
 *   short JWT it signed, whose key is in that origin's own key set (AGB-p4-p5-2).
 *
 * The wire (the card's shape, the two bindings, A2A 1.0 and 0.3) is the adapter's; what is here is
 * what both sides of the port agree on, pure. Nothing of the person goes anywhere but in `ask`'s
 * words, which they saw and said yes to.
 */
import { z } from "zod";
import type { PeerFacing } from "../agent-protocols/context-split";
import type { JsonValue } from "../control-plane/types";
import type { Ctl } from "./common";
import { isAddressLiteral, isPrivateName } from "./mail-unsubscribe";

/** No card at the domain, or one that is not an agent card: an answer, not a failure. */
export const peerNotFound = "agent_peers.not_found";
/** A card whose signature, key set or origin does not hold: refused, and said so. */
export const peerUnverified = "agent_peers.unverified";
/** The agent answered with a refusal or something unreadable. */
export const peerRefused = "agent_peers.refused";
/** An inbound caller whose token does not prove its origin. */
export const callerRefused = "agent_peers.caller_refused";

/** The A2A versions we speak, either side. */
export type PeerVersion = "1.0" | "0.3";
/** The two bindings we send over. */
export type PeerBinding = "HTTP+JSON" | "JSONRPC";

/** One public Ed25519 key, as a key set names it (RFC 8037). */
export interface PeerKey {
  readonly kid: string;
  /** The raw public key, base64url. */
  readonly x: string;
}

/** An agent whose card verified on the domain asked for. */
export interface VerifiedPeer {
  /** The domain the person named, as asked: the card's own origin. */
  readonly domain: string;
  /** What the card calls itself: the agent's own words, a hint only. */
  readonly name: string;
  readonly description?: string | undefined;
  /** Where it answers: https, on the domain asked or a name under it. */
  readonly endpoint: string;
  readonly binding: PeerBinding;
  readonly version: PeerVersion;
  /** The skills it lists, by its own id and name, as hints. */
  readonly skills: readonly { readonly id: string; readonly name: string }[];
  /** The key the card is signed with, and every key in its key set. */
  readonly signedWith: PeerKey;
  readonly keys: readonly PeerKey[];
}

/**
 * A task's states, in A2A 0.3's words (1.0's `TASK_STATE_*` spell the same ones). The other agent
 * writes its state, so anything else it writes is `unknown`, never its own words.
 */
export const peerTaskStates = [
  "submitted",
  "working",
  "input-required",
  "auth-required",
  "completed",
  "canceled",
  "failed",
  "rejected",
  "unknown",
] as const;
export type PeerTaskState = (typeof peerTaskStates)[number];

/** A state in 0.3's words as one of ours; 1.0's `CANCELLED` spelling too, and nothing else. */
export function peerTaskStateOf(word: string): PeerTaskState {
  const named = word === "cancelled" ? "canceled" : word;
  return peerTaskStates.find((state) => state === named) ?? "unknown";
}

/**
 * A task or context id another agent gave, kept only short and plain (letters, digits, `.`, `_`,
 * `:` and `-`, as a UUID or a slug is), since it is its own words and goes back to the model.
 */
const peerIdPattern = /^[A-Za-z0-9._:-]{1,128}$/u;

/** The id as given where it is short and plain, otherwise none. */
export function peerIdOf(value: string | undefined) {
  return value !== undefined && peerIdPattern.test(value) ? value : undefined;
}

/** What an agent answered one message with, its words cut to the caller's length. */
export interface PeerReply {
  readonly kind: "message" | "task";
  /** A task's state, one of ours (`peerTaskStateOf`). */
  readonly state?: PeerTaskState | undefined;
  /** Short and plain only (`peerIdOf`). */
  readonly taskId?: string | undefined;
  readonly contextId?: string | undefined;
  /** Every text part it sent back, joined, or empty. Words from outside: screened by the caller. */
  readonly text: string;
}

export interface PeerAsk {
  readonly peer: Pick<VerifiedPeer, "endpoint" | "binding" | "version">;
  /** Our own id for the message, the same on a retry of the same yes. */
  readonly messageId: string;
  readonly text: string;
  /** A conversation or task with this agent to carry on. */
  readonly contextId?: string | undefined;
  readonly taskId?: string | undefined;
  /** Our signed token for this one call (`Authorization: Bearer`). */
  readonly bearer: string;
  readonly maxReplyChars: number;
  /** How long the agent has to answer, and the most its answer may hold. */
  readonly limits: DocumentLimits;
}

export interface PeerCaller {
  /** The caller's own https origin, which its key set proved. */
  readonly origin: string;
  readonly kid: string;
  /** The token's own id, for the caller to refuse a second use of. */
  readonly jti: string;
  /** When the token ends, epoch seconds. */
  readonly expiresAt: number;
}

/** How much one read of a card or a key set may take, from the settings file. */
export interface DocumentLimits {
  readonly maxBytes: number;
  readonly timeoutMs: number;
}

/**
 * A business's Universal Commerce Protocol profile, read from `https://<domain>/.well-known/ucp`
 * (UCP 2026-04-08, the specification's overview: `ucp.services` keyed by service name, each a list
 * of transport bindings; `ucp.capabilities` keyed by capability name). Read only, and a hint only:
 * it grants nothing. What we take from it is the names it lists and where its own A2A agent's card
 * is, which `find` then verifies on that card's own origin like any other (agents round 2, s2).
 */
export interface CommerceProfile {
  readonly domain: string;
  readonly version: string | undefined;
  /** The services it lists, by name (`dev.ucp.shopping`), at most 20. */
  readonly services: readonly string[];
  /** The capabilities it lists, by name (`dev.ucp.shopping.checkout`), at most 50. */
  readonly capabilities: readonly string[];
  /**
   * The hosts whose agent card an A2A binding names, each the domain asked or a name under it, and
   * only where the binding's endpoint is that host's own `/.well-known/agent-card.json`.
   */
  readonly agentHosts: readonly string[];
}

/** Where a business's UCP profile is, on its own origin. */
export const commerceProfilePath = "/.well-known/ucp";

export interface AgentPeersPort {
  find(
    request: { readonly domain: string; readonly limits: DocumentLimits },
    ctl: Ctl
  ): Promise<VerifiedPeer>;
  /** A business's UCP profile at the domain, or `peerNotFound` where it serves none. */
  profile(
    request: { readonly domain: string; readonly limits: DocumentLimits },
    ctl: Ctl
  ): Promise<CommerceProfile>;
  /**
   * One message to another agent. Its request is peer-facing (the context split, AGR-s3-3): a field
   * named for the person's limits, calendar or memory makes this `never`, and nothing compiles.
   */
  ask(request: PeerFacing<PeerAsk>, ctl: Ctl): Promise<PeerReply>;
  verifyCaller(
    request: {
      readonly token: string;
      /** What the token's `aud` must name: the address it called. */
      readonly audience: string;
      readonly nowSeconds: number;
      readonly limits: DocumentLimits;
    },
    ctl: Ctl
  ): Promise<PeerCaller>;
}

// What both sides agree on -------------------------------------------------------------------------

/** The token rules (AGB-p4-p5-2): at most 5 minutes long, a minute's skew either way. */
export const peerTokenRules = {
  lifetimeSeconds: 300,
  skewSeconds: 60,
} as const;

/** Where an origin's key set is, for a caller's token and our own (`/.well-known/jwks.json`). */
export const keySetPath = "/.well-known/jwks.json";
/** Where an agent's card is, on its own origin (A2A 1.0, section 8.2). */
export const agentCardPath = "/.well-known/agent-card.json";

/**
 * A domain the person may name for an agent: a public DNS name, lower case, with a dot, no port, no
 * address literal and no private name. What they typed is trimmed of a scheme or a path by the
 * caller first; anything else is not a domain.
 */
export function peerDomainOf(raw: string): string | undefined {
  let text = raw.trim().toLowerCase();
  if (text.startsWith("https://")) text = text.slice("https://".length);
  text = text.replace(/\/.*$/su, "").replace(/\.+$/u, "");
  if (text.length < 4 || text.length > 253) return undefined;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(text)) {
    return undefined;
  }
  if (isAddressLiteral(text) || isPrivateName(text)) return undefined;
  return text;
}

/** The https origin of a domain, which is all a peer's origin may be. */
export const originOfDomain = (domain: string) => `https://${domain}`;

/** One six-bit value in RFC 4648's URL-safe alphabet. */
function digitOf(value: number) {
  if (value < 26) return String.fromCodePoint(65 + value);
  if (value < 52) return String.fromCodePoint(97 + value - 26);
  if (value < 62) return String(value - 52);
  return value === 62 ? "-" : "_";
}

/** Bytes in base64url with no padding (RFC 7515, section 2). */
export function toBase64url(bytes: Uint8Array): string {
  let out = "";
  for (let at = 0; at < bytes.length; at += 3) {
    const triple =
      ((bytes[at] ?? 0) << 16) |
      ((bytes[at + 1] ?? 0) << 8) |
      (bytes[at + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((bytes.length - at) * 8) / 6));
    for (let index = 0; index < chars; index += 1) {
      out += digitOf((triple >> (18 - 6 * index)) & 63);
    }
  }
  return out;
}

/** A character of RFC 4648's URL-safe alphabet back to its six bits, or -1. */
function valueOfDigit(char: string) {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 97 + 26;
  if (code >= 48 && code <= 57) return code - 48 + 52;
  if (char === "-") return 62;
  return char === "_" ? 63 : -1;
}

/** base64url with no padding back to bytes, or nothing where it is not that. */
export function fromBase64url(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]*$/u.test(text) || text.length % 4 === 1) {
    return undefined;
  }
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    buffer = ((buffer << 6) | valueOfDigit(char)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 255);
    }
  }
  return new Uint8Array(out);
}

const tokenHeaderSchema = z.looseObject({
  alg: z.string(),
  kid: z.string().min(1).max(200).optional(),
  jku: z.string().optional(),
  typ: z.string().optional(),
});
const tokenClaimsSchema = z.looseObject({
  iss: z.string().optional(),
  aud: z.union([z.string(), z.array(z.string()).max(10)]).optional(),
  iat: z.number().int().optional(),
  exp: z.number().int().optional(),
  jti: z.string().optional(),
});

/** One half of a compact JWS, read against its schema, or nothing. */
function halfOf<T extends z.ZodType>(
  schema: T,
  part: string
): z.infer<T> | undefined {
  const bytes = fromBase64url(part);
  if (bytes === undefined) return undefined;
  try {
    const read = schema.safeParse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    );
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}

/** A compact JWS, taken apart: its two JSON halves, what was signed and the signature. */
export interface CompactJws {
  readonly header: z.infer<typeof tokenHeaderSchema>;
  readonly payload: z.infer<typeof tokenClaimsSchema>;
  readonly signingInput: Uint8Array;
  readonly signature: Uint8Array;
}

/** A compact JWS (RFC 7515, section 7.1), or nothing where it is not one. At most 4 KB. */
export function readCompactJws(token: string): CompactJws | undefined {
  if (token.length > 4096) return undefined;
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  const [headerPart = "", payloadPart = "", signaturePart = ""] = parts;
  const header = halfOf(tokenHeaderSchema, headerPart);
  const payload = halfOf(tokenClaimsSchema, payloadPart);
  const signature = fromBase64url(signaturePart);
  if (
    header === undefined ||
    payload === undefined ||
    signature === undefined
  ) {
    return undefined;
  }
  return {
    header,
    payload,
    signingInput: new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    signature,
  };
}

/** Why a caller's token was refused, by a closed code. */
export type PeerTokenFailure =
  | "malformed"
  | "algorithm"
  | "issuer"
  | "key_set"
  | "audience"
  | "time"
  | "id";

/**
 * Whether a caller's token says what it must before any key is fetched (AGB-p4-p5-2): EdDSA; `iss`
 * an https origin on a public name and nothing more; `jku` that origin's own key set, so the key
 * that signs it is the origin's own; `aud` the address called; `iat` and `exp` at most 5 minutes
 * apart with now between them, a minute's skew either way; and a `jti`. The signature itself is the
 * adapter's to check, with the key the key set names.
 */
export function peerTokenHolds(
  token: CompactJws,
  expected: { readonly audience: string; readonly nowSeconds: number }
):
  | {
      readonly ok: true;
      readonly origin: string;
      readonly domain: string;
      readonly kid: string;
      readonly jku: string;
      readonly jti: string;
      readonly expiresAt: number;
    }
  | { readonly ok: false; readonly reason: PeerTokenFailure } {
  const { header, payload } = token;
  if (header.alg !== "EdDSA") return { ok: false, reason: "algorithm" };
  const { kid, jku } = header;
  const { iss, aud, iat, exp, jti } = payload;
  if (kid === undefined) return { ok: false, reason: "malformed" };
  const domain =
    iss?.startsWith("https://") === true ? peerDomainOf(iss) : undefined;
  if (
    iss === undefined ||
    domain === undefined ||
    originOfDomain(domain) !== iss
  ) {
    return { ok: false, reason: "issuer" };
  }
  if (jku !== `${iss}${keySetPath}`) return { ok: false, reason: "key_set" };
  const audiences = aud === undefined ? [] : [aud].flat();
  if (!audiences.includes(expected.audience)) {
    return { ok: false, reason: "audience" };
  }
  if (
    iat === undefined ||
    exp === undefined ||
    exp <= iat ||
    exp - iat > peerTokenRules.lifetimeSeconds ||
    expected.nowSeconds < iat - peerTokenRules.skewSeconds ||
    expected.nowSeconds > exp + peerTokenRules.skewSeconds
  ) {
    return { ok: false, reason: "time" };
  }
  if (jti === undefined || jti.length < 16 || jti.length > 128) {
    return { ok: false, reason: "id" };
  }
  return { ok: true, origin: iss, domain, kid, jku, jti, expiresAt: exp };
}

/**
 * Our own token for one call to another agent, unsigned: its header and claims, and what to sign.
 * The signing is the composition root's key (`agentIdentity`); this is the same shape we accept.
 */
export function peerTokenSigningInput(input: {
  readonly origin: string;
  readonly kid: string;
  readonly audience: string;
  readonly nowSeconds: number;
  readonly jti: string;
}) {
  const encoder = new TextEncoder();
  const header = toBase64url(
    encoder.encode(
      JSON.stringify({
        alg: "EdDSA",
        typ: "JWT",
        kid: input.kid,
        jku: `${input.origin}${keySetPath}`,
      })
    )
  );
  const payload = toBase64url(
    encoder.encode(
      JSON.stringify({
        iss: input.origin,
        aud: input.audience,
        iat: input.nowSeconds,
        exp: input.nowSeconds + peerTokenRules.lifetimeSeconds,
        jti: input.jti,
      })
    )
  );
  return {
    bytes: encoder.encode(`${header}.${payload}`),
    token: (signature: Uint8Array) =>
      `${header}.${payload}.${toBase64url(signature)}`,
  };
}

/**
 * The JSON Canonicalization Scheme (RFC 8785), which an agent card's signature is taken over (A2A
 * 1.0, section 8.4.1): no whitespace, every object's members sorted by their names' UTF-16 code
 * units, strings as ECMAScript's `JSON.stringify` writes them, and numbers in ECMAScript's own
 * shortest form. A number that is not finite has no JSON form, so it fails rather than becomes null.
 */
export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value instanceof Object) {
    // The default sort compares UTF-16 code units, as RFC 8785 section 3.2.3 asks.
    const members = Object.keys(value)
      .toSorted()
      .flatMap((name) => {
        const member = value[name];
        return member === undefined
          ? []
          : [`${JSON.stringify(name)}:${canonicalJson(member)}`];
      });
    return `{${members.join(",")}}`;
  }
  // A literal, a string or a number: ECMAScript's own writing, which RFC 8785 sections 3.2.2.2
  // and 3.2.2.3 name (-0 is written 0). JSON.stringify writes a number it cannot hold as null.
  const written = JSON.stringify(value);
  if (written === "null" && value !== null) {
    throw new RangeError("A number that is not finite has no JSON form.");
  }
  return written;
}
