/**
 * The channel surface wave 6 builds on Telegram (decisions LM1 to LM4, LM8), against the fake Bot
 * API: one general button of four kinds, words and pictures changed in place with their buttons,
 * pins, a document's own thumbnail, honest flags, and a live location read as one share.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import type { ButtonRows } from "@core/ports/channel";
import {
  freshUpdateId,
  refusal,
  telegramMessage,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { parseUpdate } from "../inbound";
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

const keyboardSchema = z.looseObject({
  inline_keyboard: z.array(z.array(z.looseObject({ text: z.string() }))),
});
/** A form writes its markup as JSON words, and a JSON call as itself. */
function keyboardOf(markup: JsonValue | undefined) {
  const written = z.string().safeParse(markup);
  const value = written.success
    ? jsonValueSchema.parse(JSON.parse(written.data))
    : markup;
  return keyboardSchema.parse(value).inline_keyboard;
}

const everyKind: ButtonRows = [
  [
    { kind: "url", label: "Open", value: "https://pages.example/p/1" },
    { kind: "app", label: "Open here", value: "https://pages.example/app" },
  ],
  [
    { kind: "copy", label: "Copy link", value: "https://pages.example/p/1" },
    { kind: "callback", label: "Stop", value: "t:abcd1234:stop" },
  ],
];

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("buttons (LM1)", () => {
  it("draws all four kinds under the last bubble, in their rows", async () => {
    const outcomes = await portOn(fake).say(
      direct,
      [{ text: "first" }, { text: "second" }],
      { idempotencyKey: "buttons", buttons: everyKind },
      ctl
    );
    expect(outcomes.map(({ mode }) => mode)).toEqual(["native", "native"]);
    const [first, last] = fake.callsTo("sendMessage");
    expect(first?.params.reply_markup).toBeUndefined();
    expect(keyboardOf(last?.params.reply_markup)).toEqual([
      [
        { text: "Open", url: "https://pages.example/p/1" },
        { text: "Open here", web_app: { url: "https://pages.example/app" } },
      ],
      [
        { text: "Copy link", copy_text: { text: "https://pages.example/p/1" } },
        { text: "Stop", callback_data: "c:t:abcd1234:stop" },
      ],
    ]);
  });

  it("turns an in-app button into a link in a group, where Telegram takes none", async () => {
    await portOn(fake).say(
      group,
      [{ text: "page" }],
      {
        idempotencyKey: "group",
        buttons: [
          [
            {
              kind: "app",
              label: "Open here",
              value: "https://pages.example/app",
            },
          ],
        ],
      },
      ctl
    );
    expect(
      keyboardOf(fake.callsTo("sendMessage")[0]?.params.reply_markup)
    ).toEqual([[{ text: "Open here", url: "https://pages.example/app" }]]);
  });

  it("leaves off a button no channel could carry: plain http, a long copy, an oversized callback", async () => {
    await portOn(fake).say(
      direct,
      [{ text: "only the good ones" }],
      {
        idempotencyKey: "bad",
        buttons: [
          [
            { kind: "url", label: "Plain", value: "http://pages.example/p" },
            { kind: "copy", label: "Long", value: "x".repeat(257) },
            { kind: "callback", label: "Big", value: `t:${"a".repeat(70)}` },
            { kind: "callback", label: "Fine", value: "t:abcd1234:left" },
          ],
        ],
      },
      ctl
    );
    expect(
      keyboardOf(fake.callsTo("sendMessage")[0]?.params.reply_markup)
    ).toEqual([[{ text: "Fine", callback_data: "c:t:abcd1234:left" }]]);
  });

  it("keeps the words and the buttons with no address when Telegram refuses an address", async () => {
    fake.refuseButtonUrl("https://pages.example/p/1");
    const [outcome] = await portOn(fake).say(
      direct,
      [{ text: "your page" }],
      {
        idempotencyKey: "refused",
        buttons: [
          [
            { kind: "url", label: "Open", value: "https://pages.example/p/1" },
            { kind: "callback", label: "Stop", value: "t:abcd1234:stop" },
          ],
        ],
      },
      ctl
    );
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "links as messages",
    });
    const sends = fake.callsTo("sendMessage").filter((call) => !call.refused);
    expect(keyboardOf(sends[0]?.params.reply_markup)).toEqual([
      [{ text: "Stop", callback_data: "c:t:abcd1234:stop" }],
    ]);
    // The address follows as a message of its own, never inside the words (CD8).
    expect(sends[1]?.params.text).toBe("Open\nhttps://pages.example/p/1");
  });

  it("puts buttons under a file, after its links", async () => {
    await portOn(fake).sendFile(
      direct,
      { name: "card.png", mediaType: "image/png", bytes: png },
      {
        idempotencyKey: "file",
        caption: "the card",
        links: [{ label: "Open on example.com", url: "https://example.com/p" }],
        buttons: [[{ kind: "copy", label: "Copy", value: "CODE-123" }]],
      },
      ctl
    );
    expect(
      keyboardOf(fake.callsTo("sendPhoto")[0]?.params.reply_markup)
    ).toEqual([
      [{ text: "Open on example.com", url: "https://example.com/p" }],
      [{ text: "Copy", copy_text: { text: "CODE-123" } }],
    ]);
  });
});

