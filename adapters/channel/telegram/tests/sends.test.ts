import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { floodReply, refusal, textOf } from "@tests/helpers/fake-telegram";
import { gifOf, mp4Of, webpOf } from "@tests/helpers/out-media-fixtures";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { ctl, direct, fakeBotApi, group, messageIn, portOn } from "./harness";

let fake: FakeTelegram;

beforeAll(async () => {
  fake = await fakeBotApi();
});

afterEach(() => {
  fake.reset();
});

afterAll(async () => {
  await fake.close();
});

describe("say", () => {
  it("delivers plain text, reporting each bubble and its message id", async () => {
    const outcomes = await portOn(fake).say(
      direct,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes).toEqual([{ mode: "native", id: "101" }]);
    const [sent] = fake.callsTo("sendMessage");
    expect(sent?.params).toEqual({
      chat_id: "4242",
      text: "hello",
      link_preview_options: { is_disabled: true },
    });
  });

  it("shows one source's preview card when told to, on that bubble only (decision WV5)", async () => {
    const source = "https://www.weather.com.au/nsw/sydney/sydney";
    await portOn(fake).say(
      direct,
      [{ text: "It's 15.9°C, feels like 10°C." }, { text: source }],
      { idempotencyKey: "weather", linkPreview: source },
      ctl
    );
    const [words, link] = fake.callsTo("sendMessage");
    expect(words?.params.link_preview_options).toEqual({ is_disabled: true });
    expect(link?.params.link_preview_options).toEqual({
      url: source,
      is_disabled: false,
    });
  }, 10_000);

  it("keeps every preview off when the address named is not in what is said", async () => {
    await portOn(fake).say(
      direct,
      [{ text: "see https://elsewhere.example/x" }],
      {
        idempotencyKey: "other",
        linkPreview: "https://www.weather.com.au/nsw/sydney/sydney",
      },
      ctl
    );
    const [sent] = fake.callsTo("sendMessage");
    expect(sent?.params.link_preview_options).toEqual({ is_disabled: true });
  });

  it("keeps at least a second between messages, measured at Telegram", async () => {
    const port = portOn(fake);
    await port.say(
      direct,
      [{ text: "one" }, { text: "two" }, { text: "three" }],
      { idempotencyKey: "k" },
      ctl
    );
    const times = fake.callsTo("sendMessage").map((call) => call.at);
    expect(times).toHaveLength(3);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(950);
    expect((times[2] ?? 0) - (times[1] ?? 0)).toBeGreaterThanOrEqual(950);
  }, 10_000);

  it("counts the gap from when a send started, so a slow answer does not add to it", async () => {
    const port = portOn(fake);
    fake.script("sendMessage", {
      status: 200,
      body: { ok: true, result: { message_id: 1 } },
      delayMs: 400,
    });
    await port.say(
      direct,
      [{ text: "one" }, { text: "two" }],
      { idempotencyKey: "slow" },
      ctl
    );
    const [first, second] = fake.callsTo("sendMessage");
    const gap = (second?.at ?? 0) - (first?.at ?? 0);
    expect(gap).toBeGreaterThanOrEqual(950);
    expect(gap).toBeLessThan(1300);
  }, 10_000);

  it("keeps the gap across separate calls, and does not make other chats wait", async () => {
    const port = portOn(fake);
    await port.say(direct, [{ text: "first" }], { idempotencyKey: "a" }, ctl);
    const started = Date.now();
    await port.say(
      { ...direct, conversationId: "999" },
      [{ text: "elsewhere" }],
      { idempotencyKey: "b" },
      ctl
    );
    expect(Date.now() - started).toBeLessThan(500);
    await port.say(direct, [{ text: "second" }], { idempotencyKey: "c" }, ctl);
    const [first, , second] = fake.callsTo("sendMessage");
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(950);
  }, 10_000);

  it("does not let two calls to one chat interleave their bubbles", async () => {
    const port = portOn(fake);
    await Promise.all([
      port.say(
        direct,
        [{ text: "a1" }, { text: "a2" }],
        { idempotencyKey: "a" },
        ctl
      ),
      port.say(direct, [{ text: "b1" }], { idempotencyKey: "b" }, ctl),
    ]);
    expect(fake.callsTo("sendMessage").map((call) => call.params.text)).toEqual(
      ["a1", "a2", "b1"]
    );
  }, 10_000);

  it("waits out a 429 for as long as Telegram says, then delivers", async () => {
    fake.script("sendMessage", floodReply(1));
    const started = Date.now();
    const outcomes = await portOn(fake).say(
      direct,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes).toEqual([{ mode: "native", id: "101" }]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(fake.callsTo("sendMessage")).toHaveLength(2);
  }, 10_000);

  it("turns off a link's preview, so Telegram's servers fetch nothing a model wrote", async () => {
    await portOn(fake).say(
      direct,
      [{ text: "look at https://example.com/?secret=1" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(fake.callsTo("sendMessage")[0]?.params).toMatchObject({
      link_preview_options: { is_disabled: true },
    });
  });

  it("still tries a reply after a flood limit on the typing signal", async () => {
    fake.script("sendChatAction", floodReply(30));
    const port = portOn(fake);
    const handle = await port.showWorking(direct, "typing", ctl);
    const [outcome] = await port.say(
      direct,
      [{ text: "the answer" }],
      { idempotencyKey: "k" },
      ctl
    );
    await handle.stop();
    expect(outcome).toMatchObject({ mode: "native" });
    expect(fake.callsTo("sendMessage")).toHaveLength(1);
  });

  it("reports a long flood wait as blocked, with when it will clear, and does not sleep through it", async () => {
    fake.script("sendMessage", floodReply(120));
    const now = Date.now();
    const port = portOn(fake);
    const started = Date.now();
    const [outcome] = await port.say(
      direct,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(outcome).toMatchObject({ mode: "blocked", reason: "rate" });
    if (outcome?.mode !== "blocked") throw new Error("Expected blocked.");
    expect(Date.parse(outcome.retryAfter ?? "")).toBeGreaterThanOrEqual(
      now + 119_000
    );
    // Every later send to this chat already knows, so it does not hit the limit again.
    const [next] = await port.say(
      direct,
      [{ text: "again" }],
      { idempotencyKey: "k2" },
      ctl
    );
    expect(next).toMatchObject({ mode: "blocked", reason: "rate" });
    expect(fake.callsTo("sendMessage")).toHaveLength(1);
  });

  it("stops retrying a 429 once the deadline is past", async () => {
    fake.script("sendMessage", floodReply(5));
    const [outcome] = await portOn(fake).say(
      direct,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      { ...ctl, deadlineAt: Date.now() + 1000 }
    );
    expect(outcome).toMatchObject({ mode: "blocked", reason: "rate" });
    expect(fake.callsTo("sendMessage")).toHaveLength(1);
  });

  it("blocks the rest of a burst when one bubble is blocked, rather than skipping ahead", async () => {
    fake.script(
      "sendMessage",
      refusal(403, "Forbidden: bot was blocked by the user")
    );
    const outcomes = await portOn(fake).say(
      direct,
      [{ text: "one" }, { text: "two" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes).toEqual([
      { mode: "blocked", reason: "opt_out" },
      { mode: "blocked", reason: "opt_out" },
    ]);
    expect(fake.callsTo("sendMessage")).toHaveLength(1);
  });

  it("fails a send on a server error, so a failure is never silent", async () => {
    fake.script("sendMessage", refusal(500, "Internal Server Error"));
    await expect(
      portOn(fake).say(direct, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
    ).rejects.toMatchObject({ code: "telegram.server", retryable: true });
    // It may have landed, and Telegram has no idempotency key, so it is not sent again.
    expect(fake.callsTo("sendMessage")).toHaveLength(1);
  });

  it("does not send a bubble twice when a retry carries the same key", async () => {
    const port = portOn(fake);
    fake.script(
      "sendMessage",
      { status: 200, body: { ok: true, result: { message_id: 1 } } },
      refusal(500, "Internal Server Error")
    );
    await expect(
      port.say(
        direct,
        [{ text: "one" }, { text: "two" }],
        { idempotencyKey: "k" },
        ctl
      )
    ).rejects.toMatchObject({ code: "telegram.server" });
    const outcomes = await port.say(
      direct,
      [{ text: "one" }, { text: "two" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes).toHaveLength(2);
    expect(fake.callsTo("sendMessage").map((call) => call.params.text)).toEqual(
      ["one", "two", "two"]
    );
  }, 10_000);

  it("does not mistake the same key in another chat for a repeat", async () => {
    const port = portOn(fake);
    await port.say(
      direct,
      [{ text: "hi" }],
      { idempotencyKey: "disclosure" },
      ctl
    );
    await port.say(
      { ...direct, conversationId: "999" },
      [{ text: "hi" }],
      { idempotencyKey: "disclosure" },
      ctl
    );
    expect(fake.callsTo("sendMessage")).toHaveLength(2);
  });

  it("splits text past Telegram's limit on a word break, and says it did", async () => {
    const word = "word ";
    const text = word.repeat(1000);
    const [outcome] = await portOn(fake).say(
      direct,
      [{ text }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcome).toMatchObject({ mode: "degraded", as: "2 messages" });
    const sent = fake.callsTo("sendMessage").map(textOf);
    expect(sent).toHaveLength(2);
    expect(sent.every((part) => part.length <= 4096)).toBe(true);
    expect(sent.join(" ").replaceAll(/\s+/gu, " ").trim()).toBe(text.trim());
  }, 10_000);

  it("skips an empty bubble, which is not an error", async () => {
    const [outcome] = await portOn(fake).say(
      direct,
      [{ text: "" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcome).toEqual({ mode: "skipped", reason: "nothing to say" });
    expect(fake.calls).toEqual([]);
  });

  it("threads a reply on the message it answers, and clears a keyboard when told", async () => {
    await portOn(fake).say(
      direct,
      [{ text: "answer" }],
      {
        idempotencyKey: "k",
        replyTo: messageIn(direct),
        dismissPrompt: true,
      },
      ctl
    );
    expect(fake.callsTo("sendMessage")[0]?.params).toMatchObject({
      reply_parameters: { message_id: 55, allow_sending_without_reply: true },
      reply_markup: { remove_keyboard: true },
    });
  });
});

describe("reactions", () => {
  const reactionsSent = () =>
    fake.callsTo("setMessageReaction").map((call) => call.params.reaction);

  it("acknowledges with the reaction a tone maps to", async () => {
    const port = portOn(fake);
    for (const [tone, emoji] of [
      ["like", "👍"],
      ["love", "❤"],
      ["laugh", "🤣"],
      ["emphasize", "🤯"],
      ["thanks", "❤"],
      ["celebrate", "🎉"],
      ["sad", "😢"],
      // A broken heart on grave news, from the fixed set (SXSF-6).
      ["grief", "💔"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time reads better than a race, and the order is what is checked.
      await expect(
        port.acknowledge(direct, messageIn(direct), tone, ctl)
      ).resolves.toEqual({ mode: "native" });
      expect(reactionsSent().at(-1)).toEqual([{ type: "emoji", emoji }]);
    }
    expect(fake.callsTo("setMessageReaction")[0]?.params).toMatchObject({
      chat_id: "4242",
      message_id: 55,
    });
  });

  it.each([
    ["reminder", "✍"],
    ["done", "👌"],
    ["data", "👀"],
  ])(
    "says %s with the nearest Telegram has, %s, and says it came close",
    async (tone, emoji) => {
      await expect(
        portOn(fake).acknowledge(direct, messageIn(direct), tone, ctl)
      ).resolves.toEqual({
        mode: "degraded",
        as: emoji,
        reason: "Telegram has a fixed set of reactions",
      });
      expect(reactionsSent().at(-1)).toEqual([{ type: "emoji", emoji }]);
    }
  );

  it("skips a tone with no reaction, and sends nothing", async () => {
    await expect(
      portOn(fake).acknowledge(direct, messageIn(direct), "unknown", ctl)
    ).resolves.toEqual({
      mode: "skipped",
      reason: "no reaction for this tone",
    });
    expect(fake.calls).toEqual([]);
  });

  it("treats an emoji in Telegram's set as native, however it is presented", async () => {
    const port = portOn(fake);
    await expect(
      port.react(direct, messageIn(direct), "🔥", "add", ctl)
    ).resolves.toEqual({ mode: "native" });
    // The red heart usually arrives with a presentation selector.
    await expect(
      port.react(direct, messageIn(direct), "❤️", "add", ctl)
    ).resolves.toEqual({ mode: "native" });
    expect(reactionsSent().at(-1)).toEqual([{ type: "emoji", emoji: "❤" }]);
    // A skin tone is the same thumb.
    await port.react(direct, messageIn(direct), "👍🏽", "add", ctl);
    expect(reactionsSent().at(-1)).toEqual([{ type: "emoji", emoji: "👍" }]);
  });

  it("maps an emoji Telegram lacks to the nearest one, and says it did", async () => {
    await expect(
      portOn(fake).react(direct, messageIn(direct), "😂", "add", ctl)
    ).resolves.toMatchObject({ mode: "degraded", as: "🤣" });
    expect(reactionsSent()).toEqual([[{ type: "emoji", emoji: "🤣" }]]);
  });

  it("skips an emoji with nothing close, and never sends one Telegram would refuse", async () => {
    await expect(
      portOn(fake).react(direct, messageIn(direct), "🛰️", "add", ctl)
    ).resolves.toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });

  it("removes with an empty list", async () => {
    await portOn(fake).react(direct, messageIn(direct), "🔥", "remove", ctl);
    expect(reactionsSent()).toEqual([[]]);
  });

  it("gives up quietly when Telegram refuses, because a reaction is a courtesy", async () => {
    fake.script(
      "setMessageReaction",
      refusal(400, "Bad Request: REACTION_INVALID")
    );
    await expect(
      portOn(fake).acknowledge(direct, messageIn(direct), "like", ctl)
    ).resolves.toMatchObject({ mode: "skipped" });
  });

  it("has no read receipts to send", async () => {
    await expect(
      portOn(fake).markSeen(direct, messageIn(direct), ctl)
    ).resolves.toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });
});

/** Only the repeating timer is faked. The calls it makes are real. */
function fakeInterval() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
}

describe("the typing signal", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function settle(count: number) {
    await vi.waitFor(() => {
      expect(fake.callsTo("sendChatAction").length).toBe(count);
    });
  }

  it("shows it at once and refreshes every 4 seconds until it is stopped", async () => {
    fakeInterval();
    const handle = await portOn(fake).showWorking(direct, "typing", ctl);
    await settle(1);
    expect(fake.callsTo("sendChatAction")[0]?.params).toEqual({
      chat_id: "4242",
      action: "typing",
    });
    vi.advanceTimersByTime(3999);
    await settle(1);
    vi.advanceTimersByTime(1);
    await settle(2);
    vi.advanceTimersByTime(4000);
    await settle(3);
    await handle.stop();
    vi.advanceTimersByTime(40_000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(3);
  });

  it("stops from anywhere on this process, whoever holds the handle", async () => {
    fakeInterval();
    const port = portOn(fake);
    await port.showWorking(direct, "typing", ctl);
    await port.stopWorking(direct, ctl);
    vi.advanceTimersByTime(40_000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(1);
  });

  it("keeps going until the last of two overlapping handles stops", async () => {
    fakeInterval();
    const port = portOn(fake);
    const first = await port.showWorking(direct, "typing", ctl);
    const second = await port.showWorking(direct, "typing", ctl);
    await first.stop();
    // A second stop on the same handle must not take the other one's share.
    await first.stop();
    vi.advanceTimersByTime(4000);
    await settle(3);
    await second.stop();
    vi.advanceTimersByTime(40_000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(3);
  });

  it("gives up by itself if nothing ever stops it", async () => {
    fakeInterval();
    let now = Date.now();
    const port = portOn(fake, { now: () => now });
    await port.showWorking(direct, "typing", ctl);
    now += 121_000;
    vi.advanceTimersByTime(4000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(1);
  });

  it("stops when the turn ended on another replica, which this process would never hear", async () => {
    fakeInterval();
    let turnOpen = true;
    const port = portOn(fake, {
      conversationActivity: () =>
        Promise.resolve({ turnOpen, inboundLastDay: 1, outboundLastDay: 1 }),
    });
    await port.showWorking(direct, "typing", ctl);
    vi.advanceTimersByTime(4000);
    await settle(2);
    turnOpen = false;
    vi.advanceTimersByTime(4000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    vi.advanceTimersByTime(40_000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(2);
  });

  it("stops when a quick turn came and went on another replica between two looks", async () => {
    fakeInterval();
    const repliedAt = Date.now() + 1000;
    const port = portOn(fake, {
      conversationActivity: () =>
        Promise.resolve({
          turnOpen: false,
          lastOutboundAt: repliedAt,
          inboundLastDay: 1,
          outboundLastDay: 1,
        }),
    });
    await port.showWorking(direct, "typing", ctl);
    vi.advanceTimersByTime(4000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    vi.advanceTimersByTime(40_000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(1);
  });

  it("does not take a turn that has not opened yet for one that ended", async () => {
    fakeInterval();
    let now = Date.now();
    const port = portOn(fake, {
      now: () => now,
      conversationActivity: () =>
        Promise.resolve({
          turnOpen: false,
          inboundLastDay: 1,
          outboundLastDay: 0,
        }),
    });
    await port.showWorking(direct, "typing", ctl);
    vi.advanceTimersByTime(4000);
    await settle(2);
    now += 16_000;
    vi.advanceTimersByTime(4000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(2);
  });

  it("stops refreshing for someone who blocked the bot", async () => {
    fakeInterval();
    fake.script(
      "sendChatAction",
      { status: 200, body: { ok: true, result: true } },
      refusal(403, "Forbidden: bot was blocked by the user")
    );
    await portOn(fake).showWorking(direct, "typing", ctl);
    vi.advanceTimersByTime(4000);
    await settle(2);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    vi.advanceTimersByTime(8000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(2);
  });

  it("does not refresh into a flood limit, and does not fail for one", async () => {
    fakeInterval();
    fake.script("sendChatAction", floodReply(30));
    const port = portOn(fake);
    const handle = await port.showWorking(direct, "typing", ctl);
    vi.advanceTimersByTime(4000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(1);
    await handle.stop();
  });

  it("rejects for the caller to log when the first signal cannot be sent, and leaves no timer", async () => {
    fakeInterval();
    fake.script("sendChatAction", refusal(400, "Bad Request: chat not found"));
    await expect(
      portOn(fake).showWorking(direct, "typing", ctl)
    ).rejects.toMatchObject({ code: "telegram.bad_request" });
    vi.advanceTimersByTime(40_000);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(fake.callsTo("sendChatAction")).toHaveLength(1);
  });

  it("says what kind of work it is", async () => {
    const port = portOn(fake);
    const voice = await port.showWorking(direct, "voice", ctl);
    await voice.stop();
    const upload = await port.showWorking(direct, "upload", ctl);
    await upload.stop();
    expect(
      fake.callsTo("sendChatAction").map((call) => call.params.action)
    ).toEqual(["record_voice", "upload_document"]);
  });
});

describe("files", () => {
  const megabyte = 1024 * 1024;
  const pdf = {
    name: "report.pdf",
    mediaType: "application/pdf",
    bytes: new Uint8Array([1, 2, 3]),
  };
  const key = { idempotencyKey: "k" };

  it("sends a photo as a photo, with its caption and real bytes", async () => {
    const outcome = await portOn(fake).sendFile(
      direct,
      {
        name: "cat.jpg",
        mediaType: "image/jpeg",
        bytes: new Uint8Array([9, 8, 7]),
      },
      { ...key, caption: "look" },
      ctl
    );
    expect(outcome).toEqual({ mode: "native", id: "101" });
    const [call] = fake.callsTo("sendPhoto");
    expect(call?.params).toMatchObject({ chat_id: "4242", caption: "look" });
    expect(call?.files.photo?.name).toBe("cat.jpg");
    expect(call?.files.photo?.mediaType).toBe("image/jpeg");
    expect([...(call?.files.photo?.bytes ?? [])]).toEqual([9, 8, 7]);
  });

  it("threads a file under the message it answers, as words are (LNM4)", async () => {
    await portOn(fake).sendFile(
      direct,
      pdf,
      {
        ...key,
        caption: "Alpha pays 4.10%",
        replyTo: { conversation: direct, messageId: "55" },
      },
      ctl
    );
    // A file goes as a form, so its fields are written out as text.
    expect(fake.callsTo("sendDocument")[0]?.params.reply_parameters).toBe(
      JSON.stringify({ message_id: 55, allow_sending_without_reply: true })
    );
    // Left out, it goes as before, on no message.
    await portOn(fake).sendFile(
      { ...direct, conversationId: "5" },
      pdf,
      key,
      ctl
    );
    expect(fake.callsTo("sendDocument")[1]?.params.reply_parameters).toBe(
      undefined
    );
  });

  it("sends a document as a document, and an MP4 as a video", async () => {
    const port = portOn(fake);
    await expect(port.sendFile(direct, pdf, key, ctl)).resolves.toMatchObject({
      mode: "native",
    });
    expect(fake.callsTo("sendDocument")).toHaveLength(1);
    await expect(
      port.sendFile(
        { ...direct, conversationId: "5" },
        { name: "a.mp4", mediaType: "video/mp4", bytes: new Uint8Array(4) },
        key,
        ctl
      )
    ).resolves.toMatchObject({ mode: "native" });
    expect(fake.callsTo("sendVideo")).toHaveLength(1);
  });

  it("degrades a photo over 10 MB to a document, and says so", async () => {
    const outcome = await portOn(fake).sendFile(
      direct,
      {
        name: "big.png",
        mediaType: "image/png",
        bytes: new Uint8Array(10 * megabyte + 1),
      },
      key,
      ctl
    );
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "document",
      reason: "over the 10 MB photo limit",
    });
    expect(fake.callsTo("sendPhoto")).toEqual([]);
    expect(fake.callsTo("sendDocument")).toHaveLength(1);
  });

  it("degrades a video Telegram will not play to a document", async () => {
    await expect(
      portOn(fake).sendFile(
        direct,
        {
          name: "a.mov",
          mediaType: "video/quicktime",
          bytes: new Uint8Array(4),
        },
        key,
        ctl
      )
    ).resolves.toMatchObject({ mode: "degraded", as: "document" });
    expect(fake.callsTo("sendVideo")).toEqual([]);
  });

  it("falls back to a document when Telegram refuses the photo's shape", async () => {
    fake.script(
      "sendPhoto",
      refusal(400, "Bad Request: PHOTO_INVALID_DIMENSIONS")
    );
    await expect(
      portOn(fake).sendFile(
        direct,
        { name: "tall.png", mediaType: "image/png", bytes: new Uint8Array(4) },
        key,
        ctl
      )
    ).resolves.toMatchObject({
      mode: "degraded",
      as: "document",
      reason: "Telegram would not take it as a photo",
    });
    expect(fake.callsTo("sendDocument")).toHaveLength(1);
  }, 10_000);

  it("sends a link instead of a file over 50 MB, and says so", async () => {
    const outcome = await portOn(fake).sendFile(
      direct,
      { ...pdf, bytes: new Uint8Array(50 * megabyte + 1) },
      { ...key, fallbackUrl: "https://files.example.com/x", caption: "here" },
      ctl
    );
    expect(outcome).toMatchObject({ mode: "degraded", as: "link" });
    expect(fake.callsTo("sendDocument")).toEqual([]);
    expect(fake.callsTo("sendMessage")[0]?.params.text).toBe(
      "here\nhttps://files.example.com/x"
    );
  });

  it("skips a file over 50 MB when there is no link, and uploads nothing", async () => {
    const outcome = await portOn(fake).sendFile(
      direct,
      { ...pdf, bytes: new Uint8Array(50 * megabyte + 1) },
      key,
      ctl
    );
    expect(outcome).toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });

  it("sends a link when Telegram says the file was too large after all", async () => {
    fake.script("sendDocument", refusal(413, "Request Entity Too Large"));
    await expect(
      portOn(fake).sendFile(
        direct,
        pdf,
        { ...key, fallbackUrl: "https://files.example.com/x" },
        ctl
      )
    ).resolves.toMatchObject({ mode: "degraded", as: "link" });
  }, 10_000);

  it("reports someone who blocked the bot as blocked", async () => {
    fake.script(
      "sendDocument",
      refusal(403, "Forbidden: bot was blocked by the user")
    );
    await expect(portOn(fake).sendFile(direct, pdf, key, ctl)).resolves.toEqual(
      { mode: "blocked", reason: "opt_out" }
    );
  });

  it("does not upload twice for one key", async () => {
    const port = portOn(fake);
    await port.sendFile(direct, pdf, key, ctl);
    await port.sendFile(direct, pdf, key, ctl);
    expect(fake.callsTo("sendDocument")).toHaveLength(1);
  });

  it("sends a voice note as a playable voice note when it is OGG/Opus", async () => {
    await expect(
      portOn(fake).sendVoice(
        direct,
        {
          name: "note.ogg",
          mediaType: "audio/ogg; codecs=opus",
          bytes: new Uint8Array(4),
        },
        key,
        ctl
      )
    ).resolves.toMatchObject({ mode: "native" });
    expect(fake.callsTo("sendVoice")[0]?.files.voice?.name).toBe("note.ogg");
  });

  it("says a voice note's length in whole seconds, and none where it is unknown (CV-8, KB8)", async () => {
    const note = {
      name: "note.ogg",
      mediaType: "audio/ogg; codecs=opus",
      bytes: new Uint8Array(4),
    };
    await portOn(fake).sendVoice(
      direct,
      note,
      { idempotencyKey: "timed", durationSeconds: 6.4 },
      ctl
    );
    await portOn(fake).sendVoice(
      direct,
      note,
      { idempotencyKey: "untimed" },
      ctl
    );
    await portOn(fake).sendVoice(
      direct,
      note,
      { idempotencyKey: "nonsense", durationSeconds: Number.NaN },
      ctl
    );
    const sent = fake.callsTo("sendVoice").map((call) => call.params.duration);
    // A multipart form carries every field as text.
    expect(sent).toEqual(["6", undefined, undefined]);
  });

  it("degrades audio Telegram will not play as a voice note", async () => {
    await expect(
      portOn(fake).sendVoice(
        direct,
        { name: "note.wav", mediaType: "audio/wav", bytes: new Uint8Array(4) },
        key,
        ctl
      )
    ).resolves.toMatchObject({ mode: "degraded", as: "document" });
    expect(fake.callsTo("sendVoice")).toEqual([]);
  });

  it("does not send a voice note over the limit", async () => {
    await expect(
      portOn(fake).sendVoice(
        direct,
        {
          name: "note.ogg",
          mediaType: "audio/ogg",
          bytes: new Uint8Array(50 * megabyte + 1),
        },
        key,
        ctl
      )
    ).resolves.toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });
});

describe("rich media: GIFs, clips, tracks, stickers and round videos (MCH1)", () => {
  const megabyte = 1024 * 1024;
  const key = { idempotencyKey: "rich" };

  it("plays a GIF inline by sendAnimation, with its caption, never as a file", async () => {
    const outcome = await portOn(fake).sendFile(
      direct,
      { name: "made.gif", mediaType: "image/gif", bytes: gifOf(3) },
      { ...key, caption: "Made with AI" },
      ctl
    );
    expect(outcome).toEqual({ mode: "native", id: "101" });
    const [call] = fake.callsTo("sendAnimation");
    expect(call?.params.caption).toBe("Made with AI");
    expect(call?.files.animation?.name).toBe("made.gif");
    expect(fake.callsTo("sendDocument")).toEqual([]);
  });

  it("plays an MP4 with no sound track as an animation, with its size and length", async () => {
    await portOn(fake).sendFile(
      direct,
      {
        name: "loop.mp4",
        mediaType: "video/mp4",
        bytes: mp4Of({ width: 480, height: 270, seconds: 3 }),
      },
      key,
      ctl
    );
    const [call] = fake.callsTo("sendAnimation");
    // A multipart form carries every field as text.
    expect(call?.params).toMatchObject({
      width: "480",
      height: "270",
      duration: "3",
    });
    expect(fake.callsTo("sendVideo")).toEqual([]);
  });

  it("keeps an MP4 with sound a video, even asked for as an animation, and says why", async () => {
    const port = portOn(fake);
    const loud = {
      name: "talk.mp4",
      mediaType: "video/mp4",
      bytes: mp4Of({ audio: true }),
    };
    await expect(port.sendFile(direct, loud, key, ctl)).resolves.toMatchObject({
      mode: "native",
    });
    await expect(
      port.sendFile(
        { ...direct, conversationId: "5" },
        loud,
        { ...key, as: "animation" },
        ctl
      )
    ).resolves.toMatchObject({
      mode: "degraded",
      as: "video",
      reason: "it has sound, so it plays as a video",
    });
    expect(fake.callsTo("sendVideo")).toHaveLength(2);
    expect(fake.callsTo("sendAnimation")).toEqual([]);
  });

  it("sends MP3 and M4A as playable tracks with their title and performer", async () => {
    const port = portOn(fake);
    await port.sendFile(
      direct,
      { name: "brief.mp3", mediaType: "audio/mpeg", bytes: new Uint8Array(8) },
      {
        ...key,
        title: "Morning brief (AI voice)",
        performer: "Your assistant",
        durationSeconds: 61.6,
      },
      ctl
    );
    await port.sendFile(
      { ...direct, conversationId: "6" },
      { name: "song.m4a", mediaType: "audio/mp4", bytes: new Uint8Array(8) },
      { ...key, title: "Hum\u0000 (AI voice)" },
      ctl
    );
    const [mp3, m4a] = fake.callsTo("sendAudio");
    expect(mp3?.params).toMatchObject({
      title: "Morning brief (AI voice)",
      performer: "Your assistant",
      duration: "62",
    });
    expect(mp3?.files.audio?.name).toBe("brief.mp3");
    // A control character never reaches a player's title.
    expect(m4a?.params.title).toBe("Hum (AI voice)");
    expect(fake.callsTo("sendDocument")).toEqual([]);
  });

  it("sends a square clip of a minute or less as a round video only when asked, its words after it", async () => {
    const port = portOn(fake);
    const square = {
      name: "hello.mp4",
      mediaType: "video/mp4",
      bytes: mp4Of({ width: 384, height: 384, seconds: 12, audio: true }),
    };
    await port.sendFile(direct, square, key, ctl);
    expect(fake.callsTo("sendVideoNote")).toEqual([]);
    await expect(
      port.sendFile(
        { ...direct, conversationId: "7" },
        square,
        { ...key, as: "video_note", caption: "Hi there" },
        ctl
      )
    ).resolves.toMatchObject({ mode: "native" });
    const [note] = fake.callsTo("sendVideoNote");
    expect(note?.params).toMatchObject({ length: "384", duration: "12" });
    // A round video takes no caption: the words follow it.
    expect(note?.params.caption).toBeUndefined();
    expect(
      fake
        .callsTo("sendMessage")
        .filter((call) => call.params.chat_id === "7")
        .map((call) => call.params.text)
    ).toEqual(["Hi there"]);
  });

  it("does not make a long or oblong clip a round video, and says why", async () => {
    const port = portOn(fake);
    const long = mp4Of({ width: 384, height: 384, seconds: 61, audio: true });
    const wide = mp4Of({ width: 640, height: 360, seconds: 5, audio: true });
    /* oxlint-disable eslint/no-await-in-loop -- One chat each, in order, so the counts below are exact. */
    for (const [index, bytes] of [long, wide].entries()) {
      await expect(
        port.sendFile(
          { ...direct, conversationId: `8${String(index)}` },
          { name: "clip.mp4", mediaType: "video/mp4", bytes },
          { ...key, as: "video_note" },
          ctl
        )
      ).resolves.toMatchObject({
        mode: "degraded",
        reason: "not a square MP4 of a minute or less, so not a round video",
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(fake.callsTo("sendVideoNote")).toEqual([]);
    expect(fake.callsTo("sendVideo")).toHaveLength(2);
  });

  it("sends a 512 px WebP as a sticker when asked, and any other as a photo, saying why", async () => {
    const port = portOn(fake);
    await expect(
      port.sendFile(
        direct,
        { name: "s.webp", mediaType: "image/webp", bytes: webpOf(512, 400) },
        { ...key, as: "sticker", caption: "Made with AI" },
        ctl
      )
    ).resolves.toMatchObject({ mode: "native" });
    expect(fake.callsTo("sendSticker")[0]?.files.sticker?.name).toBe("s.webp");
    expect(fake.callsTo("sendSticker")[0]?.params.caption).toBeUndefined();
    // The AI label still reaches them, as the words after it (VS3).
    expect(fake.callsTo("sendMessage").map((call) => call.params.text)).toEqual(
      ["Made with AI"]
    );
    await expect(
      port.sendFile(
        { ...direct, conversationId: "9" },
        {
          name: "small.webp",
          mediaType: "image/webp",
          bytes: webpOf(300, 300),
        },
        { ...key, as: "sticker" },
        ctl
      )
    ).resolves.toMatchObject({
      mode: "degraded",
      as: "photo",
      reason: "not a 512 px WebP, so not a sticker",
    });
    expect(fake.callsTo("sendSticker")).toHaveLength(1);
  });

  it("sends a link, not an upload, for an animation over 50 MB", async () => {
    const big = new Uint8Array(50 * megabyte + 1);
    big.set(gifOf(2));
    const outcome = await portOn(fake).sendFile(
      direct,
      { name: "huge.gif", mediaType: "image/gif", bytes: big },
      {
        ...key,
        fallbackUrl: "https://files.example.com/huge",
        caption: "here",
      },
      ctl
    );
    expect(outcome).toMatchObject({ mode: "degraded", as: "link" });
    expect(fake.callsTo("sendAnimation")).toEqual([]);
    expect(fake.callsTo("sendDocument")).toEqual([]);
    expect(fake.callsTo("sendMessage")[0]?.params.text).toBe(
      "here\nhttps://files.example.com/huge"
    );
  });

  it("mixes photos and videos in one album, each under its own kind", async () => {
    const outcome = await portOn(fake).sendAlbum?.(
      direct,
      [
        {
          name: "a.jpg",
          mediaType: "image/jpeg",
          bytes: new Uint8Array([0xff, 0xd8, 1]),
        },
        {
          name: "b.mp4",
          mediaType: "video/mp4",
          bytes: mp4Of({ audio: true }),
        },
        {
          name: "c.png",
          mediaType: "image/png",
          bytes: new Uint8Array([0x89, 0x50, 2]),
        },
      ],
      { ...key, caption: "Our day" },
      ctl
    );
    expect(outcome).toMatchObject({ mode: "native" });
    const [album] = fake.callsTo("sendMediaGroup");
    expect(JSON.parse(z.string().parse(album?.params.media))).toEqual([
      { type: "photo", media: "attach://photo0", caption: "Our day" },
      { type: "video", media: "attach://video1" },
      { type: "photo", media: "attach://photo2" },
    ]);
    expect(album?.files.video1?.name).toBe("b.mp4");
  });

  // Row FGT8: each picture of an album is a message of its own, so a forget of what they show
  // takes each back by its id; the outcome said the first alone.
  it("names every message an album went as, each picture's own, and the words after it", async () => {
    const pictures = Array.from({ length: 12 }, (_, index) => ({
      name: `p${String(index)}.jpg`,
      mediaType: "image/jpeg",
      bytes: new Uint8Array([0xff, 0xd8, index]),
    }));
    // A clock that has always moved on, so the chat's pacing never waits in this test.
    let clock = Date.now();
    const outcome = await portOn(fake, {
      now: () => (clock += 60_000),
    }).sendAlbum?.(
      direct,
      pictures,
      {
        ...key,
        caption: "Our trip",
        links: [{ label: "Open", url: "https://files.example.com/trip" }],
      },
      ctl
    );
    // Ten in the first album, two in the second, and the words with their button after.
    const sent = [
      ...fake.callsTo("sendMediaGroup"),
      ...fake.callsTo("sendMessage"),
    ];
    expect(sent).toHaveLength(3);
    expect(outcome?.ids).toHaveLength(13);
    expect(new Set(outcome?.ids).size).toBe(13);
    expect(outcome?.ids?.[0]).toBe(
      outcome !== undefined && "id" in outcome ? outcome.id : undefined
    );
  });

  it("sends a vendor's GIF by its address, unchanged, and fetches nothing itself (MCH6)", async () => {
    const port = portOn(fake);
    const url =
      "https://media0.giphy.example/media/abc/giphy.gif?cid=x&rid=giphy.gif";
    await expect(
      port.sendAnimationLink?.(
        direct,
        url,
        { ...key, caption: "Powered By GIPHY" },
        ctl
      )
    ).resolves.toMatchObject({ mode: "native" });
    const [call] = fake.callsTo("sendAnimation");
    expect(call?.params).toMatchObject({
      animation: url,
      caption: "Powered By GIPHY",
    });
    expect(call?.files).toEqual({});
    await expect(
      port.sendAnimationLink?.(
        { ...direct, conversationId: "10" },
        "http://media0.giphy.example/x.gif",
        key,
        ctl
      )
    ).resolves.toMatchObject({ mode: "skipped" });
    expect(fake.callsTo("sendAnimation")).toHaveLength(1);
  });

  it("says plainly when Telegram could not fetch a linked animation", async () => {
    fake.script(
      "sendAnimation",
      refusal(400, "Bad Request: wrong file identifier/HTTP URL specified")
    );
    await expect(
      portOn(fake).sendAnimationLink?.(
        direct,
        "https://media0.giphy.example/gone.gif",
        key,
        ctl
      )
    ).resolves.toMatchObject({
      mode: "skipped",
      reason: "Telegram could not fetch that animation",
    });
  });

  it("says it carries animations, stickers and round videos", async () => {
    const { media } = await portOn(fake).capabilities(direct, ctl);
    expect(media.animation).toMatchObject({
      out: "native",
      maxBytes: 50 * megabyte,
    });
    expect(media.sticker?.out).toBe("native");
    expect(media.videoNote?.out).toBe("native");
  });
});

describe("choices and handoffs", () => {
  it("asks with an inline keyboard whose buttons come back as a choice", async () => {
    await expect(
      portOn(fake).askChoice(
        direct,
        "Which one?",
        [
          { id: "red", label: "Red" },
          { id: "blue", label: "Blue" },
        ],
        "k",
        ctl
      )
    ).resolves.toEqual({ mode: "native", id: "101" });
    expect(fake.callsTo("sendMessage")[0]?.params).toEqual({
      link_preview_options: { is_disabled: true },
      chat_id: "4242",
      text: "Which one?",
      reply_markup: {
        inline_keyboard: [
          [{ text: "Red", callback_data: "c:red" }],
          [{ text: "Blue", callback_data: "c:blue" }],
        ],
      },
    });
  });

  it("degrades to numbered text when an option cannot fit on a button", async () => {
    await expect(
      portOn(fake).askChoice(
        direct,
        "Which one?",
        [{ id: "x".repeat(70), label: "Red" }],
        "k",
        ctl
      )
    ).resolves.toMatchObject({ mode: "degraded", as: "numbered text" });
    expect(fake.callsTo("sendMessage")[0]?.params.text).toBe(
      "Which one?\n1. Red"
    );
  });

  it("asks for someone's number on the one keyboard Telegram offers for it", async () => {
    await portOn(fake).askChoice(
      direct,
      "Your number?",
      [{ id: "contact", label: "Share", requests: "contact" }],
      "k",
      ctl
    );
    expect(fake.callsTo("sendMessage")[0]?.params.reply_markup).toEqual({
      keyboard: [[{ text: "Share", request_contact: true }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    });
  });

  it("will not ask for a contact in a group, where Telegram has no such button", async () => {
    await expect(
      portOn(fake).askChoice(
        group,
        "Your number?",
        [{ id: "contact", label: "Share", requests: "contact" }],
        "k",
        ctl
      )
    ).resolves.toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });

  it("hands off with a button that opens the address", async () => {
    await expect(
      portOn(fake).handoff(
        direct,
        "oauth",
        "https://example.com/connect",
        "k",
        ctl
      )
    ).resolves.toEqual({ mode: "native", id: "101" });
    expect(fake.callsTo("sendMessage")[0]?.params).toMatchObject({
      reply_markup: {
        inline_keyboard: [
          [{ text: "Connect", url: "https://example.com/connect" }],
        ],
      },
    });
  });

  it("falls back to a plain link when Telegram refuses the address on a button", async () => {
    fake.script("sendMessage", refusal(400, "Bad Request: BUTTON_URL_INVALID"));
    await expect(
      portOn(fake).handoff(
        direct,
        "payment",
        "https://example.com/pay",
        "k",
        ctl
      )
    ).resolves.toMatchObject({ mode: "degraded", as: "link" });
    expect(textOf(fake.callsTo("sendMessage")[1])).toContain(
      "https://example.com/pay"
    );
  }, 10_000);

  it("refuses to put anything but a web address in front of someone", async () => {
    await expect(
      portOn(fake).handoff(direct, "oauth", "javascript:alert(1)", "k", ctl)
    ).resolves.toEqual({ mode: "blocked", reason: "policy" });
    expect(fake.calls).toEqual([]);
  });
});

describe("edit and unsend", () => {
  const sent = { conversation: direct, messageId: "77" };

  beforeEach(() => {
    // The bot sent this earlier: Telegram edits only a message it holds.
    fake.holdMessage(4242, 77, { text: "old text" });
  });

  it("edits in place", async () => {
    await expect(portOn(fake).edit(sent, "new text", ctl)).resolves.toEqual({
      mode: "native",
      id: "77",
    });
    expect(fake.callsTo("editMessageText")[0]?.params).toEqual({
      chat_id: "4242",
      message_id: 77,
      text: "new text",
      // An edit never draws a preview a send would not have.
      link_preview_options: { is_disabled: true },
      // No buttons, said outright, so none are left behind (wave 6 leftover 7).
      reply_markup: { inline_keyboard: [] },
    });
    expect(fake.messageNow(4242, 77)?.text).toBe("new text");
  });

  it("treats an edit to the same words as done", async () => {
    fake.script(
      "editMessageText",
      refusal(400, "Bad Request: message is not modified")
    );
    await expect(portOn(fake).edit(sent, "same", ctl)).resolves.toMatchObject({
      mode: "native",
    });
    expect(fake.callsTo("sendMessage")).toEqual([]);
  });

  it("sends a new message when the original cannot be edited, and says so", async () => {
    fake.script(
      "editMessageText",
      refusal(400, "Bad Request: message can't be edited")
    );
    await expect(portOn(fake).edit(sent, "fixed", ctl)).resolves.toMatchObject({
      mode: "degraded",
      as: "new message",
    });
    expect(fake.callsTo("sendMessage")[0]?.params.text).toBe("fixed");
  });

  it("deletes a message", async () => {
    await expect(portOn(fake).unsend(sent, ctl)).resolves.toEqual({
      mode: "native",
    });
    expect(fake.callsTo("deleteMessage")[0]?.params).toEqual({
      chat_id: "4242",
      message_id: 77,
    });
  });

  it("says it did not happen when the message is past Telegram's 48 hours", async () => {
    fake.script(
      "deleteMessage",
      refusal(400, "Bad Request: message can't be deleted")
    );
    await expect(portOn(fake).unsend(sent, ctl)).resolves.toMatchObject({
      mode: "skipped",
    });
  });
});

describe("what a conversation can do", () => {
  it("states Telegram's limits", async () => {
    const capabilities = await portOn(fake).capabilities(direct, ctl);
    expect(capabilities).toMatchObject({
      transport: "telegram",
      reaction: { out: "native", arbitraryEmoji: false, maxPerMessage: 1 },
      typing: { ttlMs: 5000, refreshMs: 4000 },
      read: { out: "none" },
      choices: { support: "native" },
      group: { member: false },
    });
    expect(capabilities.media.image.maxBytes).toBe(10 * 1024 * 1024);
    expect(capabilities.media.document.maxBytes).toBe(50 * 1024 * 1024);
  });

  it("differs per conversation, because a group is not a person", async () => {
    const port = portOn(fake);
    await expect(port.policy(direct, ctl)).resolves.toMatchObject({
      canInitiate: "yes",
      budget: { minGapMs: 1000 },
    });
    await expect(port.policy(group, ctl)).resolves.toMatchObject({
      canInitiate: "no",
      budget: { minGapMs: 3000 },
    });
    expect((await port.capabilities(group, ctl)).reaction.in).toBe("none");
  });

  it("names who carries the message", async () => {
    await expect(portOn(fake).dataPath(direct, ctl)).resolves.toMatchObject({
      relay: ["Telegram"],
    });
  });

  it("reaches someone who started the bot, and says so when they blocked it", async () => {
    const port = portOn(fake);
    const target = { channel: "telegram" as const, address: "4242" };
    await expect(
      port.initiate(
        target,
        { purpose: "reminder", idempotencyKey: "k", text: "hi" },
        ctl
      )
    ).resolves.toMatchObject({ mode: "native" });
    fake.script("sendMessage", refusal(403, "Forbidden: user is deactivated"));
    await expect(
      port.initiate(
        { ...target, address: "5" },
        { purpose: "reminder", idempotencyKey: "k2", text: "hi" },
        ctl
      )
    ).resolves.toEqual({ mode: "blocked", reason: "opt_out" });
    await expect(
      port.initiate(target, { purpose: "reminder", idempotencyKey: "k3" }, ctl)
    ).resolves.toMatchObject({ mode: "skipped" });
  });
});

describe("files someone sent", () => {
  const photo = {
    kind: "image" as const,
    mediaType: "image/jpeg",
    reference: "file-abc",
    name: "cat.jpg",
  };

  it("finds the path through getFile, then reads the bytes", async () => {
    fake.storedFiles.set("file-abc", {
      path: "photos/file_9.jpg",
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    const fetched = await portOn(fake).fetchAttachment?.(direct, photo, ctl);
    expect(fetched).toEqual({
      bytes: new Uint8Array([1, 2, 3, 4]),
      mediaType: "image/jpeg",
      name: "cat.jpg",
    });
    expect(fake.callsTo("getFile")[0]?.params).toEqual({ file_id: "file-abc" });
  });

  it("says a file is gone when Telegram has lost it", async () => {
    await expect(
      portOn(fake).fetchAttachment?.(direct, photo, ctl)
    ).resolves.toBeUndefined();
  });

  it("says a file is gone when it is over what a bot may download", async () => {
    fake.script("getFile", refusal(400, "Bad Request: file is too big"));
    await expect(
      portOn(fake).fetchAttachment?.(direct, photo, ctl)
    ).resolves.toBeUndefined();
  });

  it("stops reading a file that turns out bigger than it should be", async () => {
    fake.storedFiles.set("file-abc", {
      path: "photos/huge.jpg",
      bytes: new Uint8Array(20 * 1024 * 1024 + 1),
    });
    await expect(
      portOn(fake).fetchAttachment?.(direct, photo, ctl)
    ).resolves.toBeUndefined();
  });

  it("refuses a path that could walk off the file store", async () => {
    fake.script("getFile", {
      status: 200,
      body: {
        ok: true,
        result: { file_id: "x", file_path: "../../bot/getMe" },
      },
    });
    await expect(
      portOn(fake).fetchAttachment?.(direct, photo, ctl)
    ).rejects.toMatchObject({ code: "telegram.malformed" });
  });

  it("fails for the caller on an outage, rather than saying the file is gone", async () => {
    fake.script("getFile", refusal(500, "Internal Server Error"));
    await expect(
      portOn(fake).fetchAttachment?.(direct, photo, ctl)
    ).rejects.toMatchObject({ code: "telegram.server" });
  });
});
