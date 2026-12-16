/**
 * Gmail's push, as Cloud Pub/Sub delivers it to a push subscription with an OIDC token (decision
 * GPU2), read from Google's guides: "Push notifications" for the Gmail API (the message's `data` is
 * base64 JSON of `emailAddress` and `historyId`) and Pub/Sub's "Authenticate push subscriptions"
 * (a Google-signed RS256 JWT in `Authorization: Bearer`, its `aud` the audience the subscription
 * names, its `email` the subscription's service account, checked against Google's published keys).
 *
 * It fails closed: anything it cannot prove is refused with a closed code, and nothing from the
 * token or the body is ever put in an error or a log. The key set is cached on the instance, never
 * at module level, and refetched at most once a minute for a key it has not seen.
 */
import { createPublicKey, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { z } from "zod";
import type { InboundWebhook } from "@core/ports/channel";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { MailPushReceipt, MailPushRefusal } from "@core/ports/mail";

/** Google's signing keys for the tokens it issues, Pub/Sub's push tokens among them. */
const googleKeysUrl = "https://www.googleapis.com/oauth2/v3/certs";
/** Either form Google's guide says an ID token's issuer takes. */
const issuers: ReadonlySet<string> = new Set([
  "https://accounts.google.com",
  "accounts.google.com",
]);
/** A clock a little out on either side. */
const skewMs = 60_000;
/** The key set's own `max-age`, held between these. */
const keysAtLeastMs = 5 * 60_000;
const keysAtMostMs = 6 * 60 * 60_000;
/** A key not seen yet sends for the set again, at most this often. */
const refetchEveryMs = 60_000;
const keysCallMs = 5_000;

export interface PushSettings {
  /** The exact URL the subscription's token is signed for. */
  readonly audience: string;
  /** The service account the subscription signs as. */
  readonly serviceAccount: string;
  /** Where set, the one subscription that may push here. */
  readonly subscription: string | undefined;
}

/** A compact JWT: three base64url parts. */
const bearerJwt = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/u;

const headerSchema = z.looseObject({
  alg: z.literal("RS256"),
  kid: z.string().min(1).max(200),
});

const claimsSchema = z.looseObject({
  iss: z.string(),
  aud: z.string(),
  email: z.string(),
  email_verified: z.boolean(),
  exp: z.number(),
  iat: z.number(),
});

const keySetSchema = z.looseObject({
  keys: z.array(
    z.looseObject({
      kid: z.string().min(1),
      kty: z.literal("RSA"),
      n: z.string().min(1),
      e: z.string().min(1),
    })
  ),
});

const envelopeSchema = z.looseObject({
  message: z.looseObject({
    data: z.string().min(1),
    publishTime: z.string().optional(),
  }),
  subscription: z.string().min(1),
});

const pingSchema = z.looseObject({
  emailAddress: z.email().max(320),
  historyId: z
    .union([z.number().int().nonnegative(), z.string()])
    .transform(String)
    .pipe(z.string().regex(/^\d{1,20}$/u)),
});

const base64 = /^[A-Za-z0-9+/_-]+={0,2}$/u;

/** JSON read against its schema, or undefined for text that is not JSON or not that. */
function readJson<T>(schema: z.ZodType<T>, text: string): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function partOf<T>(schema: z.ZodType<T>, part: string) {
  return readJson(schema, Buffer.from(part, "base64url").toString("utf8"));
}

/** Whether the signature over `signed` holds for `key`. Anything that cannot be checked does not. */
function signatureHolds(signed: string, signature: string, key: KeyObject) {
  try {
    return verify(
      "RSA-SHA256",
      Buffer.from(signed, "utf8"),
      key,
      Buffer.from(signature, "base64url")
    );
  } catch {
    return false;
  }
}

function maxAgeOf(response: Response) {
  const named = /max-age=(\d+)/u.exec(
    response.headers.get("cache-control") ?? ""
  );
  const seconds = named?.[1] === undefined ? 0 : Number(named[1]);
  return Math.min(keysAtMostMs, Math.max(keysAtLeastMs, seconds * 1000));
}

const refused = (
  status: 400 | 401 | 403 | 503,
  reason: MailPushRefusal
): MailPushReceipt => ({ outcome: "rejected", status, reason });

/** The verifier one adapter instance holds, with its own cache of Google's keys. */
export function createPushVerifier(deps: AdapterDeps) {
  let cached:
    | { readonly keys: ReadonlyMap<string, KeyObject>; readonly until: number }
    | undefined;
  let fetchedAt = Number.NEGATIVE_INFINITY;

  /** The key set, fetched now. Undefined when it could not be had or read. */
  async function fetchKeys(ctl: Ctl) {
    fetchedAt = deps.now();
    try {
      const response = await deps.fetch(googleKeysUrl, {
        headers: { accept: "application/json" },
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(keysCallMs)]),
      });
      if (!response.ok) return undefined;
      const set = readJson(keySetSchema, await response.text());
      if (!set) return undefined;
      const keys = new Map<string, KeyObject>();
      for (const jwk of set.keys) {
        try {
          keys.set(
            jwk.kid,
            createPublicKey({
              key: { kty: "RSA", n: jwk.n, e: jwk.e },
              format: "jwk",
            })
          );
        } catch {
          // A key that does not parse signs nothing here.
        }
      }
      cached = { keys, until: deps.now() + maxAgeOf(response) };
      return cached;
    } catch {
      return undefined;
    }
  }

  /** The key for `kid`, `missing` for one Google does not publish, or `unavailable`. */
  async function keyFor(kid: string, ctl: Ctl) {
    const now = deps.now();
    const fresh =
      cached !== undefined && cached.until > now ? cached : undefined;
    const known = fresh?.keys.get(kid);
    if (known) return known;
    if (fresh && now - fetchedAt < refetchEveryMs) return "missing" as const;
    const fetched = await fetchKeys(ctl);
    if (!fetched) {
      // Keys down: a set still in date answers for what it holds.
      if (!fresh) return "unavailable" as const;
      return fresh.keys.get(kid) ?? ("missing" as const);
    }
    return fetched.keys.get(kid) ?? ("missing" as const);
  }

  return async function receivePush(
    webhook: InboundWebhook,
    settings: PushSettings,
    ctl: Ctl
  ): Promise<MailPushReceipt> {
    const authorization = Object.entries(webhook.headers).find(
      ([name]) => name.toLowerCase() === "authorization"
    )?.[1];
    if (authorization === undefined || !/^Bearer\s/u.test(authorization)) {
      return refused(401, "no_token");
    }
    const token = bearerJwt.exec(authorization.slice("Bearer ".length).trim());
    const [, headerPart, payloadPart, signaturePart] = token ?? [];
    if (
      headerPart === undefined ||
      payloadPart === undefined ||
      signaturePart === undefined
    ) {
      return refused(401, "bad_token");
    }
    const header = partOf(headerSchema, headerPart);
    if (!header) return refused(401, "bad_token");
    const key = await keyFor(header.kid, ctl);
    if (key === "unavailable") return refused(503, "keys_unavailable");
    if (key === "missing") return refused(401, "bad_token");
    if (!signatureHolds(`${headerPart}.${payloadPart}`, signaturePart, key)) {
      return refused(401, "bad_token");
    }
    const claims = partOf(claimsSchema, payloadPart);
    if (!claims || !issuers.has(claims.iss)) return refused(401, "bad_token");
    const now = deps.now();
    if (
      !(claims.exp * 1000 > now - skewMs) ||
      !(claims.iat * 1000 <= now + skewMs)
    ) {
      return refused(401, "bad_token");
    }
    if (claims.aud !== settings.audience) {
      return refused(403, "wrong_audience");
    }
    if (claims.email !== settings.serviceAccount || !claims.email_verified) {
      return refused(403, "wrong_signer");
    }
    const envelope = readJson(
      envelopeSchema,
      Buffer.from(webhook.body).toString("utf8")
    );
    if (!envelope) return refused(400, "bad_shape");
    if (
      settings.subscription !== undefined &&
      envelope.subscription !== settings.subscription
    ) {
      return refused(403, "wrong_subscription");
    }
    const data = envelope.message.data;
    if (!base64.test(data)) return refused(400, "bad_shape");
    const ping = readJson(
      pingSchema,
      Buffer.from(
        data,
        data.includes("-") || data.includes("_") ? "base64url" : "base64"
      ).toString("utf8")
    );
    if (!ping) return refused(400, "bad_shape");
    const published = Date.parse(envelope.message.publishTime ?? "");
    return {
      outcome: "accepted",
      ping: {
        address: ping.emailAddress,
        historyId: ping.historyId,
        publishedAt: Number.isFinite(published) ? published : undefined,
      },
    };
  };
}
