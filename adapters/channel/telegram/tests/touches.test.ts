/**
 * The chat's native touches wave 7 builds on Telegram (decisions BD5 to BD10), against the fake Bot
 * API: a topic per errand and its id on every send and every message read, "Thinking…" with a stop
 * and the stop read back, Telegram's own [Share location], a celebration on good news, a quiet send,
 * taking back many of our messages at once, a WhatsApp draft link, and a settled picture's buttons
 * taken off outright.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import {
  freshUpdateId,
  refusal,
  telegramMessage,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { ChannelSendError } from "@core/ports/channel";
import { parseUpdate, telegramAllowedUpdates } from "../inbound";
import { ctl, direct, fakeBotApi, group, portOn } from "./harness";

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

function markupOf(markup: JsonValue | undefined) {
  const written = z.string().safeParse(markup);
  return written.success
    ? jsonValueSchema.parse(JSON.parse(written.data))
    : markup;
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("a topic per errand (BD5)", () => {
  it("says it has none until BotFather has topics on, and opens none", async () => {
    const port = portOn(fake);
    expect((await port.capabilities(direct, ctl)).threads).toBe("none");
    const opened = await port.openThread?.(direct, "Goa trip, December", ctl);
    expect(opened?.outcome.mode).toBe("skipped");
    expect(fake.callsTo("createForumTopic")).toHaveLength(0);
  });

  it("opens one named for the errand, with a link to it, and only in a private chat", async () => {
    fake.topicsEnabled = true;
    const port = portOn(fake);
    expect((await port.capabilities(direct, ctl)).threads).toBe("native");
    expect((await port.capabilities(group, ctl)).threads).toBe("none");
    const opened = await port.openThread?.(direct, "Goa trip,  December", ctl);
    expect(opened).toMatchObject({
      outcome: { mode: "native" },
      threadId: "5001",
      link: "https://t.me/fake_agent_bot/5001",
    });
    expect(fake.topics).toEqual([
      { chatId: "4242", threadId: 5001, name: "Goa trip, December" },
    ]);
    expect((await port.openThread?.(group, "x", ctl))?.outcome.mode).toBe(
      "skipped"
    );
  });

  // 4,012 ms at the gate's own load, on the 5 s default (B2T3, measured 2026-11-19).
  it(
    "sends into the topic its conversation names: words, files and questions",
    { timeout: 15_000 },
    async () => {
      fake.topicsEnabled = true;
      const port = portOn(fake);
      const opened = await port.openThread?.(direct, "Goa trip", ctl);
      const inTopic = { ...direct, threadId: opened?.threadId };
      await port.say(
        inTopic,
        [{ text: "3 fares found" }],
        { idempotencyKey: "t1" },
        ctl
      );
      await port.sendFile(
        inTopic,
        { name: "card.png", mediaType: "image/png", bytes: png },
        { idempotencyKey: "t2", caption: "The fares" },
        ctl
      );
      await port.askChoice(
        inTopic,
        "Which one?",
        [
          { id: "a", label: "First" },
          { id: "b", label: "Second" },
        ],
        "t3",
        ctl
      );
      await port.say(
        direct,
        [{ text: "main chat" }],
        { idempotencyKey: "t4" },
        ctl
      );
      expect(
        fake.messagesInThread(4242, 5001).map(({ method }) => method)
      ).toEqual(["sendMessage", "sendPhoto", "sendMessage"]);
      expect(
        fake.messagesIn(4242).find(({ text }) => text === "main chat")?.threadId
      ).toBeUndefined();
    }
  );

  it("goes to the main thread, said so, when its topic has gone", async () => {
    fake.scriptWhen(
      "sendMessage",
      (params) => params.message_thread_id !== undefined,
      refusal(400, "Bad Request: message thread not found")
    );
    const [outcome] = await portOn(fake).say(
      { ...direct, threadId: "9999" },
      [{ text: "still here" }],
      { idempotencyKey: "gone" },
      ctl
    );
    expect(outcome).toMatchObject({ mode: "degraded", as: "the main thread" });
    const [refused, landed] = fake.callsTo("sendMessage");
    expect(refused?.params.message_thread_id).toBe(9999);
    expect(landed?.params.message_thread_id).toBeUndefined();
  });

  it("renames a topic to mark it done", async () => {
    fake.topicsEnabled = true;
    const port = portOn(fake);
    const opened = await port.openThread?.(direct, "Goa trip", ctl);
    await expect(
      port.renameThread?.(direct, opened?.threadId ?? "", "Done: Goa trip", ctl)
    ).resolves.toMatchObject({ mode: "native" });
    expect(fake.topics[0]?.name).toBe("Done: Goa trip");
  });

  it("reads which topic a message, and a tap, came from", () => {
    const update = parseUpdate({
      update_id: freshUpdateId(),
      message: telegramMessage({
        fields: {
          text: "make it 3 days",
          message_thread_id: 5001,
          is_topic_message: true,
        },
      }),
    });
    expect(update.events[0]).toMatchObject({
      type: "message.in",
      conversation: { conversationId: "4242", threadId: "5001" },
    });
    const main = parseUpdate({
      update_id: freshUpdateId(),
      message: telegramMessage({ fields: { text: "hello" } }),
    });
    expect(main.events[0]?.conversation.threadId).toBeUndefined();
    const tap = parseUpdate({
      update_id: freshUpdateId(),
      callback_query: {
        id: "tap-1",
        from: { id: 4242, is_bot: false, first_name: "Test" },
        data: "c:e:2:c",
        message: telegramMessage({
          messageId: 90,
          fields: {
            text: "Goa fares",
            message_thread_id: 5001,
            is_topic_message: true,
          },
        }),
      },
    });
    expect(tap.events[0]).toMatchObject({
      type: "choice.in",
      conversation: { threadId: "5001" },
      optionId: "e:2:c",
    });
  });
});

describe("Thinking… with a stop (BD6)", () => {
  it("shows Telegram's own Thinking… with a stop in a private chat, and typing beside it", async () => {
    const port = portOn(fake);
    expect((await port.capabilities(direct, ctl)).draftStream).toBe("native");
    const handle = await port.showWorking(direct, "thinking", ctl);
    await expect.poll(() => fake.callsTo("sendMessageDraft").length).toBe(1);
    const [draft] = fake.callsTo("sendMessageDraft");
    expect(draft?.params).toMatchObject({
      chat_id: 4242,
      text: "",
      can_stop: true,
    });
    expect(Number(draft?.params.draft_id)).toBeGreaterThan(0);
    expect(fake.callsTo("sendChatAction")[0]?.params.action).toBe("typing");
    await handle.stop();
  });

  it("in a group is typing alone, since drafts are for private chats", async () => {
    const port = portOn(fake);
    expect((await port.capabilities(group, ctl)).draftStream).toBe("none");
    const handle = await port.showWorking(group, "thinking", ctl);
    await handle.stop();
    expect(fake.callsTo("sendMessageDraft")).toHaveLength(0);
  });

  it("leaves typing alone to say it once the server refuses drafts", async () => {
    fake.script(
      "sendMessageDraft",
      refusal(404, "Not Found: method not found")
    );
    const port = portOn(fake);
    const first = await port.showWorking(direct, "thinking", ctl);
    await expect.poll(() => fake.callsTo("sendMessageDraft").length).toBe(1);
    await first.stop();
    const second = await port.showWorking(direct, "thinking", ctl);
    await second.stop();
    expect(fake.callsTo("sendMessageDraft")).toHaveLength(1);
  });

  it("reads the stop as the generation stopped, for the chat and the draft it was on", () => {
    expect(telegramAllowedUpdates).toContain("stopped_message_generation");
    const update = parseUpdate({
      update_id: 900_001,
      stopped_message_generation: {
        chat: { id: 4242, type: "private", first_name: "Test" },
        draft_id: 77,
      },
    });
    expect(update.events).toEqual([
      {
        type: "generation.stopped",
        conversation: { channel: "telegram", conversationId: "4242" },
        eventId: "900001",
        occurredAt: new Date(0).toISOString(),
        senderId: "4242",
        draftId: "77",
        transport: "telegram",
      },
    ]);
    expect(
      parseUpdate({
        update_id: 900_002,
        stopped_message_generation: {
          chat: { id: -100_123, type: "supergroup" },
          draft_id: 77,
        },
      }).events
    ).toEqual([]);
  });
});

describe("Telegram's own [Share location] (BD7)", () => {
  it("asks for a location with a button in a private chat, and nowhere else", async () => {
    const port = portOn(fake);
    expect((await port.capabilities(direct, ctl)).location.request).toBe(
      "native"
    );
    await port.askChoice(
      direct,
      "Tap below to share where you are.",
      [{ id: "where", label: "Share location", requests: "location" }],
      "loc",
      ctl
    );
    expect(
      markupOf(fake.callsTo("sendMessage")[0]?.params.reply_markup)
    ).toEqual({
      keyboard: [[{ text: "Share location", request_location: true }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    });
    await expect(
      port.askChoice(
        group,
        "Where?",
        [{ id: "where", label: "Share location", requests: "location" }],
        "loc-group",
        ctl
      )
    ).resolves.toMatchObject({ mode: "skipped" });
  });
});

describe("a celebration, and a quiet send (BD8, BD2)", () => {
  it("puts one effect on the last bubble in a private chat, never in a group", async () => {
    const port = portOn(fake);
    await port.say(
      direct,
      [{ text: "Booked." }, { text: "Table for 2 at 8 pm." }],
      { idempotencyKey: "yay", effect: "celebrate" },
      ctl
    );
    const [first, last] = fake.callsTo("sendMessage");
    expect(first?.params.message_effect_id).toBeUndefined();
    expect(last?.params.message_effect_id).toBe("5046509860389126442");
    await port.say(
      group,
      [{ text: "Booked." }],
      { idempotencyKey: "yay-group", effect: "celebrate" },
      ctl
    );
    expect(
      fake.callsTo("sendMessage")[2]?.params.message_effect_id
    ).toBeUndefined();
  });

  it("still sends the words when Telegram refuses the effect", async () => {
    fake.script("sendMessage", refusal(400, "Bad Request: EFFECT_ID_INVALID"));
    const [outcome] = await portOn(fake).say(
      direct,
      [{ text: "Booked." }],
      { idempotencyKey: "yay-refused", effect: "celebrate" },
      ctl
    );
    expect(outcome?.mode).toBe("native");
    const [refused, landed] = fake.callsTo("sendMessage");
    expect(refused?.params.message_effect_id).toBe("5046509860389126442");
    expect(landed?.params.message_effect_id).toBeUndefined();
  });

  it("sends quietly when asked, and the phone makes no sound", async () => {
    await portOn(fake).say(
      direct,
      [{ text: "Now: 2 running" }],
      { idempotencyKey: "quiet", quiet: true },
      ctl
    );
    expect(fake.callsTo("sendMessage")[0]?.params.disable_notification).toBe(
      true
    );
    expect(fake.notificationsIn(4242)).toHaveLength(0);
  });
});

describe("taking back many of ours at once (BD10)", () => {
  // Row FGT10: Telegram's bulk call answers true even where it skipped an id it could not delete,
  // so every one is taken back by itself and only those it said it deleted are counted.
  it("takes each back by itself, and counts only those Telegram deleted", async () => {
    fake.holdMessage(4242, 301, { text: "Goa page" });
    fake.holdMessage(4242, 302, { caption: "Goa picture" });
    const port = portOn(fake);
    // 303 is gone already: the bulk call would have answered true and counted it.
    await expect(
      port.unsendMany?.(direct, ["301", "302", "303", "not-an-id", "301"], ctl)
    ).resolves.toEqual({ unsent: 2, kept: 2, taken: ["301", "302"] });
    expect(fake.callsTo("deleteMessages")).toHaveLength(0);
    expect(
      fake.callsTo("deleteMessage").map(({ params }) => params.message_id)
    ).toEqual([301, 302, 303]);
    expect(fake.messageNow(4242, 301)?.deleted).toBe(true);
    expect(fake.messageNow(4242, 302)?.deleted).toBe(true);
  });

  it("one too old costs the others nothing", async () => {
    fake.holdMessage(4242, 401, { text: "new" });
    fake.scriptWhen(
      "deleteMessage",
      (params) => Number(params.message_id) === 400,
      refusal(400, "Bad Request: message can't be deleted")
    );
    await expect(
      portOn(fake).unsendMany?.(direct, ["400", "401"], ctl)
    ).resolves.toEqual({ unsent: 1, kept: 1, taken: ["401"] });
  });

  it("stops at a call that cannot be made, counting it and the rest as kept and the taken as taken", async () => {
    fake.holdMessage(4242, 501, { text: "first" });
    fake.holdMessage(4242, 502, { text: "second" });
    fake.holdMessage(4242, 503, { text: "third" });
    fake.scriptWhen(
      "deleteMessage",
      (params) => Number(params.message_id) === 502,
      refusal(500, "Internal Server Error")
    );
    await expect(
      portOn(fake).unsendMany?.(direct, ["501", "502", "503"], ctl)
    ).resolves.toEqual({ unsent: 1, kept: 2, taken: ["501"] });
    expect(fake.messageNow(4242, 503)?.deleted).toBeUndefined();
  });
});

describe("a draft link (BD9)", () => {
  it("makes WhatsApp's click-to-chat with the words filled in, and nothing for a number that is not one", async () => {
    const port = portOn(fake);
    await expect(
      port.draftLink?.(
        direct,
        { app: "whatsapp", to: "+91 98765 43210", text: "Running 10 min late" },
        ctl
      )
    ).resolves.toBe(
      "https://wa.me/919876543210?text=Running%2010%20min%20late"
    );
    await expect(
      port.draftLink?.(direct, { app: "whatsapp", text: "Hi all" }, ctl)
    ).resolves.toBe("https://wa.me/?text=Hi%20all");
    await expect(
      port.draftLink?.(direct, { app: "whatsapp", text: " " }, ctl)
    ).resolves.toBeUndefined();
    await expect(
      port.draftLink?.(direct, { app: "whatsapp", to: "12", text: "Hi" }, ctl)
    ).resolves.toBeUndefined();
  });
});

describe("a settled picture's buttons (wave 6 leftover 7)", () => {
  it("are taken off outright, with an empty keyboard, when an edit carries none", async () => {
    fake.holdMessage(4242, 88, { caption: "screen" });
    await portOn(fake).editMedia?.(
      { conversation: direct, messageId: "88" },
      { name: "screen.png", mediaType: "image/png", bytes: png },
      { caption: "done" },
      ctl
    );
    expect(
      markupOf(fake.callsTo("editMessageMedia")[0]?.params.reply_markup)
    ).toEqual({ inline_keyboard: [] });
    expect(fake.messageNow(4242, 88)?.replyMarkup).toBeUndefined();
  });
});

describe("one key, one send (acceptance run 2026-11-26)", () => {
  // A send outside a chat's lane, such as one made as them, was remembered only once it returned,
  // so two sends of one key at once both went.
  it("sends a key once when a second send of it comes while the first is on its way", async () => {
    const port = portOn(fake);
    fake.script("sendMessage", {
      status: 200,
      body: {
        ok: true,
        result: telegramMessage({ messageId: 801, fields: { text: "Done." } }),
      },
      delayMs: 50,
    });
    const on = {
      channel: "telegram" as const,
      connectionId: "biz-1",
      chatId: "4242",
      text: "Done.",
      idempotencyKey: "as-them-once",
    };
    const [first, second] = await Promise.all([
      port.sayOnBehalf?.(on, ctl),
      port.sayOnBehalf?.(on, ctl),
    ]);
    expect(fake.callsTo("sendMessage")).toHaveLength(1);
    expect(second).toEqual(first);
  });
});

describe("a reply sent as them whose answer was lost (LAH1)", () => {
  const on = {
    channel: "telegram" as const,
    connectionId: "biz-1",
    chatId: "4242",
    text: "Your table is held for 8.",
    idempotencyKey: "as-them-lost",
  };

  it.each([
    ["a 502", refusal(502, "Bad Gateway")],
    [
      "a 200 cut off mid-body",
      { status: 200, body: new TextEncoder().encode('{"ok":true,"resu') },
    ],
  ] as const)(
    "%s may have reached their customer: it says so, and the same key sends nothing again",
    async (_how, reply) => {
      const port = portOn(fake);
      fake.script("sendMessage", reply);
      const first = await port
        .sayOnBehalf?.(on, ctl)
        .catch((cause: unknown) => cause);
      // A send that may have landed, as `failureKindOf` reads it: never offered again as unsent.
      expect(first).toBeInstanceOf(ChannelSendError);
      expect(first).toMatchObject({ landing: "unknown", resendable: false });
      const second = await port
        .sayOnBehalf?.(on, ctl)
        .catch((cause: unknown) => cause);
      expect(second).toBe(first);
      expect(fake.callsTo("sendMessage")).toHaveLength(1);
    }
  );

  it("a refusal before it went keeps its own reading, and the key is free again", async () => {
    const port = portOn(fake);
    fake.script("sendMessage", refusal(401, "Unauthorized"));
    const first = await port
      .sayOnBehalf?.(on, ctl)
      .catch((cause: unknown) => cause);
    expect(first).toBeInstanceOf(ChannelSendError);
    expect(first).toMatchObject({ landing: "not_sent" });
    await port.sayOnBehalf?.(on, ctl).catch(() => undefined);
    expect(fake.callsTo("sendMessage")).toHaveLength(2);
  });
});