describe("living messages on Telegram (LM2, LM6)", () => {
  it("changes words in place with new buttons, and an edit makes no sound", async () => {
    const port = portOn(fake);
    const [sent] = await port.say(
      direct,
      [{ text: "Delhi to Sydney · 0:15" }],
      {
        idempotencyKey: "card",
        buttons: [
          [{ kind: "callback", label: "Stop", value: "t:abcd1234:stop" }],
        ],
      },
      ctl
    );
    const id = sent?.mode === "native" ? sent.id : undefined;
    expect(id).toBeDefined();
    const card = { conversation: direct, messageId: id ?? "" };
    await expect(
      port.edit(card, "Delhi to Sydney · 0:40\nLooking on google.com.", ctl, {
        buttons: [
          [
            { kind: "callback", label: "Stop", value: "t:abcd1234:stop" },
            {
              kind: "callback",
              label: "What's left?",
              value: "t:abcd1234:left",
            },
          ],
        ],
      })
    ).resolves.toEqual({ mode: "native", id });
    const now = fake.messageNow(4242, id ?? "");
    expect(now?.text).toBe("Delhi to Sydney · 0:40\nLooking on google.com.");
    expect(now?.edits).toBe(1);
    // Settled: the buttons go with an edit that names none.
    await port.edit(card, "Delhi to Sydney · done in 2:10.", ctl);
    expect(fake.messageNow(4242, id ?? "")?.replyMarkup).toBeUndefined();
    expect(fake.notificationsIn(4242)).toHaveLength(1);
  });

  it("swaps a picture in place, caption and buttons with it", async () => {
    const port = portOn(fake);
    const sent = await port.sendFile(
      direct,
      { name: "frame.png", mediaType: "image/png", bytes: png },
      { idempotencyKey: "screen", caption: "On example.com" },
      ctl
    );
    const id = sent.mode === "native" ? sent.id : "";
    const swapped = await port.editMedia?.(
      { conversation: direct, messageId: id ?? "" },
      { name: "frame2.png", mediaType: "image/png", bytes: png },
      {
        caption: "On example.com, the cart",
        buttons: [
          [{ kind: "callback", label: "Stop", value: "t:abcd1234:stop" }],
        ],
      },
      ctl
    );
    expect(swapped).toEqual({ mode: "native", id });
    const call = fake.callsTo("editMessageMedia")[0];
    expect(call?.files.photo?.name).toBe("frame2.png");
    expect(JSON.parse(z.string().parse(call?.params.media))).toEqual({
      type: "photo",
      media: "attach://photo",
      caption: "On example.com, the cart",
    });
    expect(fake.messageNow(4242, id ?? "")?.caption).toBe(
      "On example.com, the cart"
    );
    expect(call?.notified).toBe(false);
  });

  it("sends the picture anew, and says so, when the old one cannot change", async () => {
    const swapped = await portOn(fake).editMedia?.(
      { conversation: direct, messageId: "999" },
      { name: "frame.png", mediaType: "image/png", bytes: png },
      { caption: "On example.com" },
      ctl
    );
    expect(swapped).toMatchObject({ mode: "degraded", as: "new message" });
    expect(fake.callsTo("sendPhoto")).toHaveLength(1);
  });

  it("pins quietly and unpins (LM3)", async () => {
    const port = portOn(fake);
    const [sent] = await port.say(
      direct,
      [{ text: "Now: 2 jobs" }],
      { idempotencyKey: "board" },
      ctl
    );
    const id = sent?.mode === "native" ? sent.id : "";
    const message = { conversation: direct, messageId: id ?? "" };
    await expect(port.pin?.(message, ctl)).resolves.toEqual({
      mode: "native",
      id,
    });
    expect(fake.callsTo("pinChatMessage")[0]?.params).toEqual({
      chat_id: "4242",
      message_id: Number(id),
      disable_notification: true,
    });
    expect(fake.messageNow(4242, id ?? "")?.pinned).toBe(true);
    expect(fake.notificationsIn(4242)).toHaveLength(1);
    await port.unpin?.(message, ctl);
    expect(fake.messageNow(4242, id ?? "")?.pinned).toBe(false);
    await expect(
      port.pin?.({ conversation: group, messageId: "5" }, ctl)
    ).resolves.toMatchObject({ mode: "skipped" });
  });

  it("waits out a flood limit on an edit rather than lose it", async () => {
    fake.holdMessage(4242, 50, { text: "old" });
    fake.script("editMessageText", {
      status: 429,
      body: {
        ok: false,
        error_code: 429,
        description: "Too Many Requests: retry after 1",
        parameters: { retry_after: 1 },
      },
    });
    const outcome = await portOn(fake).edit(
      { conversation: direct, messageId: "50" },
      "new",
      ctl
    );
    expect(outcome).toEqual({ mode: "native", id: "50" });
    expect(fake.callsTo("editMessageText")).toHaveLength(2);
  }, 10_000);
});

