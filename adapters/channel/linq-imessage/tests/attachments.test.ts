import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { fitForChannel } from "@core/media/channel-form";
import type { MediaPort } from "@core/ports/media";
import { gifOf, webpOf } from "@tests/helpers/out-media-fixtures";
import type { ChannelEvent, ConversationRef } from "@core/ports/channel";
import {
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
} from "@tests/helpers/fake-linq";
import type { FakeLinq } from "@tests/helpers/fake-linq";
import { capabilitiesFor, hintOf } from "../capabilities";
import { createLinqPort } from "../port";

let fake: FakeLinq;
const ctl = () => ({ market: "us", signal: new AbortController().signal });
const conversation: ConversationRef = {
  channel: "imessage",
  conversationId: "chat-1",
  deliveryHint: "imessage|dm|+12025551234",
};

function port() {
  return createLinqPort({
    env: {
      LINQ_API_KEY: "test-linq-key",
      LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
    },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: () => {
      throw new Error("unused");
    },
  });
}

async function attachmentFrom(input: {
  readonly url: string;
  readonly zeroRetention?: boolean;
  readonly size?: number;
}) {
  const channel = port();
  const at = Date.now();
  const receipt = await channel.receiveWebhook(
    signedWebhook(
      messageReceived({
        media: [
          {
            id: "a1",
            url: input.url,
            filename: "photo.jpg",
            mimeType: "image/jpeg",
            size: input.size ?? 11,
          },
        ],
        zeroRetention: input.zeroRetention,
        at,
      }),
      { at }
    ),
    ctl()
  );
  if (receipt.outcome !== "accepted") throw new Error("Rejected.");
  const event: ChannelEvent | undefined = receipt.events[0];
  if (event?.type !== "message.in") throw new Error("Not a message.");
  const [attachment] = event.attachments;
  if (!attachment) throw new Error("No attachment.");
  return { channel, attachment };
}

beforeEach(async () => {
  fake = await startFakeLinq();
});
afterEach(async () => {
  await fake.close();
});

