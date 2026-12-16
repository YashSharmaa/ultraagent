/**
 * People as aliases scoped to one sitting, never as a stored hash (review finding B7). An alias
 * is a keyed hash of a ref under a key that belongs to the sitting, so the same person reads the
 * same all sitting and differently in the next one; the key comes from the operator token, so a
 * changed token ends every alias with every sitting. It reads no database, so `pnpm ctl` and the
 * API name people the same way.
 */
import { operatorToken } from "@shared/identity/operator-access";

/** A sitting the door let in: its random id, and when its cookie ends. */
export interface ApiSitting {
  readonly id: string;
  readonly expiresAt: number;
}

const aliasAlphabet = "abcdefghijkmnpqrstuvwxyz23456789";

export async function aliasOf(sitting: ApiSitting, ref: string) {
  const token = operatorToken();
  if (!token) throw new Error("The console is off.");
  const subtle = globalThis.crypto.subtle;
  const encoder = new TextEncoder();
  const key = await subtle.importKey(
    "raw",
    encoder.encode(`operator-alias-v1:${token}:${sitting.id}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signed = new Uint8Array(
    await subtle.sign("HMAC", key, encoder.encode(ref))
  );
  let alias = "p";
  for (const byte of signed.slice(0, 9)) {
    alias += aliasAlphabet[byte % aliasAlphabet.length] ?? "a";
  }
  return alias;
}
