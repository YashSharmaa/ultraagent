/**
 * Typing and read receipts. The fake is real HTTP. Only the keepalive's own interval is
 * under the test's control, because nobody can wait five minutes for a tick.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConversationActivity,
  ConversationRef,
} from "@core/ports/channel";
import {
  fakeWebhookSecret,
  lineStatus,
  signedWebhook,
  startFakeLinq,
} from "@tests/helpers/fake-linq";
import type { FakeLinq } from "@tests/helpers/fake-linq";
import { createLinqPort } from "../port";

let fake: FakeLinq;
let now: number;
const ctl = () => ({ market: "us", signal: new AbortController().signal });

const conversation: ConversationRef = {
  channel: "imessage",
  conversationId: "chat-1",
  deliveryHint: "imessage|dm|+12025551234",
};

const open = (): ConversationActivity => ({
  lastOutboundAt: now - 30_000,
  turnOpen: true,
  inboundLastDay: 3,
  outboundLastDay: 3,
});

function port(
  activity: () => Promise<ConversationActivity | undefined> = () =>
    Promise.resolve(open())
) {
  return createLinqPort({
    env: { LINQ_API_KEY: "test-linq-key" },
    fetch: fake.fetch,
    now: () => now,
    routeFor: () => {
      throw new Error("unused");
    },
    conversationActivity: activity,
  });
}

const starts = () => fake.requestsTo("POST", /\/chats\/chat-1\/typing$/u);
const stops = () => fake.requestsTo("DELETE", /\/chats\/chat-1\/typing$/u);

/** One keepalive interval, including the HTTP it starts. */
async function oneMinute() {
  now += 60_000;
  vi.advanceTimersByTime(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  await vi.waitFor(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
}

beforeEach(async () => {
  now = Date.parse("2026-11-04T12:00:00.000Z");
  fake = await startFakeLinq();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await fake.close();
});

describe("typing", () => {
  it("shows at once, and stays up with a call every 60 seconds", async () => {
    await port().showWorking(conversation, "typing", ctl());
    expect(starts()).toHaveLength(1);
    await oneMinute();
    expect(starts()).toHaveLength(2);
    await oneMinute();
    expect(starts()).toHaveLength(3);
  });

  it("does not refresh before 60 seconds", async () => {
    await port().showWorking(conversation, "typing", ctl());
    vi.advanceTimersByTime(59_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(starts()).toHaveLength(1);
  });

  it("refreshes a full minute after the latest start, not on a keepalive's older phase (KY2)", async () => {
    // A turn that ended on another replica leaves this one's keepalive running until its tick.
    // A new turn here raises typing again, and that start is the refresh to count from.
    const channel = port();
    await channel.showWorking(conversation, "typing", ctl());
    now += 30_000;
    vi.advanceTimersByTime(30_000);
    await channel.showWorking(conversation, "typing", ctl());
    expect(starts()).toHaveLength(2);
    now += 59_000;
    vi.advanceTimersByTime(59_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(starts()).toHaveLength(2);
    now += 1000;
    vi.advanceTimersByTime(1000);
    await vi.waitFor(() => {
      expect(starts()).toHaveLength(3);
    });
  });

  it("stops cleanly from its handle: one clear, and no more refreshes", async () => {
    const handle = await port().showWorking(conversation, "typing", ctl());
    await handle.stop();
    expect(stops()).toHaveLength(1);
    await oneMinute();
    await oneMinute();
    expect(starts()).toHaveLength(1);
  });

  it("stops cleanly when asked by conversation, in the same process", async () => {
    const channel = port();
    await channel.showWorking(conversation, "typing", ctl());
    await channel.stopWorking(conversation, ctl());
    expect(stops()).toHaveLength(1);
    await oneMinute();
    expect(starts()).toHaveLength(1);
  });

  it("clears from a process that never started it", async () => {
    await port().showWorking(conversation, "typing", ctl());
    await port().stopWorking(conversation, ctl());
    expect(stops()).toHaveLength(1);
  });

  it("does not bring it back after another replica ended the turn", async () => {
    // The exploit: a reaction-only turn ends in three seconds on replica B, and replica
    // A would have raised typing again at 60 seconds and kept it up for five minutes.
    let turnOpen = true;
    const replicaA = port(() => Promise.resolve({ ...open(), turnOpen }));
    const replicaB = port(() => Promise.resolve({ ...open(), turnOpen }));
    await replicaA.showWorking(conversation, "typing", ctl());
    turnOpen = false;
    await replicaB.stopWorking(conversation, ctl());
    expect(stops()).toHaveLength(1);
    await oneMinute();
    await oneMinute();
    expect(starts()).toHaveLength(1);
    // It cleared once more on its way out, in case anything raced it.
    expect(stops()).toHaveLength(2);
  });

  it("keeps going while the turn is really open, on whichever replica", async () => {
    await port().showWorking(conversation, "typing", ctl());
    await oneMinute();
    await oneMinute();
    expect(starts()).toHaveLength(3);
    expect(stops()).toHaveLength(0);
  });

  it("gives up after five minutes, when the sweep is about to speak", async () => {
    await port().showWorking(conversation, "typing", ctl());
    /* oxlint-disable eslint/no-await-in-loop -- One tick after another. */
    for (let minute = 0; minute < 8; minute += 1) await oneMinute();
    /* oxlint-enable eslint/no-await-in-loop */
    expect(starts().length).toBe(5);
    expect(stops()).toHaveLength(1);
  });

  it("stops when the records cannot be read, because it is only a courtesy", async () => {
    let healthy = true;
    await port(() =>
      healthy
        ? Promise.resolve(open())
        : Promise.reject(new Error("database down"))
    ).showWorking(conversation, "typing", ctl());
    healthy = false;
    await oneMinute();
    expect(starts()).toHaveLength(1);
  });

  it("does not start a second timer for a second message", async () => {
    const channel = port();
    await channel.showWorking(conversation, "typing", ctl());
    await channel.showWorking(conversation, "typing", ctl());
    expect(starts()).toHaveLength(2);
    await oneMinute();
    expect(starts()).toHaveLength(3);
  });

  it("skips when nothing went out recently, as it would not reach them", async () => {
    await port(() =>
      Promise.resolve({ ...open(), lastOutboundAt: now - 6 * 60 * 1000 })
    ).showWorking(conversation, "typing", ctl());
    expect(starts()).toEqual([]);
    await oneMinute();
    expect(starts()).toEqual([]);
  });

  it("skips for someone we have never written to", async () => {
    await port(() =>
      Promise.resolve({ ...open(), lastOutboundAt: undefined })
    ).showWorking(conversation, "typing", ctl());
    expect(starts()).toEqual([]);
  });

  it("skips when nothing is known at all", async () => {
    await port(() => Promise.resolve(undefined)).showWorking(
      conversation,
      "typing",
      ctl()
    );
    expect(starts()).toEqual([]);
  });

  it("counts a send from this process as recent, with no read", async () => {
    let reads = 0;
    const channel = port(() => {
      reads += 1;
      return Promise.resolve(undefined);
    });
    await channel.say(
      conversation,
      [{ text: "hi" }],
      { idempotencyKey: "k" },
      ctl()
    );
    await channel.showWorking(conversation, "typing", ctl());
    expect(starts()).toHaveLength(1);
    expect(reads).toBe(0);
  });

  it("does not start if a stop got there first", async () => {
    const answer = Promise.withResolvers<ConversationActivity>();
    const channel = port(() => answer.promise);
    const showing = channel.showWorking(conversation, "typing", ctl());
    await channel.stopWorking(conversation, ctl());
    answer.resolve(open());
    await showing;
    expect(starts()).toEqual([]);
  });

  it.each([
    ["RCS", "rcs|dm|+12025551234"],
    ["SMS", "sms|dm|+12025551234"],
    ["a group", "imessage|group|+12025551234"],
    ["no hint", undefined],
  ])("is not attempted on %s", async (_name, deliveryHint) => {
    const where = { ...conversation, deliveryHint };
    const channel = port();
    const handle = await channel.showWorking(where, "typing", ctl());
    await handle.stop();
    await channel.stopWorking(where, ctl());
    expect(starts()).toEqual([]);
    expect(stops()).toEqual([]);
  });

  it("survives Linq refusing, because the line is restricted", async () => {
    fake.failNext(403, 2027);
    const handle = await port().showWorking(conversation, "typing", ctl());
    await handle.stop();
    await oneMinute();
    expect(starts()).toHaveLength(1);
  });
});

describe("read receipts", () => {
  const on = { conversation, messageId: "message-1" };
  const reads = () => fake.requestsTo("POST", /\/chats\/chat-1\/read$/u);

  it("are timed by us, and not at the instant the message landed", async () => {
    const started = Date.now();
    const channel = port();
    const seeing = channel.markSeen(conversation, on, ctl());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reads()).toEqual([]);
    expect(await seeing).toEqual({ mode: "native" });
    expect(reads()).toHaveLength(1);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(500);
    expect(elapsed).toBeLessThan(1500);
  });

  it("land at the same moment from any replica", async () => {
    const elapsed = async () => {
      const started = Date.now();
      await port().markSeen(conversation, on, ctl());
      return Date.now() - started;
    };
    const first = await elapsed();
    const second = await elapsed();
    expect(Math.abs(first - second)).toBeLessThan(150);
  });

  it("stop when the caller gives up", async () => {
    const controller = new AbortController();
    const seeing = port().markSeen(conversation, on, {
      market: "us",
      signal: controller.signal,
    });
    controller.abort();
    expect(await seeing).toMatchObject({ mode: "skipped" });
    expect(reads()).toEqual([]);
  });

  it.each([
    ["a group", "imessage|group|+12025551234"],
    ["SMS", "sms|dm|+12025551234"],
  ])("are skipped in %s", async (_name, deliveryHint) => {
    const where = { ...conversation, deliveryHint };
    expect(
      await port().markSeen(
        where,
        { conversation: where, messageId: "m" },
        ctl()
      )
    ).toMatchObject({ mode: "skipped" });
    expect(reads()).toEqual([]);
  });

  it("go out on RCS", async () => {
    const where = { ...conversation, deliveryHint: "rcs|dm|+12025551234" };
    expect(
      await port().markSeen(
        where,
        { conversation: where, messageId: "m" },
        ctl()
      )
    ).toEqual({ mode: "native" });
  });
});

describe("line health", () => {
  it("reaches the policy of a replica that heard it", async () => {
    const channel = createLinqPort({
      env: {
        LINQ_API_KEY: "test-linq-key",
        LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      },
      fetch: fake.fetch,
      now: () => now,
      routeFor: () => {
        throw new Error("unused");
      },
    });
    await channel.receiveWebhook(
      signedWebhook(
        lineStatus({ status: "FLAGGED", reputation: "CRITICAL", at: now }),
        { at: now }
      ),
      ctl()
    );
    expect(await channel.policy(conversation, ctl())).toMatchObject({
      canSendFreeform: false,
      lineHealth: "flagged",
    });
    await channel.receiveWebhook(
      signedWebhook(
        lineStatus({ status: "ACTIVE", reputation: "HEALTHY", at: now }),
        { at: now }
      ),
      ctl()
    );
    expect(await channel.policy(conversation, ctl())).toMatchObject({
      canSendFreeform: true,
      lineHealth: "healthy",
    });
  });
});
