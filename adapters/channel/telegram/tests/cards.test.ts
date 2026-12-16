/**
 * Cards on Telegram, against the fake Bot API over real HTTP (the cards round): a picture's links
 * go as URL buttons under it, never as addresses in its words (CD5), and a job's proof goes as one
 * album under one caption (CD3).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import { refusal } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { ctl, direct, fakeBotApi, portOn } from "./harness";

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

const card = {
  name: "card.png",
  mediaType: "image/png",
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
};

const keyboardSchema = z.object({
  inline_keyboard: z.array(
    z.array(z.object({ text: z.string(), url: z.string() }))
  ),
});

/** A multipart field's words, with the CRLF a form body writes read as plain newlines. */
function wordsOf(field: string) {
  return field.replaceAll("\r\n", "\n");
}

/** What a multipart call's JSON field said, held to the shape it should have. */
function jsonField<T>(schema: z.ZodType<T>, field: string): T {
  return schema.parse(JSON.parse(field));
}

const fieldOf = (value: JsonValue | undefined) => z.string().parse(value);
const mediaSchema = z.array(
  z.object({
    type: z.literal("photo"),
    media: z.string(),
    caption: z.string().optional(),
  })
);

const saidSchema = z.string().optional();

/** What the calls Telegram took ask it to show: never two addresses together, or one by itself. */
function expectNoBlockOfAddresses() {
  const shown = fake.calls
    .filter((call) => call.refused !== true)
    .flatMap((call) => {
      const media = saidSchema.parse(call.params.media);
      const album =
        media === undefined
          ? []
          : jsonField(mediaSchema, media).map((item) => item.caption);
      return [
        saidSchema.parse(call.params.text),
        saidSchema.parse(call.params.caption),
        ...album,
      ].flatMap((words) => (words === undefined ? [] : [words]));
    });
  const blocks = shown.filter((words) => {
    const addresses = words.match(/https?:\/\/\S+/giu) ?? [];
    return (
      addresses.length > 1 ||
      (addresses.length === 1 && words.trim() === addresses[0])
    );
  });
  expect(blocks).toEqual([]);
}

/** The buttons a sent message ended with: the last of its edits Telegram took. */
function buttonsAfterEdits(messageId: number) {
  const edits = fake
    .callsTo("editMessageReplyMarkup")
    .filter((call) => call.refused !== true)
    .filter((call) => call.params.message_id === messageId);
  return keyboardSchema
    .parse(edits.at(-1)?.params.reply_markup)
    .inline_keyboard.flat();
}

