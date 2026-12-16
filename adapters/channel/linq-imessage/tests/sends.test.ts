/**
 * The real adapter and the real SDK against a fake Linq over real HTTP, so what is
 * checked here is what was on the wire.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type {
  ConversationActivity,
  ConversationRef,
} from "@core/ports/channel";
import { startFakeLinq } from "@tests/helpers/fake-linq";
import type { FakeLinq } from "@tests/helpers/fake-linq";
import { createLinqPort } from "../port";

let fake: FakeLinq;
const ctl = () => ({
  market: "us",
  signal: new AbortController().signal,
});

const conversation: ConversationRef = {
  channel: "imessage",
  conversationId: "chat-1",
  deliveryHint: "imessage|dm|+12025551234",
};
const onRcs: ConversationRef = {
  ...conversation,
  deliveryHint: "rcs|dm|+12025551234",
};
const onSms: ConversationRef = {
  ...conversation,
  deliveryHint: "sms|dm|+12025551234",
};
const inGroup: ConversationRef = {
  ...conversation,
  deliveryHint: "imessage|group|+12025551234",
};

const warm: ConversationActivity = {
  lastOutboundAt: Date.now() - 1000,
  turnOpen: true,
  inboundLastDay: 10,
  outboundLastDay: 3,
};

/** `null` is a conversation our records have never heard of. */
function port(activity: ConversationActivity | null = warm, at?: () => number) {
  return createLinqPort({
    env: {
      LINQ_API_KEY: "test-linq-key",
      LINQ_WEBHOOK_SECRET: "whsec_c2VjcmV0",
    },
    fetch: fake.fetch,
    now: at ?? Date.now,
    routeFor: () => {
      throw new Error("unused");
    },
    conversationActivity: () => Promise.resolve(activity ?? undefined),
  });
}

const sends = () => fake.requestsTo("POST", /\/chats\/[^/]+\/messages$/u);
const sentKeySchema = z.object({
  message: z.object({ idempotency_key: z.string() }),
});
const partsOf = (index: number) => fake.delivered[index]?.parts;

beforeAll(async () => {
  fake = await startFakeLinq();
});
afterAll(async () => {
  await fake.close();
});
beforeEach(async () => {
  await fake.close();
  fake = await startFakeLinq();
});

