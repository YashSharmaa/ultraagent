/**
 * SD-JWT, as AP2 carries a mandate (agent protocols, P6; decision AGB-p6-p7-2): an issuer-signed
 * JWT whose chosen claims are replaced by digests of their disclosures, each disclosure a salted
 * `[salt, name, value]` array in base64url, the whole serialised as `<jwt>~<disclosure>~...~` with
 * no key-binding JWT (the IETF's SD-JWT, RFC 9901). The digest is SHA-256, named in `_sd_alg`.
 *
 * Pure: the hash, the signature and the salt are the desk's own `PaymentCrypto` (sha256 in hex,
 * Ed25519 under the ledger's key, 128 random bits), so the JWT's `alg` is `EdDSA` and its `kid` the
 * ledger key's id. AP2 asks a merchant's Checkout JWT for a non-deterministic scheme such as ECDSA;
 * we never sign a Checkout JWT, only the person's open mandate and each payment under it.
 */
import { z } from "zod";
import { base64url } from "../agent-protocols/discovery";
import type { JsonObject } from "../control-plane/types";
import { jsonValueSchema } from "../control-plane/types";
import type { PaymentCrypto } from "./canonical";

/** The SD-JWT media type AP2's verifiable credentials use (RFC 9901's `dc+sd-jwt`). */
export const sdJwtType = "dc+sd-jwt";

const encoder = new TextEncoder();

function text64(value: string) {
  return base64url(encoder.encode(value));
}

function hexBytes(hex: string) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let at = 0; at < bytes.length; at += 1) {
    bytes[at] = Number.parseInt(hex.slice(at * 2, at * 2 + 2), 16);
  }
  return bytes;
}

/** A disclosure's digest: base64url of SHA-256 over its own base64url text (RFC 9901, 4.2.3). */
function digestOf(crypto: PaymentCrypto, disclosure: string) {
  return base64url(hexBytes(crypto.digest(disclosure)));
}

function fromText64(part: string): string | undefined {
  try {
    const standard = part.replaceAll("-", "+").replaceAll("_", "/");
    const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The digests' claim and their algorithm's, named once: RFC 9901's own names. */
const digestsKey = "_sd";
const algorithmKey = "_sd_alg";

/** Outside text as JSON, through `schema`; undefined when it is not that. */
function parsed<T extends z.ZodType>(
  schema: T,
  text: string | undefined
): z.infer<T> | undefined {
  if (text === undefined) return undefined;
  try {
    const read = schema.safeParse(JSON.parse(text));
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}

const headerSchema = z.object({
  alg: z.literal("EdDSA"),
  typ: z.literal(sdJwtType),
  kid: z.string().min(1),
});
const payloadSchema = z.record(z.string(), jsonValueSchema);
const digestsSchema = z.array(z.string());
const disclosureSchema = z.tuple([z.string(), z.string(), jsonValueSchema]);

/**
 * Issue one SD-JWT: `open` claims in the clear, `hidden` claims each behind a disclosure. The
 * digests are sorted, so their order says nothing about the claims'.
 */
export function issueSdJwt(input: {
  readonly crypto: PaymentCrypto;
  readonly open: JsonObject;
  readonly hidden: JsonObject;
}): string {
  const disclosures = Object.entries(input.hidden).map(([name, value]) =>
    text64(JSON.stringify([input.crypto.randomId(), name, value]))
  );
  const header = { alg: "EdDSA", typ: sdJwtType, kid: input.crypto.keyId };
  const payload: JsonObject = {
    ...input.open,
    [digestsKey]: disclosures
      .map((one) => digestOf(input.crypto, one))
      .toSorted(),
    [algorithmKey]: "sha-256",
  };
  const signingInput = `${text64(JSON.stringify(header))}.${text64(JSON.stringify(payload))}`;
  const jwt = `${signingInput}.${input.crypto.sign(signingInput)}`;
  return `${[jwt, ...disclosures].join("~")}~`;
}

export type SdJwtReading =
  | { readonly ok: true; readonly claims: JsonObject; readonly kid: string }
  | {
      readonly ok: false;
      readonly problem: "shape" | "signature" | "disclosure";
    };

/**
 * Check one SD-JWT and give its claims with every disclosure put back: the issuer's signature under
 * the key its `kid` names, and every disclosure's digest among the signed ones, once. A claim a
 * disclosure would add beside one in the clear is refused, as RFC 9901 says.
 */
export function readSdJwt(
  crypto: PaymentCrypto,
  serialised: string
): SdJwtReading {
  if (!serialised.endsWith("~")) return { ok: false, problem: "shape" };
  const [jwt = "", ...disclosures] = serialised.slice(0, -1).split("~");
  const parts = jwt.split(".");
  if (parts.length !== 3) return { ok: false, problem: "shape" };
  const [headerPart = "", payloadPart = "", signature = ""] = parts;
  const header = parsed(headerSchema, fromText64(headerPart));
  const payload = parsed(payloadSchema, fromText64(payloadPart));
  const digests = digestsSchema.safeParse(payload?.[digestsKey]);
  if (
    header === undefined ||
    payload === undefined ||
    payload[algorithmKey] !== "sha-256" ||
    !digests.success
  ) {
    return { ok: false, problem: "shape" };
  }
  if (!crypto.verify(`${headerPart}.${payloadPart}`, signature, header.kid)) {
    return { ok: false, problem: "signature" };
  }
  const signed = new Set(digests.data);
  const shown = new Map(
    Object.entries(payload).filter(
      ([name]) => name !== digestsKey && name !== algorithmKey
    )
  );
  const seen = new Set<string>();
  for (const disclosure of disclosures) {
    const digest = digestOf(crypto, disclosure);
    const item = parsed(disclosureSchema, fromText64(disclosure));
    if (
      !signed.has(digest) ||
      seen.has(digest) ||
      item === undefined ||
      shown.has(item[1])
    ) {
      return { ok: false, problem: "disclosure" };
    }
    seen.add(digest);
    shown.set(item[1], item[2]);
  }
  return { ok: true, claims: Object.fromEntries(shown), kid: header.kid };
}