describe("a picture's links", () => {
  it("go as one URL button each under it, and nowhere in its words", async () => {
    const outcome = await portOn(fake).sendFile(
      direct,
      card,
      {
        idempotencyKey: "link-card",
        links: [
          {
            label: "Open on decathlon.in",
            url: "https://www.decathlon.in/p/8574209/training-station-900",
          },
        ],
      },
      ctl
    );
    expect(outcome).toEqual({ mode: "native", id: "101" });
    const [call] = fake.callsTo("sendPhoto");
    expect(call?.params.caption).toBeUndefined();
    expect(
      jsonField(keyboardSchema, fieldOf(call?.params.reply_markup))
    ).toEqual({
      inline_keyboard: [
        [
          {
            text: "Open on decathlon.in",
            url: "https://www.decathlon.in/p/8574209/training-station-900",
          },
        ],
      ],
    });
    expect([...(call?.files.photo?.bytes ?? [])]).toEqual([...card.bytes]);
    // Nothing else went: no message of addresses after it.
    expect(fake.callsTo("sendMessage")).toEqual([]);
  });

  it("put each option's button under a card of options, with its list as the caption", async () => {
    await portOn(fake).sendFile(
      direct,
      { ...card, name: "options.png" },
      {
        idempotencyKey: "options",
        caption:
          "1. Training Station 900 · ₹19,999\n2. Squat Station · ₹12,499",
        links: [
          {
            label: "1 · Open on decathlon.in",
            url: "https://www.decathlon.in/p/1",
          },
          {
            label: "2 · Open on calineo.in",
            url: "https://calineo.in/products/2",
          },
          { label: "not a link", url: "javascript:alert(1)" },
        ],
      },
      ctl
    );
    const [call] = fake.callsTo("sendPhoto");
    expect(wordsOf(fieldOf(call?.params.caption))).toBe(
      "1. Training Station 900 · ₹19,999\n2. Squat Station · ₹12,499"
    );
    const keyboard = jsonField(
      keyboardSchema,
      fieldOf(call?.params.reply_markup)
    );
    expect(keyboard.inline_keyboard.map(([button]) => button?.text)).toEqual([
      "1 · Open on decathlon.in",
      "2 · Open on calineo.in",
    ]);
  });

  it("keep each button Telegram takes, and send the one address it refuses alone, after the picture", async () => {
    fake.refuseButtonUrl("https://calineo.in/products/2");
    const list =
      "1. Training Station 900 · ₹19,999\n2. Squat Station · ₹12,499\n3. Power Tower · ₹9,999";
    const outcome = await portOn(fake).sendFile(
      direct,
      { ...card, name: "options.png" },
      {
        idempotencyKey: "one-refused",
        caption: list,
        links: [
          {
            label: "1 · Open on decathlon.in",
            url: "https://www.decathlon.in/p/1",
          },
          {
            label: "2 · Open on calineo.in",
            url: "https://calineo.in/products/2",
          },
          {
            label: "3 · Open on amazon.in",
            url: "https://www.amazon.in/dp/B0C1",
          },
        ],
      },
      ctl
    );
    expect(outcome).toEqual({
      mode: "degraded",
      as: "links as messages",
      id: "101",
      reason: "Telegram refused these addresses on buttons",
    });
    // The picture went once, with its own words and no address added to them.
    const photos = fake
      .callsTo("sendPhoto")
      .filter((call) => call.refused !== true);
    expect(photos).toHaveLength(1);
    const [photo] = photos;
    expect(wordsOf(fieldOf(photo?.params.caption))).toBe(list);
    // One address Telegram will not take costs no other link its button, and the order holds.
    expect(buttonsAfterEdits(101)).toEqual([
      { text: "1 · Open on decathlon.in", url: "https://www.decathlon.in/p/1" },
      { text: "3 · Open on amazon.in", url: "https://www.amazon.in/dp/B0C1" },
    ]);
    // The one refused follows the picture alone: its words and its one address. A store's page
    // gets no preview, which Telegram's servers would fetch with nobody clicking (finding 1).
    const messages = fake.callsTo("sendMessage");
    expect(messages.map((call) => call.params.text)).toEqual([
      "2 · Open on calineo.in\nhttps://calineo.in/products/2",
    ]);
    expect(
      messages[0]?.params.link_preview_options,
      "a store page's preview was turned on"
    ).toEqual({ is_disabled: true });
    expect(
      fake.calls.findIndex((call) => call.method === "sendMessage")
    ).toBeGreaterThan(
      fake.calls.findIndex(
        (call) => call.method === "sendPhoto" && call.refused !== true
      )
    );
    expectNoBlockOfAddresses();
  }, 20_000);

  it("send a lone link Telegram refuses after the picture as its words and its one address", async () => {
    fake.refuseButtonUrl("https://www.decathlon.in/p/1");
    const outcome = await portOn(fake).sendFile(
      direct,
      card,
      {
        idempotencyKey: "refused-buttons",
        caption: "Training Station 900",
        links: [
          {
            label: "Open on decathlon.in",
            url: "https://www.decathlon.in/p/1",
          },
        ],
      },
      ctl
    );
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "links as messages",
      id: "101",
    });
    const [refused, sent] = fake.callsTo("sendPhoto");
    expect(refused?.refused).toBe(true);
    expect(sent?.params.reply_markup).toBeUndefined();
    expect(wordsOf(fieldOf(sent?.params.caption))).toBe("Training Station 900");
    // A lone link was itself the one refused, so Telegram is not asked again.
    expect(fake.callsTo("editMessageReplyMarkup")).toEqual([]);
    expect(fake.callsTo("sendMessage").map((call) => call.params.text)).toEqual(
      ["Open on decathlon.in\nhttps://www.decathlon.in/p/1"]
    );
    expectNoBlockOfAddresses();
  }, 10_000);
});