describe("saying something", () => {
  it("sends text with the API key, to the chat, with a key", async () => {
    const outcomes = await port().say(
      conversation,
      [{ text: "on it" }],
      { idempotencyKey: "turn-1:reply:part-1" },
      ctl()
    );
    expect(outcomes).toEqual([{ mode: "native", id: fake.delivered[0]?.id }]);
    expect(fake.delivered[0]?.chatId).toBe("chat-1");
    expect(partsOf(0)).toEqual([{ type: "text", value: "on it" }]);
    const [request] = sends();
    expect(request?.headers.authorization).toBe("Bearer test-linq-key");
    expect(fake.delivered[0]?.idempotencyKey).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("is not moved by the SDK's own environment variables", async () => {
    vi.stubEnv("LINQ_API_V3_BASE_URL", "https://attacker.example/");
    try {
      await port().say(
        conversation,
        [{ text: "hi" }],
        { idempotencyKey: "k" },
        ctl()
      );
      expect(fake.delivered).toHaveLength(1);
    } finally {
      vi.stubEnv("LINQ_API_V3_BASE_URL", undefined);
    }
  });

  it("paces bubbles, with typing in between, and a longer one waits longer", async () => {
    await port().say(
      conversation,
      [{ text: "first" }, { text: "second one, a little longer than that" }],
      { idempotencyKey: "k" },
      ctl()
    );
    const [first, second] = fake.delivered;
    if (!first || !second) throw new Error("Both should have landed.");
    const gap = second.at - first.at;
    expect(gap).toBeGreaterThanOrEqual(800);
    expect(gap).toBeLessThan(2500);
    expect(fake.requestsTo("POST", /\/chats\/chat-1\/typing$/u).length).toBe(1);
  });

  it("sends the first bubble at once, because a person is waiting", async () => {
    const started = Date.now();
    await port().say(
      conversation,
      [{ text: "first" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(Date.now() - started).toBeLessThan(600);
  });

  it("stops between bubbles when the caller gives up, and says so", async () => {
    const controller = new AbortController();
    const saying = port().say(
      conversation,
      [{ text: "first" }, { text: "second" }],
      { idempotencyKey: "k" },
      { market: "us", signal: controller.signal }
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();
    const outcomes = await saying;
    expect(fake.delivered).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ mode: "native" });
    expect(outcomes[1]).toEqual({
      mode: "skipped",
      reason: "cancelled before it was sent",
    });
  });

  it("does not read anything for one plain bubble, which is the hot path", async () => {
    let reads = 0;
    const counting = createLinqPort({
      env: { LINQ_API_KEY: "test-linq-key" },
      fetch: fake.fetch,
      now: Date.now,
      routeFor: () => {
        throw new Error("unused");
      },
      conversationActivity: () => {
        reads += 1;
        return Promise.resolve(warm);
      },
    });
    await counting.say(
      conversation,
      [{ text: "just this" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(reads).toBe(0);
  });
});

describe("idempotency", () => {
  const say = (channel = port(), key = "k", chat = conversation) =>
    channel.say(chat, [{ text: "once" }], { idempotencyKey: key }, ctl());

  it("puts a key on every send, and a different one on each bubble", async () => {
    await port().say(
      conversation,
      [{ text: "a" }, { text: "b" }],
      { idempotencyKey: "k" },
      ctl()
    );
    const keys = fake.delivered.map((message) => message.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBeTruthy();
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("does not send twice when Linq took it and the answer was lost", async () => {
    fake.loseAnswers(1);
    const outcomes = await say();
    expect(sends()).toHaveLength(2);
    expect(fake.delivered).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({
      mode: "native",
      id: fake.delivered[0]?.id,
    });
    const keys = sends().map(
      (request) => sentKeySchema.parse(request.body).message.idempotency_key
    );
    expect(keys[0]).toBe(keys[1]);
  });

  it("does not send twice from two replicas", async () => {
    await say(port());
    await say(port());
    expect(fake.delivered).toHaveLength(1);
  });

  it("does not let two people's same key collide, which would lose a message", async () => {
    // "disclosure" is one key shared by every first message the core sends.
    const other = { ...conversation, conversationId: "chat-2" };
    await say(port(), "disclosure");
    await say(port(), "disclosure", other);
    expect(fake.delivered.map((message) => message.chatId)).toEqual([
      "chat-1",
      "chat-2",
    ]);
  });

  it("stays inside Linq's limit on a key, however long ours is", async () => {
    await say(port(), "k".repeat(1000));
    expect(fake.delivered[0]?.idempotencyKey?.length).toBeLessThanOrEqual(255);
  });

  it("gives up after a failure that keeps coming, and says so by throwing", async () => {
    fake.failNext(500, 3001, 5);
    await expect(say()).rejects.toMatchObject({ code: "linq.http_500" });
    expect(sends()).toHaveLength(3);
  });

  it("does not retry what Linq says a retry cannot fix", async () => {
    fake.failNext(500, 4006);
    await expect(say()).rejects.toMatchObject({ code: "linq.http_500" });
    expect(sends()).toHaveLength(1);
  });

  it("does not put Linq's words in an error", async () => {
    fake.failNext(400, 1005);
    const failure = await say().catch((cause: unknown) => cause);
    expect(String(failure)).not.toContain("A fake failure");
  });

  it("stops retrying at the caller's deadline", async () => {
    fake.failNext(500, 3001, 5);
    const at = Date.now();
    await expect(
      port().say(
        conversation,
        [{ text: "once" }],
        { idempotencyKey: "k" },
        { ...ctl(), deadlineAt: at + 50 }
      )
    ).rejects.toMatchObject({ code: "linq.http_500" });
    expect(sends()).toHaveLength(1);
  });
});

/**
 * A clock that moves a second on every read of the time a send was made, so a run of sends
 * stays clear of the gap between them without the test waiting for it.
 */
function steppingClock() {
  let at = Date.now();
  return {
    now: () => at,
    step() {
      at += 1000;
    },
  };
}

describe("rate limits", () => {
  it("stops itself at 30 in a minute, with no call", async () => {
    const clock = steppingClock();
    const channel = port(warm, clock.now);
    /* oxlint-disable eslint/no-await-in-loop -- Sends in order, as they would go. */
    for (let index = 0; index < 30; index += 1) {
      const [outcome] = await channel.say(
        conversation,
        [{ text: `message ${String(index)}` }],
        { idempotencyKey: `k-${String(index)}` },
        ctl()
      );
      expect(outcome).toMatchObject({ mode: "native" });
      clock.step();
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const before = sends().length;
    const [held] = await channel.say(
      conversation,
      [{ text: "one too many" }],
      { idempotencyKey: "k-over" },
      ctl()
    );
    expect(held).toMatchObject({ mode: "blocked", reason: "rate" });
    if (held?.mode !== "blocked") throw new Error("Not blocked.");
    const wait = Date.parse(held.retryAfter ?? "") - Date.now();
    expect(wait).toBeGreaterThan(50_000);
    expect(wait).toBeLessThanOrEqual(60_000);
    expect(sends().length).toBe(before);
  });

  it("counts each chat on its own", async () => {
    const clock = steppingClock();
    const channel = port(warm, clock.now);
    /* oxlint-disable eslint/no-await-in-loop -- Sends in order, as they would go. */
    for (let index = 0; index < 30; index += 1) {
      await channel.say(
        conversation,
        [{ text: "x" }],
        { idempotencyKey: `k-${String(index)}` },
        ctl()
      );
      clock.step();
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const [other] = await channel.say(
      { ...conversation, conversationId: "chat-2" },
      [{ text: "x" }],
      { idempotencyKey: "k-other" },
      ctl()
    );
    expect(other).toMatchObject({ mode: "native" });
  });

  it("opens again when a minute has passed", async () => {
    let at = Date.now();
    const channel = port(warm, () => at);
    /* oxlint-disable eslint/no-await-in-loop -- Sends in order, as they would go. */
    for (let index = 0; index < 30; index += 1) {
      await channel.say(
        conversation,
        [{ text: "x" }],
        { idempotencyKey: `k-${String(index)}` },
        ctl()
      );
      at += 1000;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    at += 61_000;
    fake.advance(61_000);
    const [outcome] = await channel.say(
      conversation,
      [{ text: "x" }],
      { idempotencyKey: "k-later" },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "native" });
  });

  it("waits out a short Retry-After, and goes again on the same key", async () => {
    fake.failNext(429, 1007, 1, 1);
    const started = Date.now();
    const [outcome] = await port().say(
      conversation,
      [{ text: "the answer" }],
      { idempotencyKey: "k-paced" },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "native" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    const keys = sends().map(
      (request) => sentKeySchema.parse(request.body).message.idempotency_key
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(fake.delivered).toHaveLength(1);
  });

  it("gives up on a short wait after a few tries, and says when it can go", async () => {
    fake.failNext(429, 1007, 5, 1);
    const [outcome] = await port().say(
      conversation,
      [{ text: "the answer" }],
      { idempotencyKey: "k-tired" },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "blocked", reason: "rate" });
    expect(sends()).toHaveLength(3);
  });

  it("does not sit out a long Retry-After, and says when it can go", async () => {
    fake.failNext(429, 1007, 1, 30);
    const started = Date.now();
    const [outcome] = await port().say(
      conversation,
      [{ text: "the answer" }],
      { idempotencyKey: "k-long" },
      ctl()
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(outcome).toMatchObject({ mode: "blocked", reason: "rate" });
    if (outcome?.mode !== "blocked") throw new Error("Not blocked.");
    expect(Date.parse(outcome.retryAfter ?? "")).toBeGreaterThan(
      started + 29_000
    );
    expect(sends()).toHaveLength(1);
  });

  it("stays inside the caller's deadline while waiting", async () => {
    fake.failNext(429, 1007, 1, 5);
    const [outcome] = await port().say(
      conversation,
      [{ text: "the answer" }],
      { idempotencyKey: "k-deadline" },
      { ...ctl(), deadlineAt: Date.now() + 1000 }
    );
    expect(outcome).toMatchObject({ mode: "blocked", reason: "rate" });
    expect(sends()).toHaveLength(1);
  });

  it("keeps the gap it declares between separate says to a chat", async () => {
    const channel = port();
    await Promise.all(
      ["one", "two", "three"].map((text, index) =>
        channel.say(
          conversation,
          [{ text }],
          { idempotencyKey: `k-gap-${String(index)}` },
          ctl()
        )
      )
    );
    const times = fake.delivered.map((message) => message.at);
    expect(fake.delivered.map((message) => message.parts[0]?.value)).toEqual([
      "one",
      "two",
      "three",
    ]);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(750);
    expect((times[2] ?? 0) - (times[1] ?? 0)).toBeGreaterThanOrEqual(750);
    await expect(channel.policy(conversation, ctl())).resolves.toMatchObject({
      budget: { minGapMs: 800 },
    });
  }, 10_000);

  it("hears Linq's own 429 as a rate block and does not retry it", async () => {
    // Another replica's sends fill the pair's window, which this one cannot see.
    const clock = steppingClock();
    const other = port(warm, clock.now);
    /* oxlint-disable eslint/no-await-in-loop -- Sends in order, as they would go. */
    for (let index = 0; index < 30; index += 1) {
      await other.say(
        conversation,
        [{ text: "x" }],
        { idempotencyKey: `other-${String(index)}` },
        ctl()
      );
      clock.step();
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const before = sends().length;
    const [outcome] = await port().say(
      conversation,
      [{ text: "x" }],
      { idempotencyKey: "mine" },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "blocked", reason: "rate" });
    if (outcome?.mode !== "blocked") throw new Error("Not blocked.");
    const wait = Date.parse(outcome.retryAfter ?? "") - Date.now();
    expect(wait).toBeGreaterThan(40_000);
    expect(wait).toBeLessThanOrEqual(45_000);
    expect(sends().length).toBe(before + 1);
    expect(fake.delivered).toHaveLength(30);
  });

  it("merges a reply when a conversation is past one in for two out", async () => {
    const quiet: ConversationActivity = {
      lastOutboundAt: Date.now() - 1000,
      turnOpen: true,
      inboundLastDay: 1,
      outboundLastDay: 6,
    };
    const outcomes = await port(quiet).say(
      conversation,
      [{ text: "first thought" }, { text: "second thought" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(fake.delivered).toHaveLength(1);
    expect(partsOf(0)).toEqual([
      { type: "text", value: "first thought\nsecond thought" },
    ]);
    expect(outcomes).toEqual([
      expect.objectContaining({ mode: "degraded", as: "one message" }),
      expect.objectContaining({ mode: "degraded", as: "one message" }),
    ]);
  });

  it("keeps bubbles apart while there are replies to go on", async () => {
    await port().say(
      conversation,
      [{ text: "first thought" }, { text: "second thought" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(fake.delivered).toHaveLength(2);
  });

  it("states what is left in the policy, at one in for two out", async () => {
    const policy = (inbound: number, outbound: number) =>
      port({
        lastOutboundAt: Date.now(),
        turnOpen: false,
        inboundLastDay: inbound,
        outboundLastDay: outbound,
      }).policy(conversation, ctl());
    expect((await policy(0, 0)).budget.consecutiveOutboundLeft).toBe(4);
    expect((await policy(1, 2)).budget.consecutiveOutboundLeft).toBe(4);
    expect((await policy(3, 2)).budget.consecutiveOutboundLeft).toBe(8);
    expect((await policy(1, 6)).budget.consecutiveOutboundLeft).toBe(0);
    expect((await policy(1, 20)).budget.consecutiveOutboundLeft).toBe(0);
  });
});

describe("refusals", () => {
  it("hears an opt-out as a block, sends nothing, and does not retry", async () => {
    fake.optOut("chat-1");
    const outcomes = await port().say(
      conversation,
      [{ text: "first" }, { text: "second" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(outcomes).toEqual([
      { mode: "blocked", reason: "opt_out" },
      { mode: "blocked", reason: "opt_out" },
    ]);
    expect(sends()).toHaveLength(1);
  });

  it("hears a restricted line as a block", async () => {
    fake.flagLine();
    expect(
      await port().say(
        conversation,
        [{ text: "x" }],
        { idempotencyKey: "k" },
        ctl()
      )
    ).toEqual([{ mode: "blocked", reason: "line_flagged" }]);
  });
});

describe("links", () => {
  it("sends the one address allowed a card as its own part, around the words", async () => {
    const outcomes = await port().say(
      conversation,
      [{ text: "here you go https://example.com/a?b=1, and that's it" }],
      { idempotencyKey: "k", linkPreview: "https://example.com/a?b=1" },
      ctl()
    );
    expect(fake.delivered.map((message) => message.parts)).toEqual([
      [{ type: "text", value: "here you go" }],
      [{ type: "link", value: "https://example.com/a?b=1" }],
      [{ type: "text", value: ", and that's it" }],
    ]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ mode: "native" });
  });

  // CBK17: the core reads this to keep one reply one message, so a card that would be a message
  // of its own is not asked for beside words.
  it("says a previewed link goes as a message of its own on iMessage and RCS, and SMS draws none", async () => {
    const of = async (ref: ConversationRef) =>
      (await port().capabilities(ref, ctl())).linkPreview;
    expect(await of(conversation)).toBe("own_message");
    expect(await of(onRcs)).toBe("own_message");
    expect(await of(onSms)).toBe("none");
  });

  // Decision SG3: a card is a fetch with nobody clicking, so an address nothing allowed one
  // stays inside its words, as SMS sends it.
  it("keeps an address nothing allowed a card inside its words", async () => {
    await port().say(
      conversation,
      [
        {
          text: "here you go https://example.com/a?b=1, and https://other.example/x",
        },
      ],
      { idempotencyKey: "k", linkPreview: "https://example.com/a?b=1" },
      ctl()
    );
    expect(fake.delivered.map((message) => message.parts)).toEqual([
      [{ type: "text", value: "here you go" }],
      [{ type: "link", value: "https://example.com/a?b=1" }],
      [{ type: "text", value: ", and https://other.example/x" }],
    ]);
  });

  it("leaves punctuation out of the link", async () => {
    await port().say(
      conversation,
      [{ text: "see https://example.com/page." }],
      { idempotencyKey: "k", linkPreview: "https://example.com/page" },
      ctl()
    );
    expect(partsOf(1)).toEqual([
      { type: "link", value: "https://example.com/page" },
    ]);
    expect(partsOf(2)).toEqual([{ type: "text", value: "." }]);
  });

  it("does not make a link the first thing anyone hears from us", async () => {
    await port(null).say(
      conversation,
      [{ text: "https://example.com/start then read this" }],
      { idempotencyKey: "k", linkPreview: "https://example.com/start" },
      ctl()
    );
    expect(fake.delivered.map((message) => message.parts)).toEqual([
      [{ type: "text", value: "then read this" }],
      [{ type: "link", value: "https://example.com/start" }],
    ]);
  });

  // Decision BX3: an address with no card is still a link to read, so it goes after the words.
  it("nor an address with no card, which goes after the words as text", async () => {
    await port(null).say(
      conversation,
      [{ text: "https://example.com/start then read this" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(fake.delivered.map((message) => message.parts)).toEqual([
      [{ type: "text", value: "then read this" }],
      [{ type: "text", value: "https://example.com/start" }],
    ]);
  });

  it("holds a link with nothing to go ahead of it, and says so", async () => {
    const outcomes = await port(null).say(
      conversation,
      [{ text: "https://example.com/start" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(outcomes).toEqual([{ mode: "blocked", reason: "policy" }]);
    expect(fake.delivered).toEqual([]);
  });

  it("knows it spoke here, even when the records have nothing yet", async () => {
    const channel = port(null);
    await channel.say(
      conversation,
      [{ text: "Hey, I'm an AI agent." }],
      { idempotencyKey: "disclosure" },
      ctl()
    );
    const [outcome] = await channel.say(
      conversation,
      [{ text: "https://example.com/start" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "native" });
  });

  it("keeps a link inside the text on SMS, which has no previews", async () => {
    await port().say(
      onSms,
      [{ text: "here https://example.com/a" }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(partsOf(0)).toEqual([
      { type: "text", value: "here https://example.com/a" },
    ]);
  });

  it("leaves a link too long for a link part as text", async () => {
    const long = `https://example.com/${"a".repeat(2100)}`;
    await port().say(
      conversation,
      [{ text: `look ${long}` }],
      { idempotencyKey: "k" },
      ctl()
    );
    expect(partsOf(0)).toEqual([{ type: "text", value: `look ${long}` }]);
  });
});

describe("threaded replies", () => {
  const on = { conversation, messageId: "their-message" };

  it("threads the first message of a reply and only that", async () => {
    await port().say(
      conversation,
      [{ text: "first" }, { text: "second" }],
      { idempotencyKey: "k", replyTo: on },
      ctl()
    );
    expect(fake.delivered[0]?.replyTo).toBe("their-message");
    expect(fake.delivered[1]?.replyTo).toBeUndefined();
  });

  it("sends the words anyway when the message is gone", async () => {
    const [outcome] = await port().say(
      conversation,
      [{ text: "still here" }],
      {
        idempotencyKey: "k",
        replyTo: { conversation, messageId: "message-that-is-gone" },
      },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "native" });
    expect(fake.delivered[0]?.replyTo).toBeUndefined();
  });

  it("says when RCS could not thread it", async () => {
    const [outcome] = await port().say(
      onRcs,
      [{ text: "x" }],
      { idempotencyKey: "k", replyTo: { conversation: onRcs, messageId: "m" } },
      ctl()
    );
    expect(fake.delivered[0]?.replyTo).toBeUndefined();
    expect(outcome).toMatchObject({ mode: "degraded", as: "plain message" });
  });
});

describe("tapbacks out", () => {
  const on = { conversation, messageId: "m1" };
  const reactions = () =>
    fake.requestsTo("POST", /\/messages\/m1\/reactions$/u);

  it.each([
    ["like", "like"],
    ["love", "love"],
    ["laugh", "laugh"],
    ["emphasize", "emphasize"],
  ])("acknowledges %s as a native %s", async (tone, type) => {
    expect(await port().acknowledge(conversation, on, tone, ctl())).toEqual({
      mode: "native",
    });
    expect(reactions()[0]?.body).toEqual({ operation: "add", type });
  });

  it.each([
    ["❤️", "love"],
    ["👍", "like"],
    ["👎", "dislike"],
    ["😂", "laugh"],
    ["‼️", "emphasize"],
    ["❓", "question"],
  ])("maps %s to the native %s", async (emoji, type) => {
    expect(await port().react(conversation, on, emoji, "add", ctl())).toEqual({
      mode: "native",
    });
    expect(reactions()[0]?.body).toEqual({ operation: "add", type });
  });

  it("removes with the same type it added", async () => {
    await port().react(conversation, on, "👍", "remove", ctl());
    expect(reactions()[0]?.body).toEqual({ operation: "remove", type: "like" });
  });

  it("sends any other single emoji as a custom one, on iMessage", async () => {
    await port().react(conversation, on, "🎉", "add", ctl());
    expect(reactions()[0]?.body).toEqual({
      operation: "add",
      type: "custom",
      custom_emoji: "🎉",
    });
  });

  it.each([["not an emoji"], ["🎉🎉"], [""]])(
    "skips %j, which is not one emoji",
    async (emoji) => {
      expect(
        await port().react(conversation, on, emoji, "add", ctl())
      ).toMatchObject({ mode: "skipped" });
      expect(reactions()).toEqual([]);
    }
  );

  it("sends the six on RCS, and skips a custom one there", async () => {
    await port().react(onRcs, on, "👍", "add", ctl());
    expect(reactions()).toHaveLength(1);
    expect(await port().react(onRcs, on, "🎉", "add", ctl())).toMatchObject({
      mode: "skipped",
    });
    expect(reactions()).toHaveLength(1);
  });

  it("does nothing on SMS or in a group", async () => {
    for (const where of [onSms, inGroup]) {
      /* oxlint-disable eslint/no-await-in-loop -- Each case stands alone. */
      expect(await port().acknowledge(where, on, "like", ctl())).toMatchObject({
        mode: "skipped",
      });
      expect(await port().react(where, on, "👍", "add", ctl())).toMatchObject({
        mode: "skipped",
      });
      /* oxlint-enable eslint/no-await-in-loop */
    }
    expect(reactions()).toEqual([]);
  });

  it("skips a tone it has no tapback for", async () => {
    expect(
      await port().acknowledge(conversation, on, "smirk", ctl())
    ).toMatchObject({ mode: "skipped" });
    expect(reactions()).toEqual([]);
  });

  it("says thanks with the heart tapback, as a person would (decision WV6)", async () => {
    expect(await port().acknowledge(conversation, on, "thanks", ctl())).toEqual(
      { mode: "native" }
    );
    expect(reactions()[0]?.body).toEqual({ operation: "add", type: "love" });
  });

  it.each([
    ["celebrate", "🎉"],
    ["sad", "😢"],
    ["grief", "💔"],
  ])("says %s as a custom %s on iMessage", async (tone, emoji) => {
    expect(await port().acknowledge(conversation, on, tone, ctl())).toEqual({
      mode: "native",
    });
    expect(reactions()[0]?.body).toEqual({
      operation: "add",
      type: "custom",
      custom_emoji: emoji,
    });
  });

  it.each([
    ["celebrate", "love"],
    ["sad", "love"],
    ["grief", "love"],
  ])(
    "comes down to %s as a %s tapback on RCS, and says it did",
    async (tone, type) => {
      expect(await port().acknowledge(onRcs, on, tone, ctl())).toEqual({
        mode: "degraded",
        as: type,
        reason: "this transport has only the six tapbacks",
      });
      expect(reactions()[0]?.body).toEqual({ operation: "add", type });
    }
  );

  it("still does nothing with these on SMS or in a group", async () => {
    for (const where of [onSms, inGroup]) {
      expect(
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each case stands alone.
        await port().acknowledge(where, on, "celebrate", ctl())
      ).toMatchObject({ mode: "skipped" });
    }
    expect(reactions()).toEqual([]);
  });
});

describe("choices and handoffs", () => {
  it("asks as numbered text", async () => {
    const outcome = await port().askChoice(
      conversation,
      "which one?",
      [
        { id: "a", label: "the first" },
        { id: "b", label: "the second" },
      ],
      "choice-1",
      ctl()
    );
    expect(partsOf(0)).toEqual([
      { type: "text", value: "which one?\n1. the first\n2. the second" },
    ]);
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "numbered text",
      id: fake.delivered[0]?.id,
    });
    expect(fake.delivered[0]?.idempotencyKey).toBeTruthy();
  });

  it("hands off with words and then the link on its own", async () => {
    const outcome = await port().handoff(
      conversation,
      "oauth",
      "https://agent.example/connect?state=abc",
      "handoff-1",
      ctl()
    );
    expect(fake.delivered.map((message) => message.parts)).toEqual([
      [{ type: "text", value: "Tap to connect your account." }],
      [{ type: "link", value: "https://agent.example/connect?state=abc" }],
    ]);
    expect(outcome).toMatchObject({ mode: "degraded", as: "link" });
  });

  it("puts the words first even on a first message", async () => {
    await port(null).handoff(
      conversation,
      "payment",
      "https://agent.example/pay",
      "handoff-1",
      ctl()
    );
    expect(fake.delivered.map((message) => message.parts)).toEqual([
      [{ type: "text", value: "Tap to finish paying." }],
      [{ type: "link", value: "https://agent.example/pay" }],
    ]);
  });

  it("refuses a link that is not HTTPS", async () => {
    expect(
      await port().handoff(
        conversation,
        "oauth",
        "http://agent.example/connect",
        "handoff-1",
        ctl()
      )
    ).toEqual({ mode: "blocked", reason: "policy" });
    expect(fake.delivered).toEqual([]);
  });
});

describe("edit and unsend", () => {
  async function sentMessage() {
    const [outcome] = await port().say(
      conversation,
      [{ text: "wrong" }],
      { idempotencyKey: "k" },
      ctl()
    );
    if (!outcome || !("id" in outcome) || !outcome.id)
      throw new Error("No id.");
    return { conversation, messageId: outcome.id };
  }

  it("edits within the window", async () => {
    const message = await sentMessage();
    expect(await port().edit(message, "right", ctl())).toEqual({
      mode: "native",
      id: message.messageId,
    });
    expect(
      fake.requestsTo("PATCH", new RegExp(`${message.messageId}$`, "u"))[0]
        ?.body
    ).toEqual({ text: "right" });
    expect(fake.delivered).toHaveLength(1);
  });

  it("sends a correction past the window, threaded to what it corrects", async () => {
    const message = await sentMessage();
    fake.advance(16 * 60 * 1000);
    const later = port(warm, () => Date.now() + 16 * 60 * 1000);
    const outcome = await later.edit(message, "right", ctl());
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "correction bubble",
    });
    expect(fake.requestsTo("PATCH", /.*/u)).toEqual([]);
    expect(partsOf(1)).toEqual([{ type: "text", value: "right" }]);
    expect(fake.delivered[1]?.replyTo).toBe(message.messageId);
  });

  it("sends a correction when Linq refuses, as after five edits", async () => {
    const message = await sentMessage();
    const channel = port();
    /* oxlint-disable eslint/no-await-in-loop -- Edits happen one after another. */
    for (let index = 0; index < 5; index += 1) {
      expect(
        await channel.edit(message, `right ${String(index)}`, ctl())
      ).toMatchObject({ mode: "native" });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(await channel.edit(message, "right again", ctl())).toMatchObject({
      mode: "degraded",
      as: "correction bubble",
    });
  });

  it("corrects on RCS, where nothing can be edited, with no thread", async () => {
    const outcome = await port().edit(
      { conversation: onRcs, messageId: "m1" },
      "right",
      ctl()
    );
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "correction bubble",
    });
    expect(fake.delivered[0]?.replyTo).toBeUndefined();
    expect(fake.requestsTo("PATCH", /.*/u)).toEqual([]);
  });

  it("does not send a correction twice", async () => {
    const message = { conversation: onRcs, messageId: "m1" };
    await port().edit(message, "right", ctl());
    await port().edit(message, "right", ctl());
    expect(fake.delivered).toHaveLength(1);
  });

  it("reports unsend as skipped and never calls delete, which fools nobody", async () => {
    expect(
      await port().unsend({ conversation, messageId: "m1" }, ctl())
    ).toMatchObject({ mode: "skipped" });
    expect(fake.requests).toEqual([]);
  });
});

describe("files", () => {
  const photo = {
    name: "../../etc/photo.jpg",
    mediaType: "image/jpeg",
    bytes: new TextEncoder().encode("jpeg bytes"),
  };

  it("uploads first, so nothing has to host a person's file", async () => {
    const outcome = await port().sendFile(
      conversation,
      photo,
      { idempotencyKey: "file-1", caption: "here" },
      ctl()
    );
    const [created] = fake.requestsTo("POST", /\/v3\/attachments$/u);
    expect(created?.body).toEqual({
      content_type: "image/jpeg",
      filename: "photo.jpg",
      size_bytes: photo.bytes.byteLength,
    });
    const [upload] = [...fake.uploads.values()];
    expect(upload?.bytes?.toString()).toBe("jpeg bytes");
    const [id] = [...fake.uploads.keys()];
    expect(partsOf(0)).toEqual([
      { type: "text", value: "here" },
      { type: "media", attachment_id: id },
    ]);
    expect(fake.delivered[0]?.idempotencyKey).toBeTruthy();
    expect(outcome).toMatchObject({ mode: "native" });
  });

  it("follows no redirect with a person's file", async () => {
    const seen: RequestInit[] = [];
    const watching = createLinqPort({
      env: {
        LINQ_API_KEY: "test-linq-key",
        LINQ_WEBHOOK_SECRET: "whsec_c2VjcmV0",
      },
      fetch: (input, init) => {
        const { hostname } = new URL(
          input instanceof Request ? input.url : input
        );
        if (hostname === "uploads.linq.test") seen.push(init ?? {});
        return fake.fetch(input, init);
      },
      now: Date.now,
      routeFor: () => {
        throw new Error("unused");
      },
      conversationActivity: () => Promise.resolve(warm),
    });
    await watching.sendFile(
      conversation,
      photo,
      { idempotencyKey: "file-redirect", caption: "here" },
      ctl()
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.redirect).toBe("error");
  });

  it("does not send the upload's bytes to the API, or the key to the upload", async () => {
    await port().sendFile(
      conversation,
      photo,
      { idempotencyKey: "file-1" },
      ctl()
    );
    const [put] = fake.requestsTo("PUT", /\/upload\//u);
    expect(put?.headers.authorization).toBeUndefined();
  });

  it("keeps a caption's address in its words, with no card a provider fetches (WV5, finding 1)", async () => {
    await port().sendFile(
      conversation,
      photo,
      { idempotencyKey: "file-1", caption: "more at https://example.com/more" },
      ctl()
    );
    expect(partsOf(0)?.[0]).toEqual({
      type: "text",
      value: "more at https://example.com/more",
    });
    expect(
      fake.delivered.flatMap((message) => message.parts),
      "a caption's address went as a link card"
    ).not.toContainEqual({ type: "link", value: "https://example.com/more" });
  });

  it("sends a file's link a page gave as words, with no card a provider fetches (finding 1)", async () => {
    await port().sendFile(
      conversation,
      photo,
      {
        idempotencyKey: "file-links",
        links: [
          { label: "2 · Open on shop.example", url: "https://shop.example/x" },
        ],
      },
      ctl()
    );
    const parts = fake.delivered.flatMap((message) => message.parts);
    expect(
      parts,
      "a link the browser reported went as a link card"
    ).not.toContainEqual({ type: "link", value: "https://shop.example/x" });
    expect(parts).toContainEqual({
      type: "text",
      value: "https://shop.example/x",
    });
  });

  it("keeps the card of a file's link code minted as ours (finding 1, PR6)", async () => {
    await port().sendFile(
      conversation,
      photo,
      {
        idempotencyKey: "file-own-link",
        links: [
          {
            label: "How I got this",
            url: "https://agent.example/files/p1",
            ownLink: true,
          },
        ],
      },
      ctl()
    );
    expect(fake.delivered.flatMap((message) => message.parts)).toContainEqual({
      type: "link",
      value: "https://agent.example/files/p1",
    });
  });

  it("sends a button's page address as words, and only our own as a card (finding 1)", async () => {
    await port().say(
      conversation,
      [{ text: "Here it is." }],
      {
        idempotencyKey: "buttons-own",
        buttons: [
          [
            {
              kind: "url",
              label: "Open on shop.example",
              value: "https://shop.example/cart",
            },
          ],
          [
            {
              kind: "app",
              label: "Open",
              value: "https://agent.example/files/p2",
              ownLink: true,
            },
          ],
        ],
      },
      ctl()
    );
    const parts = fake.delivered.flatMap((message) => message.parts);
    expect(
      parts,
      "a page's address on a button went as a link card"
    ).not.toContainEqual({ type: "link", value: "https://shop.example/cart" });
    expect(parts).toContainEqual({
      type: "text",
      value: "https://shop.example/cart",
    });
    expect(parts).toContainEqual({
      type: "link",
      value: "https://agent.example/files/p2",
    });
  });

  it("moves out of a caption, as a card, only the address allowed a preview", async () => {
    await port().sendFile(
      conversation,
      photo,
      {
        idempotencyKey: "file-1",
        caption: "more at https://example.com/more",
        linkPreview: "https://example.com/more",
      },
      ctl()
    );
    expect(partsOf(1)).toEqual([
      { type: "link", value: "https://example.com/more" },
    ]);
  });

  it("keeps an album caption's address in its words too (finding 1)", async () => {
    const linq = port();
    if (!linq.sendAlbum) throw new Error("Linq sends albums.");
    await linq.sendAlbum(
      conversation,
      [photo, photo],
      { idempotencyKey: "album-1", caption: "carts at https://example.com/c" },
      ctl()
    );
    expect(
      fake.delivered.flatMap((message) => message.parts),
      "an album caption's address went as a link card"
    ).not.toContainEqual({ type: "link", value: "https://example.com/c" });
  });

  it("does not make media the first message", async () => {
    expect(
      await port(null).sendFile(
        conversation,
        photo,
        { idempotencyKey: "file-1" },
        ctl()
      )
    ).toEqual({ mode: "blocked", reason: "policy" });
    expect(fake.requests).toEqual([]);
  });

  it("sends a link instead of a type Linq refuses, when there is one", async () => {
    const outcome = await port().sendFile(
      conversation,
      { ...photo, name: "a.webp", mediaType: "image/webp" },
      { idempotencyKey: "file-1", fallbackUrl: "https://agent.example/f/1" },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "degraded", as: "link" });
    expect(partsOf(0)).toEqual([
      { type: "link", value: "https://agent.example/f/1" },
    ]);
  });

  it("is honest when it has no way to send it", async () => {
    expect(
      await port().sendFile(
        conversation,
        { ...photo, name: "a.webp", mediaType: "image/webp" },
        { idempotencyKey: "file-1" },
        ctl()
      )
    ).toMatchObject({ mode: "skipped" });
    expect(fake.delivered).toEqual([]);
  });

  it("will not send a document by SMS, and will send a picture", async () => {
    expect(
      await port().sendFile(
        onSms,
        { ...photo, name: "a.pdf", mediaType: "application/pdf" },
        { idempotencyKey: "file-1" },
        ctl()
      )
    ).toMatchObject({ mode: "skipped" });
    expect(
      await port().sendFile(onSms, photo, { idempotencyKey: "file-2" }, ctl())
    ).toMatchObject({ mode: "native" });
  });
});

describe("voice memos", () => {
  const memo = {
    name: "reply.m4a",
    mediaType: "audio/x-m4a",
    bytes: new TextEncoder().encode("m4a bytes"),
  };
  const memoCalls = () =>
    fake.requestsTo("POST", /\/chats\/chat-1\/voicememo$/u);

  it("goes through the upload path, so no public URL is needed", async () => {
    const outcome = await port().sendVoice(
      conversation,
      memo,
      { idempotencyKey: "voice-1" },
      ctl()
    );
    const [id] = [...fake.uploads.keys()];
    expect(fake.uploads.get(id ?? "")?.bytes?.toString()).toBe("m4a bytes");
    expect(memoCalls()[0]?.body).toEqual({ attachment_id: id });
    expect(outcome).toEqual({ mode: "native", id: fake.delivered[0]?.id });
    expect(memoCalls()[0]?.headers["idempotency-key"]).toBeTruthy();
  });

  it("takes M4A under its other name", async () => {
    expect(
      await port().sendVoice(
        conversation,
        { ...memo, mediaType: "audio/mp4" },
        { idempotencyKey: "voice-1" },
        ctl()
      )
    ).toMatchObject({ mode: "native" });
  });

  it("does not send the same memo twice from this process", async () => {
    const channel = port();
    await channel.sendVoice(
      conversation,
      memo,
      { idempotencyKey: "voice-1" },
      ctl()
    );
    await channel.sendVoice(
      conversation,
      memo,
      { idempotencyKey: "voice-1" },
      ctl()
    );
    expect(memoCalls()).toHaveLength(1);
    expect(fake.delivered).toHaveLength(1);
  });

  it("makes one attempt, because that endpoint documents no key to protect a second", async () => {
    fake.failNext(500, 3001, 1);
    // The failure lands on the attachment step first.
    await expect(
      port().sendVoice(conversation, memo, { idempotencyKey: "voice-1" }, ctl())
    ).rejects.toMatchObject({ code: "linq.http_500" });
    expect(memoCalls()).toEqual([]);
  });

  it("refuses a format Linq would refuse, rather than a silent failure", async () => {
    expect(
      await port().sendVoice(
        conversation,
        { ...memo, mediaType: "audio/ogg" },
        { idempotencyKey: "voice-1" },
        ctl()
      )
    ).toMatchObject({ mode: "skipped" });
    expect(fake.requests).toEqual([]);
  });

  it("goes as a plain audio file on RCS, with a key", async () => {
    const outcome = await port().sendVoice(
      onRcs,
      memo,
      { idempotencyKey: "voice-1" },
      ctl()
    );
    expect(memoCalls()).toEqual([]);
    expect(outcome).toMatchObject({ mode: "degraded", as: "audio file" });
    expect(fake.delivered[0]?.idempotencyKey).toBeTruthy();
  });

  it("does not exist on SMS", async () => {
    expect(
      await port().sendVoice(onSms, memo, { idempotencyKey: "v" }, ctl())
    ).toMatchObject({ mode: "skipped" });
    expect(fake.requests).toEqual([]);
  });
});

describe("what a conversation can do", () => {
  it("depends on what carries it", async () => {
    const of = (ref: ConversationRef) => port().capabilities(ref, ctl());
    expect(await of(conversation)).toMatchObject({
      transport: "imessage",
      typing: { out: "native", refreshMs: 60_000 },
      threadedReply: "native",
      reaction: { out: "native", arbitraryEmoji: true },
      edit: { support: "native", windowMs: 15 * 60 * 1000, maxEdits: 5 },
      unsend: { support: "none" },
      voiceNote: { out: "native" },
      choices: { support: "emulated" },
    });
    expect(await of(onRcs)).toMatchObject({
      transport: "rcs",
      typing: { out: "none" },
      threadedReply: "none",
      reaction: { out: "native", arbitraryEmoji: false },
      edit: { support: "emulated" },
      voiceNote: { out: "emulated" },
    });
    expect(await of(onSms)).toMatchObject({
      transport: "sms",
      typing: { out: "none" },
      reaction: { out: "none" },
      read: { out: "none" },
      delivery: { delivered: false, read: false },
    });
  });

  it("offers a group nothing but a note", async () => {
    expect(await port().capabilities(inGroup, ctl())).toMatchObject({
      group: { member: false },
      reaction: { out: "none" },
      typing: { out: "none" },
      read: { out: "none" },
    });
  });

  it("takes a hint it cannot read as the least it could be", async () => {
    expect(
      await port().capabilities(
        { channel: "imessage", conversationId: "chat-1" },
        ctl()
      )
    ).toMatchObject({ transport: "sms" });
  });

  it("reads the chat's health and the line's reputation in its policy", async () => {
    expect(await port().policy(conversation, ctl())).toMatchObject({
      canSendFreeform: true,
      canInitiate: "no",
      lineHealth: "healthy",
    });
    fake.setChatHealth("OPTED_OUT");
    expect(await port().policy(conversation, ctl())).toMatchObject({
      canSendFreeform: false,
    });
    fake.setChatHealth("HEALTHY");
    fake.setLineReputation("CRITICAL");
    expect(await port().policy(conversation, ctl())).toMatchObject({
      canSendFreeform: false,
      lineHealth: "critical",
    });
  });

  it("never opens a conversation first", async () => {
    expect(
      await port().initiate(
        { channel: "imessage", address: "+12025550123" },
        { purpose: "x", idempotencyKey: "k", text: "hi" },
        ctl()
      )
    ).toEqual({ mode: "blocked", reason: "policy" });
    expect(fake.requests).toEqual([]);
  });

  it("states the relay plainly and claims nothing the evidence does not", async () => {
    const path = await port().dataPath(conversation, ctl());
    expect(path.relay).toEqual(["Linq", "Apple"]);
    expect(path.relayRetention).toContain("up to 4 hours");
    expect(path).not.toHaveProperty("trainingBarredBy");
  });
});
