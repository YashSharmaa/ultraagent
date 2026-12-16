import { LinqAPIV3 } from "@linqapp/sdk";
import { describe, expect, it } from "vitest";
import type { ChannelEvent, WebhookReceipt } from "@core/ports/channel";
import {
  fakeLine,
  fakeWebhookSecret,
  lineStatus,
  messageEdited,
  messageFailed,
  messageReceived,
  messageStatus,
  reaction,
  signedWebhook,
} from "@tests/helpers/fake-linq";
import type { FakeEnvelope } from "@tests/helpers/fake-linq";
import { createLinqPort } from "../port";

const now = Date.parse("2026-11-04T12:00:00.000Z");
const ctl = { market: "door", signal: new AbortController().signal };

function port(env: Readonly<Record<string, string>> = {}, at = now) {
  return createLinqPort({
    env: {
      LINQ_API_KEY: "test-key",
      LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      ...env,
    },
    fetch: () => Promise.reject(new Error("A webhook must reach nothing.")),
    now: () => at,
    routeFor: () => {
      throw new Error("unused");
    },
  });
}

function eventsOf(receipt: WebhookReceipt): readonly ChannelEvent[] {
  if (receipt.outcome !== "accepted") {
    throw new Error(`Rejected with ${String(receipt.status)}.`);
  }
  return receipt.events;
}

const receive = (payload: FakeEnvelope, options: { at?: number } = {}) =>
  port().receiveWebhook(signedWebhook(payload, { at: options.at ?? now }), ctl);

async function onlyEvent(payload: FakeEnvelope) {
  const events = eventsOf(await receive(payload));
  expect(events).toHaveLength(1);
  const [event] = events;
  if (!event) throw new Error("No event.");
  return event;
}

const plain = () => messageReceived({ text: "hello", at: now });

const reacted = (at: number) =>
  reaction("reaction.added", {
    messageId: "m",
    reactionId: "r",
    type: "like",
    at,
  });