describe("document thumbnails (LM4)", () => {
  const thumb = {
    name: "page-one.jpg",
    mediaType: "image/jpeg",
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
  };

  it("uploads page one beside the document, as Telegram takes a thumbnail", async () => {
    await portOn(fake).sendFile(
      direct,
      {
        name: "report.pdf",
        mediaType: "application/pdf",
        bytes: new Uint8Array([37, 80, 68, 70]),
      },
      { idempotencyKey: "pdf", caption: "The report", thumbnail: thumb },
      ctl
    );
    const call = fake.callsTo("sendDocument")[0];
    expect(call?.params.thumbnail).toBe("attach://thumbnail");
    expect(call?.files.thumbnail?.name).toBe("thumbnail.jpg");
    expect(call?.files.document?.name).toBe("report.pdf");
  });

  it("still sends the file when Telegram will not take the thumbnail", async () => {
    fake.script("sendDocument", refusal(400, "Bad Request: wrong thumbnail"));
    const outcome = await portOn(fake).sendFile(
      direct,
      {
        name: "sheet.xlsx",
        mediaType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        bytes: new Uint8Array([80, 75]),
      },
      { idempotencyKey: "xlsx", thumbnail: thumb },
      ctl
    );
    expect(outcome.mode).toBe("native");
    const calls = fake.callsTo("sendDocument");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.params.thumbnail).toBeUndefined();
  });

  it("leaves off a thumbnail that is not a small JPEG", async () => {
    await portOn(fake).sendFile(
      direct,
      {
        name: "notes.txt",
        mediaType: "text/plain",
        bytes: new Uint8Array([104, 105]),
      },
      {
        idempotencyKey: "txt",
        thumbnail: { ...thumb, bytes: new Uint8Array(201 * 1024) },
      },
      ctl
    );
    expect(fake.callsTo("sendDocument")[0]?.params.thumbnail).toBeUndefined();
  });
});

describe("what Telegram can do, said as built (F-3)", () => {
  it("states pins, picture edits, buttons, thumbnails and live locations", async () => {
    const capabilities = await portOn(fake).capabilities(direct, ctl);
    expect(capabilities).toMatchObject({
      edit: { support: "native", minGapMs: 3000 },
      editMedia: "native",
      pin: "native",
      buttons: {
        url: "native",
        app: "native",
        copy: "native",
        callback: "native",
      },
      thumbnail: "native",
      // Wave 7 (BD6 to BD8): a button asks for a location, drafts say "Thinking…" with a stop,
      // and a message carries an effect, each in a private chat only.
      location: { share: "native", request: "native", live: "native" },
      draftStream: "native",
      effect: "native",
      secureHandoff: "miniapp",
    });
    const inGroup = await portOn(fake).capabilities(group, ctl);
    expect(inGroup.pin).toBe("none");
    expect(inGroup.buttons.app).toBe("emulated");
    expect(inGroup).toMatchObject({
      location: { request: "none" },
      draftStream: "none",
      effect: "none",
    });
  });
});

describe("a live location (F-1, LM8)", () => {
  it("reads the share's period, and each move as an edit carrying only the location", () => {
    const share = parseUpdate({
      update_id: freshUpdateId(),
      message: telegramMessage({
        messageId: 300,
        fields: {
          location: { latitude: 12.97, longitude: 77.59, live_period: 1200 },
        },
      }),
    });
    expect(share.events[0]).toMatchObject({
      type: "message.in",
      text: "",
      shared: { kind: "location", livePeriodSeconds: 1200 },
    });
    const move = parseUpdate({
      update_id: freshUpdateId(),
      edited_message: telegramMessage({
        messageId: 300,
        fields: {
          edit_date: 1_793_800_060,
          location: { latitude: 12.98, longitude: 77.6, live_period: 1200 },
        },
      }),
    });
    expect(move.events[0]).toMatchObject({
      type: "message.edited",
      text: "",
      message: { messageId: "300" },
      shared: { kind: "location", latitude: 12.98, livePeriodSeconds: 1200 },
    });
  });

  it("names the message a swipe-reply answers", () => {
    const parsed = parseUpdate({
      update_id: freshUpdateId(),
      message: telegramMessage({
        fields: {
          text: "no",
          reply_to_message: {
            message_id: 812,
            text: "Okay to press Add to cart?",
            from: { id: 1, is_bot: true, first_name: "Agent" },
          },
        },
      }),
    });
    expect(parsed.events[0]).toMatchObject({ repliesToMessageId: "812" });
  });
});
