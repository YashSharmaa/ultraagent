/**
 * Whether a message's ARC chain holds (decision AM10): the newest message signature's body hash
 * and signature, and every seal's signature, each against its signer's key in DNS. The chain's
 * shape and the exact text each signature covers are `arcPlan`'s. A key that cannot be found, a
 * signature that does not verify or an algorithm other than rsa-sha256 is a fail, so nothing is
 * taken on a chain we could not check.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { arcPlan, tagsOf } from "@core/ports/mail-arc";

export type ArcResult =
  | { readonly result: "pass"; readonly sealer: string }
  | { readonly result: "fail" | "none"; readonly reason?: string };

/**
 * The public key a selector names, from its DKIM record. Undefined when there is none to use.
 * `asSigner` is for a message's own DKIM signature (EMC13): a key its domain marks as only being
 * tested (t=y), or as not for sha256 (h=), proves nothing then (RFC 6376, section 3.6.1).
 */
export async function keyFromDns(
  selector: string,
  domain: string,
  asSigner = false
): Promise<KeyObject | undefined> {
  const records = await resolveTxt(`${selector}._domainkey.${domain}`).catch(
    () => []
  );
  for (const chunks of records) {
    const tags = tagsOf(chunks.join(""));
    if ((tags.get("v") ?? "DKIM1") !== "DKIM1") continue;
    if ((tags.get("k") ?? "rsa").toLowerCase() !== "rsa") continue;
    const flags = (tags.get("t") ?? "").split(":").map((flag) => flag.trim());
    const hashes = tags
      .get("h")
      ?.split(":")
      .map((hash) => hash.trim().toLowerCase());
    if (
      asSigner &&
      (flags.includes("y") ||
        (hashes !== undefined && !hashes.includes("sha256")))
    ) {
      continue;
    }
    // An empty p= is a key its owner took back.
    const key = (tags.get("p") ?? "").replaceAll(/\s+/gu, "");
    if (key === "") return undefined;
    try {
      return createPublicKey({
        key: Buffer.from(key, "base64"),
        format: "der",
        type: "spki",
      });
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Check a raw message's ARC chain. `raw` is one character per byte (latin1), so the hashes are
 * over exactly the bytes that arrived.
 */
export async function checkArc(raw: string): Promise<ArcResult> {
  const plan = arcPlan(raw);
  if (plan.outcome === "none") return { result: "none" };
  if (plan.outcome === "fail") return { result: "fail", reason: plan.reason };
  const bodyHash = createHash("sha256")
    .update(Buffer.from(plan.message.body, "latin1"))
    .digest("base64");
  if (bodyHash !== plan.message.bodyHash) {
    return { result: "fail", reason: "body_changed" };
  }
  // Each key once, for a chain whose seals share one.
  const keys = new Map<string, Promise<KeyObject | undefined>>();
  for (const check of [plan.message, ...plan.seals]) {
    if (check.algorithm !== "rsa-sha256") {
      return { result: "fail", reason: "algorithm" };
    }
    const named = `${check.selector}._domainkey.${check.domain}`;
    const pending = keys.get(named) ?? keyFromDns(check.selector, check.domain);
    keys.set(named, pending);
    /* oxlint-disable-next-line eslint/no-await-in-loop -- A chain is a few signatures, checked in order, and the first that fails ends it. */
    const key = await pending;
    if (
      !key ||
      !verify(
        "sha256",
        Buffer.from(check.signed, "latin1"),
        key,
        Buffer.from(check.signature, "base64")
      )
    ) {
      return { result: "fail", reason: "signature" };
    }
  }
  return { result: "pass", sealer: plan.sealer };
}
