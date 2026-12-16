import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import { simulatorDefinition } from "../definition";
import {
  createSimulatorPort,
  signatureHeader,
  signPayload,
  timestampHeader,
} from "../port";

const secret = "test-secret";
const now = Date.parse("2026-11-04T12:00:00Z");
const ctl = { market: "dev", signal: new AbortController().signal };

function port(fetchImpl: typeof fetch = () => Promise.resolve(new Response())) {
  return createSimulatorPort({
    env: { SIMULATOR_WEBHOOK_SECRET: secret },
    fetch: fetchImpl,
    now: () => now,
    routeFor: () => {
      throw new Error("unused");
    },
  });
}

const valid = {
  eventId: "e1",
  conversationId: "c1",
  messageId: "m1",
  senderId: "s1",
  text: "hello",
  callbackUrl: "http://127.0.0.1:7777/cb",
  occurredAt: "2026-11-04T12:00:00.000Z",
};

function webhook(
  payload: Readonly<Record<string, string | boolean>> = valid,
  options: { secret?: string; at?: number } = {}
) {
  return signedBytes(JSON.stringify(payload), options);
}

function signedBytes(
  text: string,
  options: { secret?: string; at?: number } = {}
) {
  const body = new TextEncoder().encode(text);
  const timestamp = String(options.at ?? now);
  return {
    method: "POST",
    url: "http://127.0.0.1/webhooks/simulator",
    body,
    headers: {
      [timestampHeader]: timestamp,
      [signatureHeader]: signPayload(options.secret ?? secret, timestamp, body),
    },
  };
}

