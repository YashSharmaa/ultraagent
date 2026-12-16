/**
 * The one way a record, a mandate's terms or a question becomes bytes for a hash or a signature:
 * keys sorted, undefined left out, no whitespace. So the same terms are always the same bytes,
 * whatever order a database hands fields back in (the approach of RFC 8785, for the values we use:
 * strings, safe integers, booleans, null, arrays and plain objects).
 */
import { jsonValueSchema } from "../control-plane/types";
import type { JsonValue } from "../control-plane/types";
import type { KeptValue } from "./types";

/**
 * A domain value as JSON, parsed: `undefined` fields go, and anything JSON cannot carry fails here
 * rather than signing as something else.
 */
export function asJson(value: KeptValue): JsonValue {
  return jsonValueSchema.parse(JSON.parse(JSON.stringify(value)));
}

function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value instanceof Object) {
    const entries = Object.entries(value).toSorted(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** A domain value's canonical text. */
export function canonicalOf(value: KeptValue) {
  return canonicalJson(asJson(value));
}

/**
 * What core needs of cryptography, handed in by the composition root, since core has none of its
 * own (the audit chain does the same). The signing key is the ledger's Ed25519 key, and every
 * signed text starts with its own prefix so it can never pass for a checkpoint or a receipt.
 */
export interface PaymentCrypto {
  /** sha256, lower-case hex. */
  readonly digest: (text: string) => string;
  readonly keyId: string;
  /** Ed25519 over the text, base64url. */
  readonly sign: (text: string) => string;
  readonly verify: (text: string, signature: string, keyId: string) => boolean;
  /** A fresh random id, 128 bits, hex. */
  readonly randomId: () => string;
}