describe("proof as one album", () => {
  const carts = ["vijaysales", "tatacliq", "singh"].map((store, index) => ({
    name: `proof-cart.jpg`,
    mediaType: "image/jpeg",
    bytes: new Uint8Array([0xff, 0xd8, 0xff, index]),
    store,
  }));

  it("sends several pictures as one media group, the caption once on the first", async () => {
    const outcome = await portOn(fake).sendAlbum?.(
      direct,
      carts,
      {
        idempotencyKey: "proof",
        caption: "Nothing was bought; here are the carts.",
      },
      ctl
    );
    expect(outcome).toMatchObject({ mode: "native" });
    expect(fake.callsTo("sendPhoto")).toEqual([]);
    const [call] = fake.callsTo("sendMediaGroup");
    expect(call?.params.chat_id).toBe("4242");
    const media = jsonField(mediaSchema, fieldOf(call?.params.media));
    expect(media).toEqual([
      {
        type: "photo",
        media: "attach://photo0",
        caption: "Nothing was bought; here are the carts.",
      },
      { type: "photo", media: "attach://photo1" },
      { type: "photo", media: "attach://photo2" },
    ]);
    // Each picture's own bytes under the field its entry names, in order.
    expect(
      [0, 1, 2].map((index) =>
        Array.from(call?.files[`photo${String(index)}`]?.bytes ?? [])
      )
    ).toEqual(carts.map(({ bytes }) => Array.from(bytes)));
  });

  it("splits more than ten into albums of ten, with the caption once", async () => {
    const twelve = Array.from({ length: 12 }, (_, index) => ({
      name: "proof-cart.jpg",
      mediaType: "image/jpeg",
      bytes: new Uint8Array([0xff, 0xd8, 0xff, index]),
    }));
    await portOn(fake).sendAlbum?.(
      direct,
      twelve,
      {
        idempotencyKey: "twelve",
        caption: "Nothing was bought; here are the carts.",
      },
      ctl
    );
    const albums = fake
      .callsTo("sendMediaGroup")
      .map((call) => jsonField(mediaSchema, fieldOf(call.params.media)));
    expect(albums.map((album) => album.length)).toEqual([10, 2]);
    expect(
      albums.flat().filter((item) => item.caption !== undefined)
    ).toHaveLength(1);
  }, 20_000);

  it("sends the album once for one key, however often it is asked", async () => {
    const port = portOn(fake);
    const options = { idempotencyKey: "once", caption: "Proof" };
    await port.sendAlbum?.(direct, carts, options, ctl);
    await port.sendAlbum?.(direct, carts, options, ctl);
    expect(fake.callsTo("sendMediaGroup")).toHaveLength(1);
  });

  it("sends one picture as a photo, and a file Telegram will not put in an album on its own", async () => {
    const port = portOn(fake);
    await port.sendAlbum?.(
      direct,
      [carts[0] ?? card],
      { idempotencyKey: "one", caption: "Proof" },
      ctl
    );
    expect(fake.callsTo("sendMediaGroup")).toEqual([]);
    expect(fake.callsTo("sendPhoto")[0]?.params.caption).toBe("Proof");
    const mixed = await port.sendAlbum?.(
      { ...direct, conversationId: "77" },
      [
        carts[0] ?? card,
        {
          name: "a.pdf",
          mediaType: "application/pdf",
          bytes: new Uint8Array(3),
        },
      ],
      { idempotencyKey: "mixed", caption: "Proof" },
      ctl
    );
    expect(mixed).toMatchObject({
      mode: "degraded",
      as: "pictures one by one",
    });
    expect(fake.callsTo("sendDocument")).toHaveLength(1);
  });

  it("goes one by one when Telegram refuses the album's pictures", async () => {
    fake.script(
      "sendMediaGroup",
      refusal(400, "Bad Request: PHOTO_INVALID_DIMENSIONS")
    );
    const outcome = await portOn(fake).sendAlbum?.(
      direct,
      carts,
      {
        idempotencyKey: "refused",
        caption: "Nothing was bought; here are the carts.",
      },
      ctl
    );
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "pictures one by one",
    });
    expect(
      fake.callsTo("sendPhoto").map((call) => call.params.caption)
    ).toEqual([
      "Nothing was bought; here are the carts.",
      undefined,
      undefined,
    ]);
  }, 20_000);

  it("puts its links' buttons on the words right after it, since an album carries none", async () => {
    await portOn(fake).sendAlbum?.(
      direct,
      carts,
      {
        idempotencyKey: "with-links",
        caption: "The product pages, as my browser saw them.",
        links: [
          {
            label: "Open on decathlon.in",
            url: "https://www.decathlon.in/p/1",
          },
        ],
      },
      ctl
    );
    const [album] = fake.callsTo("sendMediaGroup");
    expect(
      jsonField(mediaSchema, fieldOf(album?.params.media))[0]?.caption
    ).toBeUndefined();
    const [words] = fake.callsTo("sendMessage");
    expect(words?.params.text).toBe(
      "The product pages, as my browser saw them."
    );
    expect(
      keyboardSchema.parse(words?.params.reply_markup).inline_keyboard
    ).toHaveLength(1);
  }, 20_000);

  it("keeps the buttons Telegram takes on the words after it, and sends the address it refuses alone", async () => {
    fake.refuseButtonUrl("https://b.example/p/2");
    const outcome = await portOn(fake).sendAlbum?.(
      direct,
      carts,
      {
        idempotencyKey: "album-refused",
        caption: "The product pages, as my browser saw them.",
        links: [
          { label: "Open on a.example", url: "https://a.example/p/1" },
          { label: "Open on b.example", url: "https://b.example/p/2" },
        ],
      },
      ctl
    );
    // The album went, and a button refused after it does not undo that. Every message it went as
    // is named, its three pictures and its words, so a forget can take each back (FGT8).
    expect(outcome).toEqual({
      mode: "native",
      id: "101",
      ids: ["101", "102", "103", "104"],
    });
    expect(fake.callsTo("sendMediaGroup")).toHaveLength(1);
    const messages = fake
      .callsTo("sendMessage")
      .filter((call) => call.refused !== true);
    expect(messages.map((call) => call.params.text)).toEqual([
      "The product pages, as my browser saw them.",
      "Open on b.example\nhttps://b.example/p/2",
    ]);
    // The album's three pictures are 101 to 103, so its words are 104.
    expect(buttonsAfterEdits(104)).toEqual([
      { text: "Open on a.example", url: "https://a.example/p/1" },
    ]);
    expectNoBlockOfAddresses();
  }, 20_000);
});