describe("simulator webhooks", () => {
  it("turns a signed webhook into a neutral event", async () => {
    const receipt = await port().receiveWebhook(webhook(), ctl);
    expect(receipt).toMatchObject({
      outcome: "accepted",
      events: [
        {
          type: "message.in",
          eventId: "e1",
          senderId: "s1",
          text: "hello",
          transport: "simulator",
          conversation: {
            channel: "simulator",
            conversationId: "c1",
            deliveryHint: valid.callbackUrl,
          },
        },
      ],
    });
  });

  it("carries a verified phone and timezone only when given", async () => {
    const receipt = await port().receiveWebhook(
      webhook({ ...valid, verifiedPhone: "+4915112345678", timezone: "UTC" }),
      ctl
    );
    expect(receipt).toMatchObject({
      events: [{ verifiedPhone: "+4915112345678", timezone: "UTC" }],
    });
    const plain = await port().receiveWebhook(webhook(), ctl);
    expect(plain).toMatchObject({
      events: [{ verifiedPhone: undefined, timezone: undefined }],
    });
  });

  it("rejects a forged signature", async () => {
    expect(
      await port().receiveWebhook(webhook(valid, { secret: "wrong" }), ctl)
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("rejects a body changed after signing", async () => {
    const signed = webhook();
    expect(
      await port().receiveWebhook(
        {
          ...signed,
          body: new TextEncoder().encode(
            JSON.stringify({ ...valid, text: "changed" })
          ),
        },
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("rejects an unsigned request", async () => {
    const { headers: _ignored, ...unsigned } = webhook();
    expect(
      await port().receiveWebhook({ ...unsigned, headers: {} }, ctl)
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("rejects a replay of an old signed request", async () => {
    expect(
      await port().receiveWebhook(
        webhook(valid, { at: now - 10 * 60 * 1000 }),
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("rejects everything when no secret is configured", async () => {
    const open = createSimulatorPort({
      env: {},
      fetch: () => Promise.resolve(new Response()),
      now: () => now,
      routeFor: () => {
        throw new Error("unused");
      },
    });
    expect(await open.receiveWebhook(webhook(), ctl)).toEqual({
      outcome: "rejected",
      status: 401,
    });
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1:8080/x",
    "https://example.com/x",
    "http://127.0.0.1.example.com/x",
    "file:///etc/passwd",
  ])("refuses to call back to %s, even when signed", async (callbackUrl) => {
    expect(
      await port().receiveWebhook(webhook({ ...valid, callbackUrl }), ctl)
    ).toEqual({ outcome: "rejected", status: 400 });
  });

  it("takes the one harness host an operator names, and nothing beside it (HS6)", async () => {
    const named = createSimulatorPort({
      env: {
        SIMULATOR_WEBHOOK_SECRET: secret,
        SIMULATOR_CALLBACK_HOST: "harness:63103",
      },
      fetch: () => Promise.resolve(new Response()),
      now: () => now,
      routeFor: () => {
        throw new Error("unused");
      },
    });
    const accepted = await named.receiveWebhook(
      webhook({ ...valid, callbackUrl: "http://harness:63103/callback" }),
      ctl
    );
    expect(accepted).toMatchObject({ outcome: "accepted" });
    const reached: string[] = [];
    const sending = createSimulatorPort({
      env: {
        SIMULATOR_WEBHOOK_SECRET: secret,
        SIMULATOR_CALLBACK_HOST: "harness:63103",
      },
      fetch: (url) => {
        reached.push(url instanceof Request ? url.url : url.toString());
        return Promise.resolve(new Response());
      },
      now: () => now,
      routeFor: () => {
        throw new Error("unused");
      },
    });
    await sending.say(
      {
        channel: "simulator",
        conversationId: "c1",
        deliveryHint: "http://harness:63103/callback",
      },
      [{ text: "one" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(reached).toEqual(["http://harness:63103/callback"]);
    const refused = await Promise.all(
      [
        "http://harness:63104/callback",
        "http://harness/callback",
        "https://harness:63103/callback",
        "http://user@harness:63103/callback",
        "http://harness.example:63103/callback",
        "http://169.254.169.254/latest/meta-data/",
      ].map((callbackUrl) =>
        named.receiveWebhook(webhook({ ...valid, callbackUrl }), ctl)
      )
    );
    expect(refused).toEqual(
      refused.map(() => ({ outcome: "rejected", status: 400 }))
    );
    expect(refused).toHaveLength(6);
    // Unset, the same host is refused as before.
    expect(
      await port().receiveWebhook(
        webhook({ ...valid, callbackUrl: "http://harness:63103/callback" }),
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 400 });
  });

  it("rejects malformed JSON and unknown fields", async () => {
    expect(await port().receiveWebhook(signedBytes("{nope"), ctl)).toEqual({
      outcome: "rejected",
      status: 400,
    });
    expect(
      await port().receiveWebhook(webhook({ ...valid, admin: true }), ctl)
    ).toEqual({ outcome: "rejected", status: 400 });
  });
});

describe("simulator sends", () => {
  const conversation = {
    channel: "simulator" as const,
    conversationId: "c1",
    deliveryHint: valid.callbackUrl,
  };

  it("delivers bubbles in order, and reports how each landed", async () => {
    const sent: JsonObject[] = [];
    const channel = port((_url, init) => {
      sent.push(
        jsonObjectSchema.parse(JSON.parse(z.string().parse(init?.body)))
      );
      return Promise.resolve(new Response());
    });
    const outcomes = await channel.say(
      conversation,
      [{ text: "one" }, { text: "two" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes).toEqual([
      { mode: "native", id: "k:0" },
      { mode: "native", id: "k:1" },
    ]);
    expect(sent).toMatchObject([
      { type: "bubble", text: "one", index: 0 },
      { type: "bubble", text: "two", index: 1 },
    ]);
  });

  it("fails a send when the client errors, so a failure is never silent", async () => {
    const channel = port(() =>
      Promise.resolve(new Response(null, { status: 500 }))
    );
    await expect(
      channel.say(conversation, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
    ).rejects.toMatchObject({ code: "simulator.client_error" });
  });

  it("fails a send when the client is gone", async () => {
    const channel = port(() => Promise.reject(new TypeError("fetch failed")));
    await expect(
      channel.say(conversation, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
    ).rejects.toMatchObject({ code: "simulator.client_unreachable" });
  });

  it("never sends to a hint that is not local", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const channel = port(fetchSpy);
    await expect(
      channel.say(
        { ...conversation, deliveryHint: "http://169.254.169.254/" },
        [{ text: "x" }],
        { idempotencyKey: "k" },
        ctl
      )
    ).rejects.toMatchObject({ code: "simulator.no_callback" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("skips a reaction it has no way to show", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    expect(
      await port(fetchSpy).acknowledge(
        conversation,
        { conversation, messageId: "m1" },
        "unknown-tone",
        ctl
      )
    ).toEqual({ mode: "skipped", reason: "no reaction for this tone" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is declared as dev only, so policy can refuse it in production", () => {
    expect(simulatorDefinition.devOnly).toBe(true);
    expect(simulatorDefinition.requiredEnv).toEqual([
      "SIMULATOR_WEBHOOK_SECRET",
    ]);
  });
});
