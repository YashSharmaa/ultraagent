/**
 * Twenty-four hours from a person's last message, and after that only an approved
 * template. The clock is theirs: it runs from when they sent it, by Meta's timestamp.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cloudEnvelope,
  cloudMessage,
  signedCloudWebhook,
  startFakeWhatsappCloud,
} from "@tests/helpers/fake-whatsapp-cloud";
import type { FakeCloudApi } from "@tests/helpers/fake-whatsapp-cloud";
import { serviceWindowMs } from "../conversation";
import {
  ctl,
  eventsOf,
  germanId,
  hourMs,
  metaTime,
  oggOpusFile,
  onlyInbound,
  portOn,
  testClock,
  testNow,
  threadWith,
} from "./harness";

let fake: FakeCloudApi;

beforeAll(async () => {
  fake = await startFakeWhatsappCloud();
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  fake.sent.length = 0;
  fake.marks.length = 0;
  fake.calls.length = 0;
});

const blockedByWindow = { mode: "blocked", reason: "window" };
const thread = threadWith(germanId, { lastInboundAt: testNow });
const on = { conversation: thread, messageId: "wamid.IN1" };

describe("the window", () => {
  it("is 24 hours, as Meta states it", () => {
    expect(serviceWindowMs).toBe(24 * hourMs);
  });

  it("lets a message through a moment before it closes", async () => {
    const clock = testClock();
    clock.advance(serviceWindowMs - 1);
    const outcomes = await portOn(fake.fetch, { now: clock.now }).say(
      thread,
      [{ text: "just in time" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes[0]?.mode).toBe("native");
    expect(fake.sent).toHaveLength(1);
  });

  it("blocks at the moment it closes, with no call to Meta", async () => {
    const clock = testClock();
    clock.advance(serviceWindowMs);
    const outcomes = await portOn(fake.fetch, { now: clock.now }).say(
      thread,
      [{ text: "too late" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes).toEqual([blockedByWindow]);
    expect(fake.calls).toEqual([]);
  });

  it.each([
    [
      "a reaction",
      (port: ReturnType<typeof portOn>) =>
        port.react(thread, on, "👍", "add", ctl),
    ],
    [
      "an acknowledgement",
      (port: ReturnType<typeof portOn>) =>
        port.acknowledge(thread, on, "like", ctl),
    ],
    [
      "a file",
      (port: ReturnType<typeof portOn>) =>
        port.sendFile(
          thread,
          {
            name: "a.pdf",
            mediaType: "application/pdf",
            bytes: new Uint8Array(4),
          },
          { idempotencyKey: "k" },
          ctl
        ),
    ],
    [
      "a voice note",
      (port: ReturnType<typeof portOn>) =>
        port.sendVoice(
          thread,
          { name: "a.ogg", mediaType: "audio/ogg", bytes: oggOpusFile() },
          { idempotencyKey: "k" },
          ctl
        ),
    ],
    [
      "a question",
      (port: ReturnType<typeof portOn>) =>
        port.askChoice(thread, "Which?", [{ id: "a", label: "A" }], "k", ctl),
    ],
    [
      "a request for a number",
      (port: ReturnType<typeof portOn>) =>
        port.askChoice(
          thread,
          "Share it?",
          [{ id: "a", label: "A", requests: "contact" }],
          "k",
          ctl
        ),
    ],
    [
      "a link",
      (port: ReturnType<typeof portOn>) =>
        port.handoff(thread, "oauth", "https://agent.example/x", "k", ctl),
    ],
    [
      "a correction",
      (port: ReturnType<typeof portOn>) => port.edit(on, "fixed", ctl),
    ],
  ])("blocks %s too, before anything is uploaded", async (_name, send) => {
    const clock = testClock();
    clock.advance(serviceWindowMs + 1);
    expect(await send(portOn(fake.fetch, { now: clock.now }))).toEqual(
      blockedByWindow
    );
    expect(fake.calls).toEqual([]);
  });

  it("reopens on the next message, because each inbound writes a new hint", async () => {
    const clock = testClock();
    const port = portOn(fake.fetch, { now: clock.now });
    const first = onlyInbound(
      await port.receiveWebhook(
        signedCloudWebhook(
          cloudMessage({
            from_user_id: germanId,
            id: "wamid.1",
            timestamp: metaTime(clock.now()),
            type: "text",
            text: { body: "one" },
          })
        ),
        ctl
      )
    );
    clock.advance(25 * hourMs);
    expect(
      await port.say(
        first.conversation,
        [{ text: "stale" }],
        { idempotencyKey: "a" },
        ctl
      )
    ).toEqual([blockedByWindow]);

    const second = onlyInbound(
      await port.receiveWebhook(
        signedCloudWebhook(
          cloudMessage({
            from_user_id: germanId,
            id: "wamid.2",
            timestamp: metaTime(clock.now()),
            type: "text",
            text: { body: "two" },
          })
        ),
        ctl
      )
    );
    const outcomes = await port.say(
      second.conversation,
      [{ text: "fresh" }],
      { idempotencyKey: "b" },
      ctl
    );
    expect(outcomes[0]?.mode).toBe("native");
  });

  // A retry Meta held for two days opened a window that has already closed.
  it("runs from when the person sent it, not from when the webhook landed", async () => {
    const port = portOn(fake.fetch);
    const late = onlyInbound(
      await port.receiveWebhook(
        signedCloudWebhook(
          cloudMessage({
            from_user_id: germanId,
            id: "wamid.LATE",
            timestamp: metaTime(testNow - 48 * hourMs),
            type: "text",
            text: { body: "late" },
          })
        ),
        ctl
      )
    );
    expect(
      await port.say(
        late.conversation,
        [{ text: "reply" }],
        { idempotencyKey: "k" },
        ctl
      )
    ).toEqual([blockedByWindow]);
    expect(fake.calls).toEqual([]);
  });

  it.each([
    ["no hint", undefined],
    ["a hint that is not ours", "http://127.0.0.1:7777/cb"],
    ["a hint with a wrong shape", '{"lastInboundAt":"soon"}'],
    [
      "a hint with extra fields",
      '{"lastInboundId":"a","lastInboundAt":1,"x":1}',
    ],
  ])(
    "counts as closed with %s, since unknown means deny",
    async (_name, hint) => {
      const unknown = {
        channel: "whatsapp" as const,
        conversationId: germanId,
        deliveryHint: hint,
      };
      expect(
        await portOn(fake.fetch).say(
          unknown,
          [{ text: "x" }],
          { idempotencyKey: "k" },
          ctl
        )
      ).toEqual([blockedByWindow]);
      expect(fake.calls).toEqual([]);
    }
  );

  it("believes Meta over our own clock when Meta says it has closed", async () => {
    fake.failNext({ status: 400, code: 131_047 });
    expect(
      await portOn(fake.fetch).say(
        thread,
        [{ text: "x" }],
        { idempotencyKey: "k" },
        ctl
      )
    ).toEqual([blockedByWindow]);
  });

  it("reports the same closure when Meta only says so later, on a status", async () => {
    const [event] = eventsOf(
      await portOn(fake.fetch).receiveWebhook(
        signedCloudWebhook(
          cloudEnvelope({
            statuses: [
              {
                id: "wamid.OUT1",
                status: "failed",
                timestamp: metaTime(testNow),
                recipient_user_id: germanId,
                errors: [{ code: 131047, title: "Re-engagement message" }],
              },
            ],
          })
        ),
        ctl
      )
    );
    expect(event).toMatchObject({
      type: "delivery",
      state: "failed",
      failureCode: "131047",
      blocked: "window",
    });
  });
});

describe("the policy the core reads", () => {
  it("says when the window closes, and that free text may go", async () => {
    expect(await portOn(fake.fetch).policy(thread, ctl)).toEqual({
      canSendFreeform: true,
      canInitiate: "template_only",
      windowClosesAt: new Date(testNow + 24 * hourMs).toISOString(),
      marketLane: "general_purpose",
      budget: { minGapMs: 6000, costPerMessageUsd: 0, mostSendsPerTurn: 1 },
    });
  });

  it("says free text may not go once it has closed", async () => {
    const clock = testClock();
    clock.advance(24 * hourMs);
    expect(
      await portOn(fake.fetch, { now: clock.now }).policy(thread, ctl)
    ).toMatchObject({ canSendFreeform: false, canInitiate: "template_only" });
  });

  it("knows no closing time for a thread it knows nothing about", async () => {
    expect(
      await portOn(fake.fetch).policy(
        { channel: "whatsapp", conversationId: germanId },
        ctl
      )
    ).toMatchObject({ canSendFreeform: false, windowClosesAt: undefined });
  });
});

describe("what still works past the window", () => {
  const clock = testClock();
  clock.advance(48 * hourMs);

  it("opens with a template, which is what templates are for", async () => {
    const outcome = await portOn(fake.fetch, { now: clock.now }).initiate(
      { channel: "whatsapp", address: germanId },
      { purpose: "agent_update", idempotencyKey: "k", text: "It is done." },
      ctl
    );
    expect(outcome.mode).toBe("native");
    expect(fake.sent).toEqual([
      expect.objectContaining({ type: "template", recipient: germanId }),
    ]);
  });

  it("can still mark a message as read", async () => {
    expect(
      await portOn(fake.fetch, { now: clock.now }).markSeen(thread, on, ctl)
    ).toEqual({ mode: "native" });
  });

  it("shows no typing, since no reply can come", async () => {
    await portOn(fake.fetch, { now: clock.now }).showWorking(
      thread,
      "typing",
      ctl
    );
    expect(fake.marks).toEqual([]);
    expect(fake.calls).toEqual([]);
  });
});
