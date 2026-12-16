/**
 * Gmail's push, verified in the adapter (decisions GPU2, GPU3): a local key pair stands in for
 * Google's signer, served as its certs endpoint serves it, and a fake Gmail answers the watch,
 * stop and history calls. Every address and id is made up, and nothing leaves the process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { InboundWebhook } from "@core/ports/channel";
import {
  keySetFetch,
  pushAudience,
  pushBody,
  pushEnv,
  pushSigner,
  pushSigningKeys,
  pushSubscription,
  pushTopic,
} from "@tests/helpers/pubsub-push";
import { mailGoogleDefinition } from "../definition";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const signing = pushSigningKeys();

function portWith(
  fetch: typeof globalThis.fetch,
  env: Record<string, string | undefined> = pushEnv
) {
  return mailGoogleDefinition.create({
    env,
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch,
  });
}

function webhookOf(
  authorization: string | undefined,
  body: Uint8Array = pushBody()
): InboundWebhook {
  return {
    method: "POST",
    url: pushAudience,
    headers:
      authorization === undefined
        ? { "content-type": "application/json" }
        : { "content-type": "application/json", authorization },
    body,
  };
}

async function receive(
  webhook: InboundWebhook,
  options: { readonly env?: Record<string, string | undefined> } = {}
) {
  const keys = keySetFetch(() => signing.keySet);
  const port = portWith(keys.fetch, options.env);
  const receipt = await port.receivePush?.(webhook, ctl);
  return { receipt, calls: keys.calls };
}

const bearer = (token: string) => `Bearer ${token}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-24T09:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a push's token, checked before anything is read (GPU2)", () => {
  it("accepts a token Google's key signed for our audience and signer, and hands over only the address and counter", async () => {
    const { receipt } = await receive(webhookOf(bearer(signing.token())));
    expect(receipt).toEqual({
      outcome: "accepted",
      ping: {
        address: "pat@push.test.invalid",
        historyId: "4242",
        publishedAt: Date.parse("2026-11-24T09:00:00Z"),
      },
    });
  });

  it.each<[string, () => string | undefined, number, string]>([
    ["no token", () => undefined, 401, "no_token"],
    ["a token of another kind", () => "Basic abc", 401, "no_token"],
    [
      "three parts that are not base64url",
      () => bearer("a.b!.c"),
      401,
      "bad_token",
    ],
    [
      "alg none",
      () => {
        const [head, body] = signing.token({}, { alg: "none" }).split(".");
        return bearer(`${head ?? ""}.${body ?? ""}.AAAA`);
      },
      401,
      "bad_token",
    ],
    [
      "HS256",
      () => bearer(signing.token({}, { alg: "HS256" })),
      401,
      "bad_token",
    ],
    [
      "an unknown key",
      () => bearer(signing.token({}, { kid: "other" })),
      401,
      "bad_token",
    ],
    [
      "a bad signature",
      () => bearer(pushSigningKeys().token()),
      401,
      "bad_token",
    ],
    [
      "a payload changed after signing",
      () => {
        const [head, , signature] = signing.token().split(".");
        const changed = Buffer.from(
          JSON.stringify({
            iss: "https://accounts.google.com",
            aud: pushAudience,
            email: pushSigner,
            email_verified: true,
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 7200,
          })
        ).toString("base64url");
        return bearer(`${head ?? ""}.${changed}.${signature ?? ""}`);
      },
      401,
      "bad_token",
    ],
    [
      "a wrong issuer",
      () => bearer(signing.token({ iss: "https://evil.test" })),
      401,
      "bad_token",
    ],
    [
      "a wrong audience",
      () => bearer(signing.token({ aud: "https://elsewhere.test/hook" })),
      403,
      "wrong_audience",
    ],
    [
      "an audience with a trailing slash",
      () => bearer(signing.token({ aud: `${pushAudience}/` })),
      403,
      "wrong_audience",
    ],
    [
      "a wrong signer",
      () =>
        bearer(
          signing.token({ email: "someone@else.iam.gserviceaccount.com" })
        ),
      403,
      "wrong_signer",
    ],
    [
      "an unverified signer",
      () => bearer(signing.token({ email_verified: false })),
      403,
      "wrong_signer",
    ],
    [
      "an expired token",
      () => bearer(signing.token({ exp: Math.floor(Date.now() / 1000) - 120 })),
      401,
      "bad_token",
    ],
    [
      "a token issued in the future",
      () => bearer(signing.token({ iat: Math.floor(Date.now() / 1000) + 120 })),
      401,
      "bad_token",
    ],
  ])("refuses %s", async (_name, authorization, status, reason) => {
    const { receipt } = await receive(webhookOf(authorization()));
    expect(receipt).toEqual({ outcome: "rejected", status, reason });
  });

  it("holds an expiry within its skew", async () => {
    const { receipt } = await receive(
      webhookOf(
        bearer(signing.token({ exp: Math.floor(Date.now() / 1000) - 30 }))
      )
    );
    expect(receipt?.outcome).toBe("accepted");
  });

  it("refuses another subscription where one is set", async () => {
    const env = { ...pushEnv, GMAIL_PUSH_SUBSCRIPTION: pushSubscription };
    const ok = await receive(webhookOf(bearer(signing.token())), { env });
    expect(ok.receipt?.outcome).toBe("accepted");
    const other = await receive(
      webhookOf(
        bearer(signing.token()),
        pushBody(undefined, { subscription: "projects/x/subscriptions/y" })
      ),
      { env }
    );
    expect(other.receipt).toEqual({
      outcome: "rejected",
      status: 403,
      reason: "wrong_subscription",
    });
  });

  it.each<[string, Uint8Array]>([
    ["data that is not base64", pushBody(undefined, { data: "not base64!" })],
    [
      "data that is not JSON",
      pushBody(undefined, { data: Buffer.from("hello").toString("base64") }),
    ],
    ["no address", pushBody({ historyId: 1 })],
    ["no counter", pushBody({ emailAddress: "pat@push.test.invalid" })],
    [
      "a counter that is not digits",
      pushBody({ emailAddress: "pat@push.test.invalid", historyId: "12a" }),
    ],
    ["a body that is not an envelope", new TextEncoder().encode("{}")],
  ])("refuses a verified push with %s as 400", async (_name, body) => {
    const { receipt } = await receive(webhookOf(bearer(signing.token()), body));
    expect(receipt).toEqual({
      outcome: "rejected",
      status: 400,
      reason: "bad_shape",
    });
  });

  it("names no address in what it refuses", async () => {
    const { receipt } = await receive(
      webhookOf(
        bearer(signing.token({ email: "pat@push.test.invalid" })),
        pushBody()
      )
    );
    expect(JSON.stringify(receipt)).not.toContain("pat@push.test.invalid");
  });
});

describe("Google's keys, cached on the instance (GPU2)", () => {
  it("fetches the key set once for 50 pushes", async () => {
    const keys = keySetFetch(() => signing.keySet);
    const port = portWith(keys.fetch);
    for (let at = 0; at < 50; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- In order, as Pub/Sub delivers them.
      const receipt = await port.receivePush?.(
        webhookOf(bearer(signing.token())),
        ctl
      );
      expect(receipt?.outcome).toBe("accepted");
    }
    expect(keys.calls.count).toBe(1);
  });

  it("sends for the set again on an unknown key at most once a minute", async () => {
    const keys = keySetFetch(() => signing.keySet);
    const port = portWith(keys.fetch);
    await port.receivePush?.(webhookOf(bearer(signing.token())), ctl);
    vi.setSystemTime(Date.now() + 61_000);
    const stranger = webhookOf(bearer(signing.token({}, { kid: "rotated" })));
    await port.receivePush?.(stranger, ctl);
    await port.receivePush?.(stranger, ctl);
    expect(keys.calls.count).toBe(2);
    vi.setSystemTime(Date.now() + 61_000);
    await port.receivePush?.(stranger, ctl);
    expect(keys.calls.count).toBe(3);
  });

  it("verifies on a warm cache with Google's keys down, and answers 503 on a cold one", async () => {
    let down = false;
    const keys = keySetFetch(() => signing.keySet, {
      down: () => down,
      maxAge: 600,
    });
    const port = portWith(keys.fetch);
    expect(
      (await port.receivePush?.(webhookOf(bearer(signing.token())), ctl))
        ?.outcome
    ).toBe("accepted");
    down = true;
    expect(
      (await port.receivePush?.(webhookOf(bearer(signing.token())), ctl))
        ?.outcome
    ).toBe("accepted");
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect(
      await port.receivePush?.(webhookOf(bearer(signing.token())), ctl)
    ).toEqual({
      outcome: "rejected",
      status: 503,
      reason: "keys_unavailable",
    });
    const cold = portWith(
      keySetFetch(() => signing.keySet, { down: () => true }).fetch
    );
    expect(
      await cold.receivePush?.(webhookOf(bearer(signing.token())), ctl)
    ).toEqual({
      outcome: "rejected",
      status: 503,
      reason: "keys_unavailable",
    });
  });
});

function fakeGmail(history: () => Response) {
  const seen: { method: string; path: string; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const sent = z.string().safeParse(init?.body);
    const body = sent.success
      ? jsonObjectSchema.safeParse(JSON.parse(sent.data)).data
      : undefined;
    seen.push({
      method: init?.method ?? "GET",
      path: `${url.pathname}${url.search}`,
      body,
    });
    if (url.host !== "gmail.googleapis.com") {
      return new Response(null, { status: 404 });
    }
    if (url.pathname.endsWith("/profile")) {
      return Response.json({
        emailAddress: "pat@push.test.invalid",
        historyId: "40",
      });
    }
    if (url.pathname.endsWith("/watch")) {
      return Response.json({ historyId: "41", expiration: "1764579600000" });
    }
    if (url.pathname.endsWith("/stop"))
      return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/history")) return history();
    return new Response(null, { status: 404 });
  };
  return { fetch, seen };
}

describe("the watch, stop and history calls on the wire (GPU3)", () => {
  const access = { accessToken: "ya29.push-fake" };

  it("reads the profile, then watches the inbox on our topic", async () => {
    const gmail = fakeGmail(() => Response.json({}));
    const port = portWith(gmail.fetch);
    expect(await port.watchInbox?.({ access }, ctl)).toEqual({
      address: "pat@push.test.invalid",
      historyId: "41",
      expiresAt: 1_764_579_600_000,
    });
    expect(gmail.seen.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /gmail/v1/users/me/profile",
      "POST /gmail/v1/users/me/watch",
    ]);
    expect(gmail.seen[1]?.body).toEqual({
      topicName: pushTopic,
      labelIds: ["INBOX"],
      labelFilterBehavior: "include",
    });
  });

  it("stops the watch", async () => {
    const gmail = fakeGmail(() => Response.json({}));
    await portWith(gmail.fetch).stopWatch?.({ access }, ctl);
    expect(gmail.seen.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /gmail/v1/users/me/stop",
    ]);
  });

  it("asks the history for new inbox messages only, and says only whether there were any", async () => {
    const gmail = fakeGmail(() =>
      Response.json({
        history: [{ id: "50", messagesAdded: [{ message: { id: "m9" } }] }],
        historyId: "55",
      })
    );
    const port = portWith(gmail.fetch);
    expect(
      await port.inboxAddedSince?.({ access, historyId: "41" }, ctl)
    ).toEqual({
      added: true,
      historyId: "55",
    });
    const asked = new URL(`https://x${gmail.seen[0]?.path ?? ""}`);
    expect(asked.pathname).toBe("/gmail/v1/users/me/history");
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      startHistoryId: "41",
      historyTypes: "messageAdded",
      labelId: "INBOX",
      maxResults: "10",
    });
    const quiet = portWith(
      fakeGmail(() => Response.json({ historyId: "56" })).fetch
    );
    expect(
      await quiet.inboxAddedSince?.({ access, historyId: "55" }, ctl)
    ).toEqual({
      added: false,
      historyId: "56",
    });
  });

  it("reads a counter too old as expired", async () => {
    const port = portWith(
      fakeGmail(() => new Response(null, { status: 404 })).fetch
    );
    expect(
      await port.inboxAddedSince?.({ access, historyId: "1" }, ctl)
    ).toEqual({
      expired: true,
    });
  });

  it("offers no push without its wiring", async () => {
    const gmail = fakeGmail(() => Response.json({}));
    const port = portWith(gmail.fetch, {
      GOOGLE_OAUTH_CLIENT_ID: "c",
      GOOGLE_OAUTH_CLIENT_SECRET: "s",
    });
    expect(port.pushReady?.()).toBe(false);
    await expect(port.watchInbox?.({ access }, ctl)).rejects.toBeInstanceOf(
      PortError
    );
    await expect(
      port.receivePush?.(webhookOf(bearer(signing.token())), ctl)
    ).rejects.toBeInstanceOf(PortError);
    expect(gmail.seen).toEqual([]);
    expect(portWith(gmail.fetch).pushReady?.()).toBe(true);
  });
});