describe("reading what someone sent", () => {
  const bytes = Buffer.from("image bytes");

  it("gets the bytes, and reading the webhook alone fetched nothing", async () => {
    const url = fake.hostFile("/attachments/a1", bytes, { readOnce: false });
    const { channel, attachment } = await attachmentFrom({ url });
    expect(fake.reads("/attachments/a1")).toBe(0);
    const fetched = await channel.fetchAttachment?.(
      conversation,
      attachment,
      ctl()
    );
    expect(Buffer.from(fetched?.bytes ?? [])).toEqual(bytes);
    expect(fetched).toMatchObject({
      mediaType: "image/jpeg",
      name: "photo.jpg",
    });
  });

  it("does not keep a live link in anything but the opaque reference", async () => {
    const url = fake.hostFile("/attachments/a1", bytes, { readOnce: false });
    const { attachment } = await attachmentFrom({ url });
    expect(JSON.stringify({ ...attachment, reference: "" })).not.toContain(
      "linqapp"
    );
  });

  it("does not send our key to the attachment host", async () => {
    const url = fake.hostFile("/attachments/a1", bytes, { readOnce: false });
    const { channel, attachment } = await attachmentFrom({ url });
    await channel.fetchAttachment?.(conversation, attachment, ctl());
    const [read] = fake.requestsTo("GET", /\/attachments\/a1$/u);
    expect(read?.headers.authorization).toBeUndefined();
  });

  it("reads a zero-retention file once, and says it is gone after", async () => {
    const url = fake.hostFile("/attachments/a1", bytes, { readOnce: true });
    const { channel, attachment } = await attachmentFrom({
      url,
      zeroRetention: true,
    });
    expect(attachment.readOnce).toBe(true);
    const first = await channel.fetchAttachment?.(
      conversation,
      attachment,
      ctl()
    );
    expect(Buffer.from(first?.bytes ?? [])).toEqual(bytes);
    // A retried webhook carries the same link. Linq answers 404 with code 2003.
    expect(
      await channel.fetchAttachment?.(conversation, attachment, ctl())
    ).toBeUndefined();
    expect(fake.reads("/attachments/a1")).toBe(1);
  });

  it("does not ask for a new link to a zero-retention file, which cannot exist", async () => {
    const url = fake.hostFile("/attachments/a1", bytes, { readOnce: true });
    const { channel, attachment } = await attachmentFrom({
      url,
      zeroRetention: true,
    });
    await channel.fetchAttachment?.(conversation, attachment, ctl());
    await channel.fetchAttachment?.(conversation, attachment, ctl());
    expect(fake.requestsTo("GET", /\/v3\/attachments\//u)).toEqual([]);
  });

  it("asks for a fresh link when an ordinary one has expired", async () => {
    // The webhook's link is dead. The API still knows the file by its id.
    fake.hostFile("/attachments/a1", bytes, { readOnce: false });
    const { channel, attachment } = await attachmentFrom({
      url: "https://cdn.linqapp.com/attachments/expired-link",
    });
    const fetched = await channel.fetchAttachment?.(
      conversation,
      attachment,
      ctl()
    );
    expect(Buffer.from(fetched?.bytes ?? [])).toEqual(bytes);
    expect(fake.requestsTo("GET", /\/v3\/attachments\/a1$/u)).toHaveLength(1);
  });

  it("says a file is gone when Linq no longer has it at all", async () => {
    const { channel, attachment } = await attachmentFrom({
      url: "https://cdn.linqapp.com/attachments/expired-link",
    });
    expect(
      await channel.fetchAttachment?.(conversation, attachment, ctl())
    ).toBeUndefined();
  });

  it.each([
    "http://cdn.linqapp.com/attachments/a1",
    "https://169.254.169.254/latest/meta-data/",
    "https://cdn.linqapp.com.attacker.example/a1",
    "https://attacker.example/cdn.linqapp.com/a1",
    "file:///etc/passwd",
  ])("will not fetch %s, even from a signed webhook", async (url) => {
    const { channel, attachment } = await attachmentFrom({ url });
    expect(
      await channel.fetchAttachment?.(conversation, attachment, ctl())
    ).toBeUndefined();
    expect(fake.requestsTo("GET", /\/attachments\//u)).toEqual(
      fake.requestsTo("GET", /\/v3\/attachments\/a1$/u)
    );
  });

  it("will not read a file bigger than anything can use", async () => {
    const url = fake.hostFile("/attachments/a1", bytes, { readOnce: false });
    const { channel, attachment } = await attachmentFrom({
      url,
      size: 26 * 1024 * 1024,
    });
    expect(
      await channel.fetchAttachment?.(conversation, attachment, ctl())
    ).toBeUndefined();
    expect(fake.reads("/attachments/a1")).toBe(0);
  });

  it("stops reading one that turns out bigger than it said", async () => {
    const url = fake.hostFile(
      "/attachments/a1",
      Buffer.alloc(26 * 1024 * 1024, 1),
      { readOnce: false }
    );
    const { channel, attachment } = await attachmentFrom({ url });
    await expect(
      channel.fetchAttachment?.(conversation, attachment, ctl())
    ).resolves.toBeUndefined();
  });

  it("does not follow a redirect from the attachment host", async () => {
    const seen: RequestInit[] = [];
    const { attachment } = await attachmentFrom({
      url: "https://cdn.linqapp.com/attachments/a1",
    });
    const reader = createLinqPort({
      env: {
        LINQ_API_KEY: "test-linq-key",
        LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      },
      fetch: (input, init) => {
        const { hostname } = new URL(
          input instanceof Request ? input.url : input
        );
        if (hostname === "cdn.linqapp.com") seen.push(init ?? {});
        return fake.fetch(input, init);
      },
      now: Date.now,
      routeFor: () => {
        throw new Error("unused");
      },
    });
    await reader
      .fetchAttachment?.(conversation, attachment, ctl())
      .catch(() => undefined);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((init) => init.redirect === "error")).toBe(true);
  });

  it("does not trust a reference it did not write", async () => {
    const channel = port();
    expect(
      await channel.fetchAttachment?.(
        conversation,
        { kind: "image", mediaType: "image/jpeg", reference: "garbage" },
        ctl()
      )
    ).toBeUndefined();
    expect(fake.requests).toEqual([]);
  });

  it("throws on an outage, which is not the file being gone", async () => {
    const { attachment } = await attachmentFrom({
      url: "https://cdn.linqapp.com/attachments/a1",
    });
    const broken = createLinqPort({
      env: {
        LINQ_API_KEY: "test-linq-key",
        LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      },
      fetch: () => Promise.reject(new TypeError("fetch failed")),
      now: Date.now,
      routeFor: () => {
        throw new Error("unused");
      },
    });
    await expect(
      broken.fetchAttachment?.(conversation, attachment, ctl())
    ).rejects.toMatchObject({
      code: "linq.attachment_unreachable",
      retryable: true,
    });
  });
});

describe("what goes out, in a form iMessage takes (MCH3, MCH4)", () => {
  const warm = {
    lastOutboundAt: Date.now() - 1000,
    turnOpen: true,
    inboundLastDay: 10,
    outboundLastDay: 3,
  };
  const sender = () =>
    createLinqPort({
      env: {
        LINQ_API_KEY: "test-linq-key",
        LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      },
      fetch: fake.fetch,
      now: Date.now,
      routeFor: () => {
        throw new Error("unused");
      },
      conversationActivity: () => Promise.resolve(warm),
    });
  const uploadedTypes = () =>
    fake
      .requestsTo("POST", /\/v3\/attachments$/u)
      .map(
        (request) =>
          z.object({ content_type: z.string() }).parse(request.body)
            .content_type
      );
  /** A media port that turns WebP into PNG and OGG into M4A, as the local one does, by marker bytes. */
  const media = {
    normalizeImage: vi.fn<MediaPort["normalizeImage"]>(() =>
      Promise.resolve({
        bytes: new Uint8Array([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
        ]),
        mediaType: "image/png" as const,
        width: 512,
        height: 512,
        droppedFrames: 0,
      })
    ),
    transcodeAudio: vi.fn<MediaPort["transcodeAudio"]>(() =>
      Promise.resolve({
        bytes: new Uint8Array([
          0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20,
        ]),
        mediaType: "audio/mp4",
        truncated: false,
      })
    ),
  };
  const limits = {
    imageMaxSidePx: 4096,
    imageMaxPixels: 40_000_000,
    imageMaxBytes: 10 * 1024 * 1024,
    audioMaxSeconds: 1800,
    animationMaxSeconds: 30,
    animationMaxWidth: 720,
    animationMaxPixels: 4_000_000,
    animationMaxBytes: 16 * 1024 * 1024,
    maxMs: 30_000,
  };
  const ctlNow = ctl();

  it("says it refuses WebP and OGG, and takes PNG and M4A in their place", () => {
    const capabilities = capabilitiesFor(hintOf(conversation));
    expect(capabilities.convertBefore).toEqual({
      "image/webp": "image/png",
      "audio/ogg": "audio/mp4",
    });
    // A GIF goes, and whether a phone plays it is not yet shown, so no more than emulated.
    expect(capabilities.media.animation?.out).toBe("emulated");
    expect(capabilities.media.sticker).toBeUndefined();
  });

  it("turns a WebP sticker into a PNG before it goes, and uploads only the PNG", async () => {
    const form = await fitForChannel({
      file: {
        name: "sticker.webp",
        mediaType: "image/webp",
        bytes: webpOf(512, 512),
      },
      capabilities: capabilitiesFor(hintOf(conversation)),
      media,
      limits,
      ctl: ctlNow,
    });
    if (!form.ok) throw new Error("Not converted.");
    expect(form.converted).toBe("image/png");
    expect(form.file).toMatchObject({
      name: "sticker.png",
      mediaType: "image/png",
    });
    const outcome = await sender().sendFile(
      conversation,
      form.file,
      { idempotencyKey: "png", as: "sticker" },
      ctlNow
    );
    expect(uploadedTypes()).toEqual(["image/png"]);
    // iMessage has no sticker, so it went as a picture, and says so.
    expect(outcome).toMatchObject({ mode: "degraded", as: "picture" });
  });

  it("turns an OGG narration into an M4A before it goes", async () => {
    const ogg = new Uint8Array([
      ...new TextEncoder().encode("OggS"),
      ...new Uint8Array(40),
    ]);
    const form = await fitForChannel({
      file: {
        name: "narration.ogg",
        mediaType: "audio/ogg; codecs=opus",
        bytes: ogg,
      },
      capabilities: capabilitiesFor(hintOf(conversation)),
      media,
      limits,
      ctl: ctlNow,
    });
    if (!form.ok) throw new Error("Not converted.");
    expect(media.transcodeAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        container: "ogg",
        to: "m4a",
        profile: "listening",
      }),
      ctlNow
    );
    expect(form.file).toMatchObject({
      name: "narration.m4a",
      mediaType: "audio/mp4",
    });
    await sender().sendFile(
      conversation,
      form.file,
      { idempotencyKey: "m4a" },
      ctlNow
    );
    expect(uploadedTypes()).toEqual(["audio/mp4"]);
  });

  it("never uploads a WebP or OGG that was not converted: it goes as its link, or not at all", async () => {
    const channel = sender();
    await channel.sendFile(
      conversation,
      { name: "s.webp", mediaType: "image/webp", bytes: webpOf(512, 512) },
      { idempotencyKey: "raw-webp", fallbackUrl: "https://agent.example/f/1" },
      ctlNow
    );
    await expect(
      channel.sendFile(
        conversation,
        { name: "n.ogg", mediaType: "audio/ogg", bytes: new Uint8Array(8) },
        { idempotencyKey: "raw-ogg" },
        ctlNow
      )
    ).resolves.toMatchObject({ mode: "skipped" });
    expect(uploadedTypes()).toEqual([]);
  });

  it("keeps a GIF as image/gif, unconverted, and sends a contact card as a document", async () => {
    const gif = { name: "made.gif", mediaType: "image/gif", bytes: gifOf(3) };
    const form = await fitForChannel({
      file: gif,
      capabilities: capabilitiesFor(hintOf(conversation)),
      media,
      limits,
      ctl: ctlNow,
    });
    expect(form).toEqual({ ok: true, file: gif });
    const channel = sender();
    await channel.sendFile(
      conversation,
      gif,
      { idempotencyKey: "gif" },
      ctlNow
    );
    await channel.sendFile(
      conversation,
      {
        name: "contact.vcf",
        mediaType: "text/vcard",
        bytes: new TextEncoder().encode(
          "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Sam Example\r\nEND:VCARD\r\n"
        ),
      },
      { idempotencyKey: "vcf" },
      ctlNow
    );
    expect(uploadedTypes()).toEqual(["image/gif", "text/vcard"]);
    expect(media.normalizeImage).not.toHaveBeenCalledWith(
      expect.objectContaining({ format: "gif" }),
      expect.anything()
    );
  });

  it("does not convert a file whose bytes are not what its label says", async () => {
    const mislabelled = {
      name: "x.webp",
      mediaType: "image/webp",
      bytes: gifOf(2),
    };
    const form = await fitForChannel({
      file: mislabelled,
      capabilities: capabilitiesFor(hintOf(conversation)),
      media,
      limits,
      ctl: ctlNow,
    });
    expect(form).toEqual({ ok: true, file: mislabelled });
  });
});
