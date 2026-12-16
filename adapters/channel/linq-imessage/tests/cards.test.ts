/**
 * Cards on iMessage, the real adapter and SDK against a fake Linq over real HTTP (the cards
 * round): our card goes as a picture with the bare link after it, so Apple draws its own preview
 * too (CD5), and a job's proof goes as one message holding every picture, which iMessage shows as
 * one stack (CD3).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ConversationActivity,
  ConversationRef,
} from "@core/ports/channel";
import { startFakeLinq } from "@tests/helpers/fake-linq";
import type { FakeLinq } from "@tests/helpers/fake-linq";
import { createLinqPort } from "../port";

let fake: FakeLinq;
const ctl = () => ({ market: "us", signal: new AbortController().signal });

const conversation: ConversationRef = {
  channel: "imessage",
  conversationId: "chat-1",
  deliveryHint: "imessage|dm|+12025551234",
};
const onSms: ConversationRef = {
  ...conversation,
  deliveryHint: "sms|dm|+12025551234",
};

const warm: ConversationActivity = {
  lastOutboundAt: Date.now() - 1000,
  turnOpen: true,
  inboundLastDay: 10,
  outboundLastDay: 3,
};

function port(activity: ConversationActivity | null = warm) {
  return createLinqPort({
    env: {
      LINQ_API_KEY: "test-linq-key",
      LINQ_WEBHOOK_SECRET: "whsec_c2VjcmV0",
    },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: () => {
      throw new Error("unused");
    },
    conversationActivity: () => Promise.resolve(activity ?? undefined),
  });
}

const card = {
  name: "card.png",
  mediaType: "image/png",
  bytes: new TextEncoder().encode("png bytes"),
};
const carts = ["vijaysales", "tatacliq", "singh"].map((store) => ({
  name: "proof-cart.jpg",
  mediaType: "image/jpeg",
  bytes: new TextEncoder().encode(`${store} cart`),
}));

beforeEach(async () => {
  fake = await startFakeLinq();
});
afterEach(async () => {
  await fake.close();
});

describe("our card on iMessage", () => {
  it("goes as the picture alone, then the page's link as words of its own, with no card Apple fetches (finding 1)", async () => {
    const outcome = await port().sendFile(
      conversation,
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
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "native" });
    const [id] = [...fake.uploads.keys()];
    expect(fake.delivered.map(({ parts }) => parts)).toEqual([
      [{ type: "media", attachment_id: id }],
      [
        {
          type: "text",
          value: "https://www.decathlon.in/p/8574209/training-station-900",
        },
      ],
    ]);
  });

  it("sends a link the caption already holds once, and never one that is not http", async () => {
    await port().sendFile(
      conversation,
      card,
      {
        idempotencyKey: "options",
        caption: "1. Station · ₹19,999 https://calineo.in/products/2",
        links: [
          {
            label: "2 · Open on calineo.in",
            url: "https://calineo.in/products/2",
          },
          { label: "nope", url: "javascript:alert(1)" },
        ],
      },
      ctl()
    );
    const sent = fake.delivered.flatMap(({ parts }) => parts);
    // The caption's words hold it, so it goes once, there, and never as a card (finding 1).
    expect(sent.filter((part) => part.type === "link")).toEqual([]);
    expect(
      sent.filter(
        (part) =>
          part.type === "text" &&
          (part.value ?? "").includes("https://calineo.in/products/2")
      )
    ).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("javascript:");
  });
});

describe("proof as one message", () => {
  it("uploads each picture, then sends the words and every picture in one message", async () => {
    const outcome = await port().sendAlbum?.(
      conversation,
      carts,
      {
        idempotencyKey: "proof",
        caption: "Nothing was bought; here are the carts.",
      },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "native" });
    const ids = [...fake.uploads.keys()];
    expect(ids).toHaveLength(3);
    expect(
      [...fake.uploads.values()].map((upload) => upload.bytes?.toString())
    ).toEqual(["vijaysales cart", "tatacliq cart", "singh cart"]);
    expect(fake.delivered).toHaveLength(1);
    expect(fake.delivered[0]?.parts).toEqual([
      { type: "text", value: "Nothing was bought; here are the carts." },
      ...ids.map((id) => ({ type: "media", attachment_id: id })),
    ]);
    expect(fake.delivered[0]?.idempotencyKey).toBeTruthy();
  });

  it("sends the album's links after it, each its own message, a page's as words (finding 1)", async () => {
    await port().sendAlbum?.(
      conversation,
      carts.slice(0, 2),
      {
        idempotencyKey: "proof-links",
        caption: "The product pages, as my browser saw them.",
        links: [
          {
            label: "Open on decathlon.in",
            url: "https://www.decathlon.in/p/1",
          },
        ],
      },
      ctl()
    );
    expect(
      fake.delivered.map(({ parts }) => parts.map(({ type }) => type))
    ).toEqual([["text", "media", "media"], ["text"]]);
  });

  it("is not the first thing anyone hears from us", async () => {
    expect(
      await port(null).sendAlbum?.(
        conversation,
        carts,
        { idempotencyKey: "first", caption: "Proof" },
        ctl()
      )
    ).toEqual({ mode: "blocked", reason: "policy" });
    expect(fake.requests).toEqual([]);
  });

  it("goes one picture a message by SMS, the words with the first", async () => {
    const outcome = await port().sendAlbum?.(
      onSms,
      carts.slice(0, 2),
      { idempotencyKey: "sms", caption: "Proof" },
      ctl()
    );
    expect(["native", "degraded"]).toContain(outcome?.mode);
    expect(
      fake.delivered.map(({ parts }) => parts.map(({ type }) => type))
    ).toEqual([["text", "media"], ["media"]]);
  });
});

describe("buttons and a living card on iMessage (LM1, LM7)", () => {
  it("sends each address and each value to copy as its own message, and leaves a callback to the words", async () => {
    const outcomes = await port().say(
      conversation,
      [{ text: "Your page is ready." }],
      {
        idempotencyKey: "page-buttons",
        buttons: [
          [
            {
              kind: "app",
              label: "Open",
              value: "https://pages.example/p/1",
              ownLink: true,
            },
            { kind: "copy", label: "Copy code", value: "AGENT-42" },
          ],
          [{ kind: "callback", label: "Stop", value: "t:abcd1234:stop" }],
        ],
      },
      ctl()
    );
    expect(outcomes).toEqual([
      expect.objectContaining({
        mode: "degraded",
        as: "buttons as messages",
      }),
    ]);
    expect(fake.delivered.map(({ parts }) => parts)).toEqual([
      [{ type: "text", value: "Your page is ready." }],
      [{ type: "link", value: "https://pages.example/p/1" }],
      [{ type: "text", value: "AGENT-42" }],
    ]);
  });

  it("states five edits in fifteen minutes, past which an edit goes as a new message", async () => {
    const capabilities = await port().capabilities(conversation, ctl());
    expect(capabilities).toMatchObject({
      edit: { support: "native", maxEdits: 5, windowMs: 15 * 60 * 1000 },
      editMedia: "none",
      pin: "none",
      buttons: { callback: "none" },
    });
    const [sent] = await port().say(
      conversation,
      [{ text: "Bags · 0:15" }],
      { idempotencyKey: "card" },
      ctl()
    );
    const id = sent?.mode === "native" ? sent.id : "";
    const living = { conversation, messageId: id ?? "" };
    /* oxlint-disable eslint/no-await-in-loop -- Edits in order, as a card changes. */
    for (let edit = 1; edit <= 5; edit += 1) {
      await expect(
        port().edit(living, `Bags · 0:${String(15 + edit * 10)}`, ctl())
      ).resolves.toMatchObject({ mode: "native" });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await expect(
      port().edit(living, "Bags · 1:30", ctl())
    ).resolves.toMatchObject({ mode: "degraded", as: "correction bubble" });
  });
});

