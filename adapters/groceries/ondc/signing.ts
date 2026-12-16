/**
 * ONDC's request signing (decision GRQ11), from ONDC's developer docs read 2026-11-14
 * (registry/signing-verification.md): the body's BLAKE2b-512 digest, base64; a signing string of
 * `(created)`, `(expires)` and `digest` lines; an Ed25519 signature over it with the subscriber's
 * registered key; and an `Authorization: Signature keyId="sub|ukid|ed25519",...` header. The
 * receiver checks the digest, the time window and the signature against the key the registry
 * holds for that subscriber. Keys are base64: a private key as its 32-byte seed or the 64-byte
 * seed-and-public form, a public key as its raw 32 bytes.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import type { KeyObject } from "node:crypto";

/** DER headers that wrap a raw Ed25519 key as PKCS #8 and SPKI. */
const pkcs8Prefix = "302e020100300506032b657004220420";
const spkiPrefix = "302a300506032b6570032100";

export function privateKeyOf(base64: string): KeyObject {
  const raw = Buffer.from(base64, "base64");
  if (raw.length !== 32 && raw.length !== 64)
    throw new Error("An Ed25519 private key is 32 or 64 bytes.");
  return createPrivateKey({
    key: Buffer.concat([Buffer.from(pkcs8Prefix, "hex"), raw.subarray(0, 32)]),
    format: "der",
    type: "pkcs8",
  });
}

export function publicKeyOf(base64: string): KeyObject {
  const raw = Buffer.from(base64, "base64");
  if (raw.length !== 32) throw new Error("An Ed25519 public key is 32 bytes.");
  return createPublicKey({
    key: Buffer.concat([Buffer.from(spkiPrefix, "hex"), raw]),
    format: "der",
    type: "spki",
  });
}

function digestOf(body: string) {
  return createHash("blake2b512").update(body, "utf8").digest("base64");
}

function signingString(created: number, expires: number, digest: string) {
  return `(created): ${String(created)}\n(expires): ${String(expires)}\ndigest: BLAKE-512=${digest}`;
}

export interface Signer {
  readonly subscriberId: string;
  readonly uniqueKeyId: string;
  readonly privateKey: KeyObject;
}

/** The Authorization header for this body, valid from `nowSeconds` for `ttlSeconds`. */
export function authorizationFor(
  signer: Signer,
  body: string,
  nowSeconds: number,
  ttlSeconds = 300
) {
  const created = Math.floor(nowSeconds);
  const expires = created + ttlSeconds;
  const signature = sign(
    null,
    Buffer.from(signingString(created, expires, digestOf(body))),
    signer.privateKey
  ).toString("base64");
  return `Signature keyId="${signer.subscriberId}|${signer.uniqueKeyId}|ed25519",algorithm="ed25519",created="${String(created)}",expires="${String(expires)}",headers="(created) (expires) digest",signature="${signature}"`;
}

export interface ParsedAuthorization {
  readonly subscriberId: string;
  readonly uniqueKeyId: string;
  readonly created: number;
  readonly expires: number;
  readonly signature: string;
}

export function parseAuthorization(header: string): ParsedAuthorization | null {
  if (!header.startsWith("Signature ")) return null;
  const fields = new Map<string, string>();
  for (const match of header.slice(10).matchAll(/([a-zA-Z]+)="([^"]*)"/gu)) {
    if (match[1] && match[2] !== undefined) fields.set(match[1], match[2]);
  }
  const [subscriberId, uniqueKeyId, algorithm] = (
    fields.get("keyId") ?? ""
  ).split("|");
  const created = Number(fields.get("created"));
  const expires = Number(fields.get("expires"));
  const signature = fields.get("signature");
  if (
    !subscriberId ||
    !uniqueKeyId ||
    algorithm !== "ed25519" ||
    fields.get("algorithm") !== "ed25519"
  )
    return null;
  if (!Number.isInteger(created) || !Number.isInteger(expires) || !signature)
    return null;
  return { subscriberId, uniqueKeyId, created, expires, signature };
}

/** Whether this header signs this body with this key, inside its window at `nowSeconds`. */
export function verifies(
  parsed: ParsedAuthorization,
  body: string,
  publicKey: KeyObject,
  nowSeconds: number
) {
  if (nowSeconds < parsed.created - 60 || nowSeconds > parsed.expires)
    return false;
  try {
    return verify(
      null,
      Buffer.from(
        signingString(parsed.created, parsed.expires, digestOf(body))
      ),
      publicKey,
      Buffer.from(parsed.signature, "base64")
    );
  } catch {
    return false;
  }
}
