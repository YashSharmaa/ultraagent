/**
 * Web Bot Auth on every request the browser sends (agent protocols, P7; AGP12, AGB-p6-p7-6). A
 * context route registered after the request policy's runs before it (Playwright runs matching
 * routes newest first): it adds the three signature headers for the request's own authority and
 * falls back, so the policy then decides the request as before, with the headers on. A websocket
 * is not signed (the context's route never sees one), nor is anything but http and https.
 *
 * The key is our agent's own Ed25519 key, `AGENT_CARD_SIGNING_KEY` (base64 of a 32-byte seed), the
 * one our agent card's key set and our key directory publish. Without it the browser runs unsigned,
 * as it did before P7. Nothing here logs a header, a signature or an address.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
} from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { BrowserContext } from "playwright-core";
import { signedRequestHeaders } from "@core/ports/web-bot-auth";

/** Where a raw Ed25519 seed goes in a PKCS8 document (RFC 8410), in hex. */
const ed25519Pkcs8Prefix = "302e020100300506032b657004220420";

export interface BotSigner {
  readonly keyid: string;
  sign(bytes: Uint8Array): Uint8Array;
}

/** The signer for a seed, or none where there is no seed or it is not 32 bytes. */
export function botSignerOf(
  seedText: string | undefined
): BotSigner | undefined {
  if (seedText === undefined) return undefined;
  const seed = Buffer.from(seedText, "base64");
  if (seed.length !== 32) return undefined;
  const privateKey: KeyObject = createPrivateKey({
    key: Buffer.concat([Buffer.from(ed25519Pkcs8Prefix, "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });
  const spki = createPublicKey(privateKey).export({
    format: "der",
    type: "spki",
  });
  const x = spki.subarray(-32).toString("base64url");
  // RFC 7638's thumbprint over the required members in order (RFC 8037 for an OKP key).
  const keyid = createHash("sha256")
    .update(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`)
    .digest("base64url");
  return {
    keyid,
    sign: (bytes) => new Uint8Array(sign(null, bytes, privateKey)),
  };
}

/** Signs every http and https request `context` sends, from now on. */
export async function signRequests(
  context: BrowserContext,
  input: {
    readonly signer: BotSigner;
    readonly agent: string;
    readonly seconds: number;
    readonly now: () => number;
  }
) {
  await context.route("**/*", async (route) => {
    const request = route.request();
    const created = Math.floor(input.now() / 1000);
    const signed = signedRequestHeaders({
      url: request.url(),
      agent: input.agent,
      keyid: input.signer.keyid,
      created,
      expires: created + input.seconds,
      nonce: randomBytes(16).toString("base64url"),
      sign: (bytes) => input.signer.sign(bytes),
    });
    if (signed === undefined) {
      await route.fallback();
      return;
    }
    // Every header the request had, as Chromium would send it (an HTTP/2 pseudo-header is not one).
    const own = Object.entries(await request.allHeaders()).filter(
      ([name]) => !name.startsWith(":")
    );
    await route.fallback({
      headers: { ...Object.fromEntries(own), ...signed },
    });
  });
}
