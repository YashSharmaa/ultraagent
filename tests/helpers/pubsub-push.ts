/**
 * A local stand-in for Google's push signer (GPU2): an RSA key pair made at run time, its key set
 * served as Google's certs endpoint serves it, and Pub/Sub's push envelope with an OIDC token
 * signed by that key. Every address and id is made up, and nothing leaves the process.
 */
import { createSign, generateKeyPairSync } from "node:crypto";
import type { JsonObject } from "@core/control-plane/types";

export const pushAudience =
  "https://push.test.invalid/webhooks/mail-push/google";
export const pushSigner = "gmail-push@push-test.iam.gserviceaccount.com";
export const pushTopic = "projects/push-test/topics/gmail-push";
export const pushSubscription = "projects/push-test/subscriptions/gmail-push";

export const pushEnv = {
  GOOGLE_OAUTH_CLIENT_ID: "push-client",
  GOOGLE_OAUTH_CLIENT_SECRET: "push-secret",
  GMAIL_PUSH_TOPIC: pushTopic,
  GMAIL_PUSH_AUDIENCE: pushAudience,
  GMAIL_PUSH_SERVICE_ACCOUNT: pushSigner,
} as const;

const part = (value: JsonObject) =>
  Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

export function pushSigningKeys(kid = "push-test-key") {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = publicKey.export({ format: "jwk" });
  return {
    kid,
    /** Google's certs endpoint's answer, for this key alone. */
    keySet: { keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] },
    /** A token as Pub/Sub signs it, with any claim or header changed. */
    token(claims: JsonObject = {}, header: JsonObject = {}, now = Date.now()) {
      const seconds = Math.floor(now / 1000);
      const head = part({ alg: "RS256", kid, typ: "JWT", ...header });
      const body = part({
        iss: "https://accounts.google.com",
        aud: pushAudience,
        email: pushSigner,
        email_verified: true,
        iat: seconds,
        exp: seconds + 3600,
        sub: "1234567890",
        ...claims,
      });
      const signer = createSign("RSA-SHA256");
      signer.update(`${head}.${body}`);
      return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
    },
  };
}

/** Pub/Sub's push body for one Gmail ping, as bytes. */
export function pushBody(
  ping: JsonObject = {
    emailAddress: "pat@push.test.invalid",
    historyId: 4242,
  },
  options: { readonly data?: string; readonly subscription?: string } = {}
) {
  const data =
    options.data ??
    Buffer.from(JSON.stringify(ping), "utf8").toString("base64");
  return new TextEncoder().encode(
    JSON.stringify({
      message: {
        data,
        messageId: "1001",
        message_id: "1001",
        publishTime: new Date().toISOString(),
        publish_time: new Date().toISOString(),
      },
      subscription: options.subscription ?? pushSubscription,
    })
  );
}

type KeySet = ReturnType<typeof pushSigningKeys>["keySet"];

/** A fetch that answers Google's certs endpoint, counting each call. */
export function keySetFetch(
  keySet: () => KeySet,
  options: { readonly down?: () => boolean; readonly maxAge?: number } = {}
) {
  const calls = { count: 0 };
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== "https://www.googleapis.com/oauth2/v3/certs") {
      return new Response(null, { status: 404 });
    }
    calls.count += 1;
    if (options.down?.()) return new Response(null, { status: 503 });
    return Response.json(keySet(), {
      headers: {
        "cache-control": `public, max-age=${String(options.maxAge ?? 3600)}`,
      },
    });
  };
  return { fetch, calls };
}