describe("a signature", () => {
  it("is what Linq's own SDK would accept, so this fake cannot flatter the check", () => {
    // The SDK checks freshness against the real clock.
    const at = Date.now();
    const delivery = signedWebhook(plain(), { at });
    const sdk = new LinqAPIV3({
      apiKey: "unused",
      webhookSecret: fakeWebhookSecret,
    });
    expect(() =>
      sdk.webhooks.unwrap(new TextDecoder().decode(delivery.body), {
        headers: delivery.headers,
      })
    ).not.toThrow();
    expect(() =>
      sdk.webhooks.unwrap(`${new TextDecoder().decode(delivery.body)} `, {
        headers: delivery.headers,
      })
    ).toThrow(/signature/iu);
  });

  it("accepts a real delivery", async () => {
    expect(await receive(plain())).toMatchObject({ outcome: "accepted" });
  });

  it("is refused when it was made with another secret", async () => {
    const forged = signedWebhook(plain(), {
      at: now,
      secret: `whsec_${Buffer.from("a guess").toString("base64")}`,
    });
    expect(await port().receiveWebhook(forged, ctl)).toEqual({
      outcome: "rejected",
      status: 401,
    });
  });

  it("is refused when the body changed after signing", async () => {
    const signed = signedWebhook(plain(), { at: now });
    const tampered = {
      ...signed,
      body: new TextEncoder().encode(
        JSON.stringify(messageReceived({ text: "transfer it all", at: now }))
      ),
    };
    expect(await port().receiveWebhook(tampered, ctl)).toEqual({
      outcome: "rejected",
      status: 401,
    });
  });

  it("is refused when any one signed thing moved", async () => {
    const signed = signedWebhook(plain(), { at: now });
    for (const headers of [
      { ...signed.headers, "webhook-id": "msg_other" },
      {
        ...signed.headers,
        "webhook-timestamp": String(Math.floor(now / 1000) + 1),
      },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each case stands alone.
      expect(await port().receiveWebhook({ ...signed, headers }, ctl)).toEqual({
        outcome: "rejected",
        status: 401,
      });
    }
  });

  it.each([
    ["no signature", { "webhook-signature": undefined }],
    ["no timestamp", { "webhook-timestamp": undefined }],
    ["no id", { "webhook-id": undefined }],
    ["an empty signature", { "webhook-signature": "" }],
    ["another version only", { "webhook-signature": "v2,abcd" }],
    ["a signature with no value", { "webhook-signature": "v1," }],
    ["a garbage timestamp", { "webhook-timestamp": "soon" }],
    ["a timestamp with a tail", { "webhook-timestamp": "1793793600x" }],
  ])("is refused with %s", async (_name, change) => {
    const signed = signedWebhook(plain(), { at: now });
    const headers = Object.fromEntries(
      Object.entries({ ...signed.headers, ...change }).filter(
        (entry): entry is [string, string] => entry[1] !== undefined
      )
    );
    expect(await port().receiveWebhook({ ...signed, headers }, ctl)).toEqual({
      outcome: "rejected",
      status: 401,
    });
  });

  it("does not trust the legacy header, which Linq still sends", async () => {
    const signed = signedWebhook(plain(), { at: now });
    expect(
      await port().receiveWebhook(
        {
          ...signed,
          headers: {
            "x-webhook-signature": "00",
            "x-webhook-timestamp": signed.headers["webhook-timestamp"],
          },
        },
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("takes either signature while a secret is rotating", async () => {
    const signed = signedWebhook(plain(), { at: now });
    const headers = {
      ...signed.headers,
      "webhook-signature": `v1,bm90LXRoaXMtb25l ${signed.headers["webhook-signature"]}`,
    };
    expect(
      await port().receiveWebhook({ ...signed, headers }, ctl)
    ).toMatchObject({ outcome: "accepted" });
  });

  it("refuses everything when no secret is configured", async () => {
    const open = createLinqPort({
      env: { LINQ_API_KEY: "test-key" },
      fetch: () => Promise.reject(new Error("unused")),
      now: () => now,
      routeFor: () => {
        throw new Error("unused");
      },
    });
    expect(
      await open.receiveWebhook(signedWebhook(plain(), { at: now }), ctl)
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("reads nothing in the body before it passes", async () => {
    const forged = {
      ...signedWebhook(plain(), { at: now }),
      body: new TextEncoder().encode("{not json"),
    };
    expect(await port().receiveWebhook(forged, ctl)).toEqual({
      outcome: "rejected",
      status: 401,
    });
  });
});

describe("a replay", () => {
  it("is refused once it is older than five minutes, even correctly signed", async () => {
    expect(await receive(plain(), { at: now - 5 * 60 * 1000 - 1000 })).toEqual({
      outcome: "rejected",
      status: 401,
    });
  });

  it("is refused from too far ahead, which is the same trick", async () => {
    expect(await receive(plain(), { at: now + 5 * 60 * 1000 + 1000 })).toEqual({
      outcome: "rejected",
      status: 401,
    });
  });

  it("passes just inside the window, and is then the same event", async () => {
    const payload = plain();
    const first = eventsOf(await receive(payload, { at: now - 60_000 }));
    const second = eventsOf(await receive(payload, { at: now }));
    expect(first[0]?.eventId).toBe(second[0]?.eventId);
  });
});

describe("a stable provider event key", () => {
  it("is the same on a retry, which has new headers and the same event", async () => {
    const payload = plain();
    const first = await onlyEvent(payload);
    const second = eventsOf(
      await port().receiveWebhook(signedWebhook(payload, { at: now }), ctl)
    );
    expect(second[0]?.eventId).toBe(first.eventId);
  });

  it("is the same on a replay by hand, which has a new event id", async () => {
    const messageId = "89e3566e-1d13-49e5-a8ee-48490d5bfeb7";
    const first = await onlyEvent(
      messageReceived({ text: "hello", messageId, at: now })
    );
    const replayed = await onlyEvent(
      messageReceived({ text: "hello", messageId, at: now })
    );
    expect(replayed.eventId).toBe(first.eventId);
    expect(first.eventId).toBe(`message:${messageId}`);
  });

  it("differs between two messages", async () => {
    const first = await onlyEvent(plain());
    const second = await onlyEvent(plain());
    expect(second.eventId).not.toBe(first.eventId);
  });

  it("gives a tapback put back later a key of its own", async () => {
    const first = await onlyEvent(reacted(now));
    const again = await onlyEvent(reacted(now + 60_000));
    expect(again.eventId).not.toBe(first.eventId);
    const repeat = await onlyEvent(reacted(now));
    expect(repeat.eventId).toBe(first.eventId);
  });
});

describe("what carried it", () => {
  it("makes iMessage a verified number", async () => {
    expect(await onlyEvent(plain())).toMatchObject({
      type: "message.in",
      transport: "imessage",
      senderId: "+12025550123",
      verifiedPhone: "+12025550123",
      text: "hello",
      conversation: {
        channel: "imessage",
        conversationId: "chat-1",
        deliveryHint: `imessage|dm|${fakeLine}`,
      },
    });
  });

  it("makes SMS proof of nothing, whatever number it claims", async () => {
    const event = await onlyEvent(
      messageReceived({ text: "it's me", service: "SMS", at: now })
    );
    expect(event).toMatchObject({ type: "message.in", transport: "sms" });
    expect(event).toHaveProperty("verifiedPhone", undefined);
  });

  it("carries RCS as RCS, for the gate to decide", async () => {
    expect(
      await onlyEvent(
        messageReceived({ text: "hello", service: "RCS", at: now })
      )
    ).toMatchObject({
      type: "message.in",
      transport: "rcs",
      verifiedPhone: "+12025550123",
    });
  });

  it("does not take a missing or unknown service for iMessage", async () => {
    for (const service of [undefined, "Carrier Pigeon", null]) {
      const payload = plain();
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each case stands alone.
      const event = await onlyEvent({
        ...payload,
        data: { ...payload.data, service },
      });
      expect(event).toMatchObject({ transport: "sms" });
      expect(event).toHaveProperty("verifiedPhone", undefined);
    }
  });

  it("reads the service on the event, not on the person's handle", async () => {
    const payload = messageReceived({ text: "hello", service: "SMS", at: now });
    const data = {
      ...payload.data,
      sender_handle: { ...payload.data.sender_handle, service: "iMessage" },
    };
    expect(await onlyEvent({ ...payload, data })).toMatchObject({
      transport: "sms",
    });
  });

  it("keeps an Apple ID as a sender with no number", async () => {
    const event = await onlyEvent(
      messageReceived({ text: "hello", from: "Person@Example.COM", at: now })
    );
    expect(event).toMatchObject({
      type: "message.in",
      transport: "imessage",
      senderId: "person@example.com",
    });
    expect(event).toHaveProperty("verifiedPhone", undefined);
  });
});

describe("messages that are not for a turn", () => {
  it.each([
    ["absent", undefined],
    ["null", null],
  ])(
    "fails closed when a chat's is_group is %s: nothing there is a direct message",
    async (_name, value) => {
      const payload = messageReceived({ text: "my door code is 77", at: now });
      const event = await onlyEvent({
        ...payload,
        data: {
          ...payload.data,
          chat: { ...payload.data.chat, is_group: value },
        },
      });
      expect(event).toMatchObject({
        type: "group.message",
        conversation: { deliveryHint: `imessage|group|${fakeLine}` },
      });
      expect(JSON.stringify(event)).not.toContain("door code");
    }
  );

  it("reads no edit in a chat that does not say it is direct", async () => {
    const payload = messageEdited({
      messageId: "m-1",
      text: "second thoughts",
      at: now,
    });
    expect(
      eventsOf(
        await receive({
          ...payload,
          data: {
            ...payload.data,
            chat: { ...payload.data.chat, is_group: null },
          },
        })
      )
    ).toEqual([]);
  });

  it("carries the number on a stop keyword, which is what makes RCS count", async () => {
    expect(
      await onlyEvent(
        messageReceived({ text: "STOP", service: "RCS", at: now })
      )
    ).toMatchObject({
      type: "opt_out",
      transport: "rcs",
      verifiedPhone: "+12025550123",
    });
    // Over SMS the number is whatever someone typed, so it proves nothing and is not carried.
    const overSms = await onlyEvent(
      messageReceived({ text: "STOP", service: "SMS", at: now })
    );
    expect(overSms).toMatchObject({ type: "opt_out", transport: "sms" });
    expect(overSms).not.toHaveProperty("verifiedPhone", expect.any(String));
  });

  it("carries what a stop keyword came over, because that says who it proves", async () => {
    expect(
      await onlyEvent(
        messageReceived({ text: "STOP", service: "SMS", at: now })
      )
    ).toMatchObject({ type: "opt_out", transport: "sms" });
    expect(
      await onlyEvent(messageReceived({ text: "STOP", at: now }))
    ).toMatchObject({ type: "opt_out", transport: "imessage" });
    const noService = messageReceived({ text: "STOP", at: now });
    const { service: _service, ...withoutService } = noService.data;
    expect(
      await onlyEvent({ ...noService, data: withoutService })
    ).toMatchObject({ type: "opt_out", transport: "sms" });
  });

  it("says something arrived when a message holds nothing to read", async () => {
    const payload = messageReceived({ text: "", at: now });
    const event = await onlyEvent({
      ...payload,
      data: {
        ...payload.data,
        parts: [{ type: "imessage_app", bundle_id: "com.example.app" }],
      },
    });
    expect(event).toMatchObject({
      type: "message.in",
      text: "",
      attachments: [],
      shared: { kind: "unreadable" },
    });
  });

  it("never makes a group a message", async () => {
    const event = await onlyEvent(
      messageReceived({ text: "secret plans", isGroup: true, at: now })
    );
    expect(event).toMatchObject({
      type: "group.message",
      conversation: { deliveryHint: `imessage|group|${fakeLine}` },
    });
    expect(JSON.stringify(event)).not.toContain("secret plans");
  });

  it("does not drop a group message for naming the provider", async () => {
    const event = await onlyEvent(
      messageReceived({ text: "@linq can you help", isGroup: true, at: now })
    );
    expect(event.type).toBe("group.message");
  });

  it("does not treat that name as anything in a direct message", async () => {
    expect(
      await onlyEvent(messageReceived({ text: "@linq can you help", at: now }))
    ).toMatchObject({ type: "message.in", text: "@linq can you help" });
  });

  it("does not let our own words come back as a person's", async () => {
    const payload = messageStatus("message.sent", { messageId: "x", at: now });
    expect(
      eventsOf(await receive({ ...payload, event_type: "message.received" }))
    ).toEqual([]);
  });

  it.each([
    "STOP",
    "UNSUBSCRIBE",
    "OPTOUT",
    "CANCEL",
    "END",
    "QUIT",
    " STOP ",
    "opt out",
    "Opt-Out",
    "optout",
  ])("hears %j as an opt-out and not as a question", async (text) => {
    const event = await onlyEvent(messageReceived({ text, at: now }));
    expect(event).toMatchObject({
      type: "opt_out",
      senderId: "+12025550123",
    });
    expect(JSON.stringify(event)).not.toContain("message.in");
  });

  it.each(["please stop", "stop", "Stop", "stop texting me"])(
    "leaves %j for the conversation, as Linq's block would",
    async (text) => {
      expect(await onlyEvent(messageReceived({ text, at: now }))).toMatchObject(
        { type: "message.in" }
      );
    }
  );

  it("leaves a message Linq recovered long after as history", async () => {
    const stale = new Date(now - 60 * 60 * 1000).toISOString();
    expect(
      eventsOf(
        await receive(
          messageReceived({
            text: "from an hour ago",
            sentAt: stale,
            reconciledAt: new Date(now).toISOString(),
            at: now,
          })
        )
      )
    ).toEqual([]);
  });

  it("answers one recovered while they could still be waiting", async () => {
    const recent = new Date(now - 60 * 1000).toISOString();
    expect(
      await onlyEvent(
        messageReceived({
          text: "a minute ago",
          sentAt: recent,
          reconciledAt: new Date(now).toISOString(),
          at: now,
        })
      )
    ).toMatchObject({ type: "message.in" });
  });

  it("carries an edit by a person, and ignores our own", async () => {
    expect(
      await onlyEvent(
        messageEdited({ messageId: "m", text: "actually this", at: now })
      )
    ).toMatchObject({
      type: "message.edited",
      text: "actually this",
      eventId: `edited:m:${new Date(now).toISOString()}`,
    });
    expect(
      eventsOf(
        await receive(
          messageEdited({
            messageId: "m",
            text: "x",
            direction: "outbound",
            at: now,
          })
        )
      )
    ).toEqual([]);
  });

  it("ignores what this does not read, which is not a person", async () => {
    expect(
      eventsOf(
        await receive({
          api_version: "v3",
          webhook_version: "2026-02-03",
          event_type: "zero_day_retention.updated",
          event_id: "e",
          created_at: new Date(now).toISOString(),
          trace_id: "t",
          partner_id: "p",
          data: { summary: "x" },
        })
      )
    ).toEqual([]);
  });

  it("refuses a message it cannot read, so a wrong webhook version is loud", async () => {
    const old = {
      api_version: "v3",
      webhook_version: "2025-01-01",
      event_type: "message.received",
      event_id: "e",
      created_at: new Date(now).toISOString(),
      trace_id: "t",
      partner_id: "p",
      data: { chat_id: "chat-1", from: "+12025550123", is_from_me: false },
    };
    expect(await receive(old)).toEqual({ outcome: "rejected", status: 400 });
  });

  it("drops another line's traffic when it names one", async () => {
    const receipt = await port({
      LINQ_PHONE_NUMBER: "+12025559999",
    }).receiveWebhook(signedWebhook(plain(), { at: now }), ctl);
    expect(eventsOf(receipt)).toEqual([]);
    const mine = await port({ LINQ_PHONE_NUMBER: fakeLine }).receiveWebhook(
      signedWebhook(plain(), { at: now }),
      ctl
    );
    expect(eventsOf(mine)).toHaveLength(1);
  });
});

describe("reactions", () => {
  it.each([
    ["love", "❤️"],
    ["like", "👍"],
    ["dislike", "👎"],
    ["laugh", "😂"],
    ["emphasize", "‼️"],
    ["question", "❓"],
  ] as const)("maps %s to the neutral %s", async (type, emoji) => {
    expect(
      await onlyEvent(
        reaction("reaction.added", { messageId: "m", type, at: now })
      )
    ).toMatchObject({
      type: "reaction.in",
      emoji,
      op: "add",
      transport: "imessage",
      senderId: "+12025550123",
      message: { messageId: "m" },
    });
  });

  it("carries a custom emoji", async () => {
    expect(
      await onlyEvent(
        reaction("reaction.added", {
          messageId: "m",
          type: "custom",
          customEmoji: "🎉",
          at: now,
        })
      )
    ).toMatchObject({ emoji: "🎉" });
  });

  it("carries a removal", async () => {
    expect(
      await onlyEvent(
        reaction("reaction.removed", { messageId: "m", type: "like", at: now })
      )
    ).toMatchObject({ op: "remove", emoji: "👍" });
  });

  it("says nothing about our own tapback, or a sticker", async () => {
    expect(
      eventsOf(
        await receive(
          reaction("reaction.added", {
            messageId: "m",
            type: "like",
            isFromMe: true,
            at: now,
          })
        )
      )
    ).toEqual([]);
    expect(
      eventsOf(
        await receive(
          reaction("reaction.added", {
            messageId: "m",
            type: "sticker",
            at: now,
          })
        )
      )
    ).toEqual([]);
  });

  it("leaves what carried it unknown when Linq does not say", async () => {
    expect(
      await onlyEvent(
        reaction("reaction.added", {
          messageId: "m",
          type: "like",
          service: null,
          at: now,
        })
      )
    ).toMatchObject({ transport: undefined });
  });
});

describe("delivery and failure", () => {
  it.each([
    ["message.sent", "sent"],
    ["message.delivered", "delivered"],
    ["message.read", "read"],
  ] as const)("maps %s", async (eventType, state) => {
    expect(
      await onlyEvent(messageStatus(eventType, { messageId: "m", at: now }))
    ).toMatchObject({
      type: "delivery",
      state,
      eventId: `delivery:m:${state}`,
      message: { messageId: "m" },
    });
  });

  it("does not take the empty parts of a zero-retention line for an error", async () => {
    expect(
      await onlyEvent(
        messageStatus("message.delivered", {
          messageId: "m",
          zeroRetention: true,
          at: now,
        })
      )
    ).toMatchObject({ type: "delivery", state: "delivered" });
  });

  it("carries a failure's code and none of Linq's words", async () => {
    const event = await onlyEvent(
      messageFailed({ messageId: "m", code: 4006, at: now })
    );
    expect(event).toMatchObject({
      type: "delivery",
      state: "failed",
      failureCode: "4006",
      eventId: "delivery:m:failed",
    });
    expect(JSON.stringify(event)).not.toContain("timed out");
  });
});

describe("line health", () => {
  it.each([
    ["ACTIVE", "HEALTHY", "healthy"],
    ["ACTIVE", "AT_RISK", "at_risk"],
    ["ACTIVE", "CRITICAL", "critical"],
    ["FLAGGED", "CRITICAL", "flagged"],
    ["FLAGGED", "HEALTHY", "flagged"],
  ] as const)("maps %s and %s to %s", async (status, reputation, health) => {
    expect(
      await onlyEvent(lineStatus({ status, reputation, at: now }))
    ).toMatchObject({ type: "line.health", line: fakeLine, health });
  });
});

describe("attachments in", () => {
  const media = [
    {
      id: "a1",
      url: "https://cdn.linqapp.com/attachments/a1",
      filename: "photo.heic",
      mimeType: "image/heic",
      size: 1234,
    },
  ];

  it("names a file without reading it, and says when it can only be read once", async () => {
    const event = await onlyEvent(
      messageReceived({ media, zeroRetention: true, at: now })
    );
    expect(event).toMatchObject({
      type: "message.in",
      text: "",
      attachments: [
        {
          kind: "image",
          mediaType: "image/heic",
          bytes: 1234,
          name: "photo.heic",
          readOnce: true,
        },
      ],
    });
  });

  it("does not make a normal file read-once", async () => {
    expect(await onlyEvent(messageReceived({ media, at: now }))).toMatchObject({
      attachments: [{ readOnce: false }],
    });
  });

  it("takes a memo for a voice note", async () => {
    expect(
      await onlyEvent(
        messageReceived({
          media: [
            {
              id: "a2",
              url: "https://cdn.linqapp.com/attachments/a2",
              filename: "Audio Message.caf",
              mimeType: "audio/x-caf",
              size: 10,
            },
          ],
          at: now,
        })
      )
    ).toMatchObject({ attachments: [{ kind: "voice" }] });
  });
});

describe("our own line", () => {
  it("is not someone writing in, even when Linq calls it inbound", async () => {
    const event = plain();
    expect(eventsOf(await receive(event))).toHaveLength(1);
    const own = {
      ...event,
      data: {
        ...event.data,
        sender_handle: { ...event.data.sender_handle, is_me: true },
      },
    };
    expect(eventsOf(await receive(own))).toEqual([]);
  });
});
