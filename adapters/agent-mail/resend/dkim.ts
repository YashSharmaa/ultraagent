/**
 * Whether a message's own DKIM signature by its From domain holds (decision EMC13): its body hash,
 * and its signature against its signer's key in DNS, checked by our side over the bytes that
 * arrived, so who wrote a mail the person sent their agent never rests on a vendor's "pass" that
 * names no domain. What each signature covers, and which ones could speak for the From domain, is
 * `dkimChecks`'. Only rsa-sha256 with a key of at least 1,024 bits (RFC 8301), never a signature
 * past its x=, and never a key in testing mode: anything else, a key that cannot be found and a
 * signature that does not verify prove nothing.
 */
import { createHash, verify } from "node:crypto";
import { dkimChecks } from "@core/ports/mail-arc";
import type { DkimCheck } from "@core/ports/mail-arc";
import { keyFromDns } from "./arc";

/** RFC 8301: a verifier takes no RSA key shorter than this. */
const shortestKeyBits = 1024;

/**
 * The first DKIM signature by `fromDomain`, or a domain it sits under, that holds on `raw` at
 * `nowSeconds`, or undefined. `raw` is one character per byte (latin1).
 */
export async function verifiedDkim(
  raw: string,
  fromDomain: string,
  nowSeconds: number
): Promise<DkimCheck | undefined> {
  for (const check of dkimChecks(raw, fromDomain)) {
    if (check.algorithm !== "rsa-sha256") continue;
    if (check.expiresAt !== undefined && check.expiresAt < nowSeconds) continue;
    const bodyHash = createHash("sha256")
      .update(Buffer.from(check.body, "latin1"))
      .digest("base64");
    if (bodyHash !== check.bodyHash) continue;
    /* oxlint-disable-next-line eslint/no-await-in-loop -- A mail carries one or two signatures, tried in order, and the first that holds is the one. */
    const key = await keyFromDns(check.selector, check.domain, true);
    const bits = key?.asymmetricKeyDetails?.modulusLength ?? 0;
    if (
      key !== undefined &&
      bits >= shortestKeyBits &&
      verify(
        "sha256",
        Buffer.from(check.signed, "latin1"),
        key,
        Buffer.from(check.signature, "base64")
      )
    ) {
      return check;
    }
  }
  return undefined;
}