describe("wave 7's touches on iMessage (BD7 to BD9)", () => {
  it("puts confetti on the last words of good news, on iMessage and never over SMS", async () => {
    await port().say(
      conversation,
      [{ text: "Booked." }, { text: "Table for 2 at 8 pm." }],
      { idempotencyKey: "yay", effect: "celebrate" },
      ctl()
    );
    const bodies = fake
      .requestsTo("POST", /\/messages$/u)
      .map(({ body }) => JSON.stringify(body));
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toContain("confetti");
    expect(bodies[1]).toContain('"effect":{"type":"screen","name":"confetti"}');
    await port().say(
      onSms,
      [{ text: "Booked." }],
      { idempotencyKey: "yay-sms", effect: "celebrate" },
      ctl()
    );
    expect(
      JSON.stringify(fake.requestsTo("POST", /\/messages$/u)[2]?.body)
    ).not.toContain("confetti");
    expect((await port().capabilities(onSms, ctl())).effect).toBe("none");
    expect((await port().capabilities(conversation, ctl())).effect).toBe(
      "native"
    );
  });

  it("asks for a location in words, since Linq has no button for it", async () => {
    const outcome = await port().askChoice(
      conversation,
      "Send me your location, or tell me the area you're in.",
      [{ id: "where", label: "Share location", requests: "location" }],
      "loc",
      ctl()
    );
    expect(outcome.mode).toBe("degraded");
    expect(fake.delivered.at(-1)?.parts).toEqual([
      {
        type: "text",
        value: "Send me your location, or tell me the area you're in.",
      },
    ]);
  });

  it("makes WhatsApp's click-to-chat with the words filled in", async () => {
    await expect(
      port().draftLink?.(
        conversation,
        { app: "whatsapp", to: "+61 400 000 000", text: "On my way" },
        ctl()
      )
    ).resolves.toBe("https://wa.me/61400000000?text=On%20my%20way");
    await expect(
      port().draftLink?.(
        conversation,
        { app: "whatsapp", text: "On my way" },
        ctl()
      )
    ).resolves.toBe("https://wa.me/?text=On%20my%20way");
    await expect(
      port().draftLink?.(conversation, { app: "whatsapp", text: " " }, ctl())
    ).resolves.toBeUndefined();
  });
});
