import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { fitForChannel } from "@core/media/channel-form";
import type { MediaPort } from "@core/ports/media";
import { readMp4 } from "@core/ports/out-media";
import { gifOf, mp4Of, webpOf } from "@tests/helpers/out-media-fixtures";
import { ChannelSendError, handoffWording } from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import {
  fakeCloudEnv,
  startFakeWhatsappCloud,
} from "@tests/helpers/fake-whatsapp-cloud";
import type { FakeCloudApi } from "@tests/helpers/fake-whatsapp-cloud";
import {
  ctl,
  germanId,
  oggOpusFile,
  portOn,
  testClock,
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
  fake.uploads.length = 0;
  fake.mediaLinkOverride = undefined;
});

const thread = threadWith(germanId, { lastInboundId: "wamid.LAST" });
const on = { conversation: thread, messageId: "wamid.LAST" };
const port = () => portOn(fake.fetch);

describe("text", () => {
  it("sends one bubble as one message, with Meta's id", async () => {
    const outcomes = await port().say(
      thread,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes).toEqual([{ mode: "native", id: "wamid.OUT1" }]);
    expect(fake.sent).toEqual([
      {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        recipient: germanId,
        type: "text",
        text: { body: "hello" },
      },
    ]);
  });

  it("merges bubbles into one message, and says so, because each is billed", async () => {
    const outcomes = await port().say(
      thread,
      [{ text: "one" }, { text: "two" }, { text: "three" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.text).toEqual({ body: "one\n\ntwo\n\nthree" });
    const [outcome] = outcomes;
    expect(outcome).toMatchObject({ mode: "degraded", as: "one message" });
    expect(outcome?.mode === "degraded" && outcome.id).toMatch(/^wamid\./u);
    expect(outcome?.mode === "degraded" && outcome.reason).toContain("billed");
  });

  it("says nothing at all when there is nothing to say", async () => {
    expect(
      await port().say(thread, [{ text: "" }], { idempotencyKey: "k" }, ctl)
    ).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it("splits only what Meta would refuse whole, at a space", async () => {
    const long = `${"word ".repeat(1000)}end`;
    const outcomes = await port().say(
      thread,
      [{ text: long }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes.length).toBe(2);
    expect(fake.sent).toHaveLength(2);
    expect(
      fake.sent.map(
        (message) =>
          JSON.stringify(message.text).length <= 4096 + '{"body":""}'.length
      )
    ).toEqual([true, true]);
    expect(JSON.stringify(fake.sent[1]?.text)).toContain("end");
  });

  it("threads a reply on the message it answers", async () => {
    await port().say(
      thread,
      [{ text: "that one" }],
      { idempotencyKey: "k", replyTo: on },
      ctl
    );
    expect(fake.sent[0]).toMatchObject({
      context: { message_id: "wamid.LAST" },
    });
  });

  it("corrects with a new message, since WhatsApp cannot edit, and says so", async () => {
    expect(await port().edit(on, "fixed", ctl)).toMatchObject({
      mode: "degraded",
      as: "new message",
    });
    expect(fake.sent[0]?.text).toEqual({ body: "fixed" });
  });

  it("does not pretend it can unsend", async () => {
    expect(await port().unsend(on, ctl)).toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });
});

describe("reactions", () => {
  it("reacts with any emoji", async () => {
    await port().react(thread, on, "🦄", "add", ctl);
    expect(fake.sent[0]).toMatchObject({
      type: "reaction",
      recipient: germanId,
      reaction: { message_id: "wamid.LAST", emoji: "🦄" },
    });
  });

  it("takes a reaction back with an empty one", async () => {
    await port().react(thread, on, "🦄", "remove", ctl);
    expect(fake.sent[0]).toMatchObject({
      reaction: { message_id: "wamid.LAST", emoji: "" },
    });
  });

  it.each([
    ["like", "👍"],
    ["love", "❤️"],
    ["laugh", "😂"],
    ["emphasize", "‼️"],
    ["thanks", "❤️"],
    ["celebrate", "🎉"],
    ["sad", "😢"],
    ["grief", "💔"],
    ["done", "✅"],
  ])("acknowledges %s with %s", async (tone, emoji) => {
    await port().acknowledge(thread, on, tone, ctl);
    expect(fake.sent[0]).toMatchObject({ reaction: { emoji } });
  });

  it("skips a tone it has nothing for, which is not an error", async () => {
    expect(await port().acknowledge(thread, on, "sarcasm", ctl)).toEqual({
      mode: "skipped",
      reason: "no reaction for this tone",
    });
    expect(await port().acknowledge(thread, on, undefined, ctl)).toMatchObject({
      mode: "skipped",
    });
    expect(fake.calls).toEqual([]);
  });
});

describe("read receipts and typing", () => {
  it("marks a message as read", async () => {
    expect(await port().markSeen(thread, on, ctl)).toEqual({ mode: "native" });
    expect(fake.marks).toEqual([
      {
        messaging_product: "whatsapp",
        status: "read",
        message_id: "wamid.LAST",
      },
    ]);
    expect(fake.sent).toEqual([]);
  });

  it("skips a message Meta says is too old to mark", async () => {
    fake.failNext({ status: 400, code: 131_009 });
    expect(await port().markSeen(thread, on, ctl)).toMatchObject({
      mode: "skipped",
    });
  });

  it("does not hide a real failure to mark as read", async () => {
    fake.failNext({ status: 401, code: 190 });
    await expect(port().markSeen(thread, on, ctl)).rejects.toMatchObject({
      code: "whatsapp.error_190",
    });
  });

  it("ties typing to the last message in, which is what Meta requires", async () => {
    await port().showWorking(thread, "typing", ctl);
    expect(fake.marks).toEqual([
      {
        messaging_product: "whatsapp",
        status: "read",
        message_id: "wamid.LAST",
        typing_indicator: { type: "text" },
      },
    ]);
  });

  it("follows the newest message when another arrives", async () => {
    await port().showWorking(
      threadWith(germanId, { lastInboundId: "wamid.NEWER" }),
      "typing",
      ctl
    );
    expect(fake.marks[0]?.message_id).toBe("wamid.NEWER");
  });

  it("shows nothing on a thread with no message to tie it to", async () => {
    const handle = await port().showWorking(
      { channel: "whatsapp", conversationId: germanId },
      "typing",
      ctl
    );
    await handle.stop();
    expect(fake.calls).toEqual([]);
  });

  it("makes no call to stop, since Meta clears it on the reply or after 25 s", async () => {
    const handle = await port().showWorking(thread, "typing", ctl);
    fake.calls.length = 0;
    await handle.stop();
    await port().stopWorking(thread, ctl);
    expect(fake.calls).toEqual([]);
  });

  it("states the limits a core has to plan around", async () => {
    expect(await port().capabilities(thread, ctl)).toMatchObject({
      typing: { ttlMs: 25_000, requiresInboundId: true },
      voiceNote: { maxBytesForInline: 512 * 1024 },
      choices: { maxOptions: 10 },
      edit: { support: "none" },
      transport: "whatsapp",
    });
  });
});

const pdf = {
  name: "plan.pdf",
  mediaType: "application/pdf",
  bytes: new TextEncoder().encode("%PDF-1.7"),
};

describe("sending files", () => {
  it("uploads and then sends by id, with a caption and the file's name", async () => {
    const outcome = await port().sendFile(
      thread,
      pdf,
      { idempotencyKey: "k", caption: "the plan" },
      ctl
    );
    expect(outcome.mode).toBe("native");
    expect(fake.uploads).toMatchObject([
      {
        mediaType: "application/pdf",
        name: "plan.pdf",
        declaredType: "application/pdf",
      },
    ]);
    expect(new TextDecoder().decode(fake.uploads[0]?.bytes)).toBe("%PDF-1.7");
    expect(fake.sent[0]).toMatchObject({
      type: "document",
      document: {
        id: fake.uploads[0]?.id,
        caption: "the plan",
        filename: "plan.pdf",
      },
    });
  });

  it.each([
    ["image/jpeg", "image"],
    ["image/png", "image"],
    ["video/mp4", "video"],
    ["audio/mpeg", "audio"],
  ])("sends %s as %s", async (mediaType, type) => {
    await port().sendFile(
      thread,
      { name: "file", mediaType, bytes: new Uint8Array(8) },
      { idempotencyKey: "k" },
      ctl
    );
    expect(fake.sent[0]?.type).toBe(type);
    expect(fake.sent[0]).not.toHaveProperty(`${type}.filename`);
  });

  it("says when audio had to lose its caption", async () => {
    const outcome = await port().sendFile(
      thread,
      { name: "a.mp3", mediaType: "audio/mpeg", bytes: new Uint8Array(8) },
      { idempotencyKey: "k", caption: "listen" },
      ctl
    );
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "audio with no caption",
    });
    expect(fake.sent[0]).not.toHaveProperty("audio.caption");
  });

  it.each([
    ["an image over 5 MB", "image/jpeg", 5 * 1024 * 1024 + 1],
    ["a video over 16 MB", "video/mp4", 16 * 1024 * 1024 + 1],
    ["a type Meta does not take", "image/heic", 8],
  ])("skips %s with no upload", async (_name, mediaType, size) => {
    const outcome = await port().sendFile(
      thread,
      { name: "file", mediaType, bytes: new Uint8Array(size) },
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcome).toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });

  it("sends a link instead, when the caller left one for this", async () => {
    const outcome = await port().sendFile(
      thread,
      {
        name: "big",
        mediaType: "video/mp4",
        bytes: new Uint8Array(17 * 1024 * 1024),
      },
      {
        idempotencyKey: "k",
        caption: "the video",
        fallbackUrl: "https://agent.example/files/big",
      },
      ctl
    );
    expect(outcome).toMatchObject({ mode: "degraded", as: "link" });
    expect(fake.uploads).toEqual([]);
    expect(fake.sent[0]?.text).toEqual({
      body: "the video\nhttps://agent.example/files/big",
    });
  });
});

describe("GIFs, stickers and text files (MCH3, MCH5)", () => {
  const mb = 1024 * 1024;
  const limits = {
    imageMaxSidePx: 4096,
    imageMaxPixels: 40_000_000,
    imageMaxBytes: 5 * mb,
    audioMaxSeconds: 1800,
    animationMaxSeconds: 30,
    animationMaxWidth: 720,
    animationMaxPixels: 4_000_000,
    animationMaxBytes: 16 * mb,
    maxMs: 30_000,
  };
  const clip = mp4Of({ width: 480, height: 270, seconds: 3 });
  const media = () => ({
    normalizeImage: vi.fn<MediaPort["normalizeImage"]>(() =>
      Promise.reject(new Error("unused"))
    ),
    transcodeAudio: vi.fn<MediaPort["transcodeAudio"]>(() =>
      Promise.reject(new Error("unused"))
    ),
    animationToVideo: vi.fn<NonNullable<MediaPort["animationToVideo"]>>(() =>
      Promise.resolve({ bytes: clip, mediaType: "video/mp4" as const })
    ),
  });

  it("says it has no GIF, so a GIF becomes an MP4 of 16 MB or less first, and goes as a video", async () => {
    const capabilities = await port().capabilities(thread, ctl);
    expect(capabilities.convertBefore).toEqual({ "image/gif": "video/mp4" });
    expect(capabilities.media.animation?.out).toBe("emulated");
    const converter = media();
    const form = await fitForChannel({
      file: { name: "made.gif", mediaType: "image/gif", bytes: gifOf(3) },
      capabilities,
      media: converter,
      limits,
      ctl,
    });
    if (!form.ok) throw new Error("Not converted.");
    expect(converter.animationToVideo).toHaveBeenCalledWith(
      expect.objectContaining({ maxBytes: 16 * mb }),
      ctl
    );
    expect(form.file).toMatchObject({
      name: "made.mp4",
      mediaType: "video/mp4",
    });
    expect(form.file.bytes.byteLength).toBeLessThanOrEqual(16 * mb);
    expect(readMp4(form.file.bytes)?.hasAudio).toBe(false);
    await port().sendFile(
      thread,
      form.file,
      { idempotencyKey: "gif", caption: "Made with AI" },
      ctl
    );
    expect(fake.uploads[0]?.declaredType).toBe("video/mp4");
    expect(fake.sent[0]).toMatchObject({
      type: "video",
      video: { caption: "Made with AI" },
    });
  });

  it("refuses a GIF that was not converted, in plain words, and uploads nothing", async () => {
    await expect(
      port().sendFile(
        thread,
        { name: "made.gif", mediaType: "image/gif", bytes: gifOf(2) },
        { idempotencyKey: "raw-gif" },
        ctl
      )
    ).resolves.toEqual({
      mode: "skipped",
      reason: "WhatsApp cannot carry a GIF, which it plays only as an MP4",
    });
    expect(fake.calls).toEqual([]);
  });

  it("does not decode a GIF too big to convert, or one where nothing can convert it", async () => {
    const capabilities = await port().capabilities(thread, ctl);
    const huge = gifOf(2, 8000, 8000);
    const converter = media();
    await expect(
      fitForChannel({
        file: { name: "bomb.gif", mediaType: "image/gif", bytes: huge },
        capabilities,
        media: converter,
        limits,
        ctl,
      })
    ).resolves.toEqual({ ok: false, why: "too_large" });
    expect(converter.animationToVideo).not.toHaveBeenCalled();
    await expect(
      fitForChannel({
        file: { name: "a.gif", mediaType: "image/gif", bytes: gifOf(2) },
        capabilities,
        media: { ...converter, animationToVideo: undefined },
        limits,
        ctl,
      })
    ).resolves.toEqual({ ok: false, why: "cannot_convert" });
  });

  it.each([
    ["a CSV", "rows.csv", "text/csv"],
    ["a calendar file", "invite.ics", "text/calendar"],
    ["a contact card", "sam.vcf", "text/vcard"],
  ])(
    "sends %s as a text/plain document under its own name",
    async (_what, name, mediaType) => {
      await port().sendFile(
        thread,
        { name, mediaType, bytes: new TextEncoder().encode("a,b\n1,2\n") },
        { idempotencyKey: `text-${name}` },
        ctl
      );
      expect(fake.uploads[0]?.declaredType).toBe("text/plain");
      expect(fake.sent[0]).toMatchObject({
        type: "document",
        document: { filename: name },
      });
    }
  );

  it.each([
    ["a video over 16 MB", "video/mp4", 16 * mb + 1],
    ["a picture over 5 MB", "image/png", 5 * mb + 1],
    ["a file over 100 MB", "text/csv", 100 * mb + 1],
  ])("refuses %s in plain words", async (words, mediaType, size) => {
    await expect(
      port().sendFile(
        thread,
        { name: "big", mediaType, bytes: new Uint8Array(size) },
        { idempotencyKey: `big-${mediaType}` },
        ctl
      )
    ).resolves.toEqual({
      mode: "skipped",
      reason: `WhatsApp cannot carry ${words}`,
    });
    expect(fake.calls).toEqual([]);
  });

  it("sends a 512 px WebP as a sticker when asked, its words after it, and a moving one only at 500 KB or less", async () => {
    await port().sendFile(
      thread,
      { name: "s.webp", mediaType: "image/webp", bytes: webpOf(512, 512) },
      { idempotencyKey: "sticker", as: "sticker", caption: "Made with AI" },
      ctl
    );
    expect(fake.sent[0]).toMatchObject({ type: "sticker" });
    expect(fake.sent[0]).not.toHaveProperty("sticker.caption");
    expect(fake.sent[1]?.text).toEqual({ body: "Made with AI" });
    const moving = new Uint8Array(500 * 1024 + 1);
    moving.set(webpOf(512, 512, true));
    await port().sendFile(
      thread,
      { name: "m.webp", mediaType: "image/webp", bytes: moving },
      { idempotencyKey: "moving", as: "sticker" },
      ctl
    );
    expect(fake.sent[2]?.type).toBe("image");
  });
});

describe("voice notes", () => {
  const voice = (bytes: Uint8Array, mediaType = "audio/ogg") =>
    port().sendVoice(
      thread,
      { name: "note.ogg", mediaType, bytes },
      { idempotencyKey: "k" },
      ctl
    );

  it("sends mono Opus in Ogg as a real voice note", async () => {
    const outcome = await voice(oggOpusFile());
    expect(outcome.mode).toBe("native");
    expect(fake.uploads[0]?.mediaType).toBe("audio/ogg");
    expect(fake.sent[0]).toMatchObject({
      type: "audio",
      audio: { id: fake.uploads[0]?.id, voice: true },
    });
  });

  it("uploads with the bare type, whatever parameters came with it", async () => {
    await voice(oggOpusFile(), "audio/ogg; codecs=opus");
    expect(fake.uploads[0]?.mediaType).toBe("audio/ogg");
    expect(fake.sent[0]).toMatchObject({ audio: { voice: true } });
  });

  // The label says Ogg. Meta accepts it, and then the transcript fails on the phone.
  it.each([
    ["Ogg holding something else", new TextEncoder().encode("OggS not opus")],
    [
      "a file that is not Ogg at all",
      new TextEncoder().encode("ID3 mp3 bytes"),
    ],
    ["stereo Opus", oggOpusFile({ channels: 2 })],
    ["an empty file", new Uint8Array()],
  ])("will not send %s labelled as Ogg", async (_name, bytes) => {
    expect(await voice(bytes)).toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });

  it("sends other audio as a plain file and says that is what happened", async () => {
    const outcome = await voice(new Uint8Array(8), "audio/mpeg");
    expect(outcome).toMatchObject({ mode: "degraded", as: "audio file" });
    expect(fake.sent[0]).not.toHaveProperty("audio.voice");
  });

  it("says when a note is too long for a play button", async () => {
    const outcome = await voice(oggOpusFile({ totalBytes: 512 * 1024 + 1 }));
    expect(outcome).toMatchObject({
      mode: "degraded",
      as: "voice note with a download arrow",
    });
    expect(fake.sent[0]).toMatchObject({ audio: { voice: true } });
  });

  it("keeps a note at exactly the limit as it is", async () => {
    expect((await voice(oggOpusFile({ totalBytes: 512 * 1024 }))).mode).toBe(
      "native"
    );
  });

  it("skips a type it cannot play at all", async () => {
    expect(await voice(new Uint8Array(8), "video/mp4")).toMatchObject({
      mode: "skipped",
    });
    expect(fake.calls).toEqual([]);
  });
});

describe("files a person sent", () => {
  const attachment = {
    kind: "image" as const,
    mediaType: "image/jpeg",
    reference: "media-77",
    name: "cat.jpg",
  };

  it("fetches the bytes through a fresh link, with the token only going to Meta", async () => {
    const bytes = new TextEncoder().encode("jpeg bytes");
    fake.holdMedia("media-77", "image/jpeg", bytes);
    const fetched = await port().fetchAttachment?.(thread, attachment, ctl);
    expect(fetched?.mediaType).toBe("image/jpeg");
    expect(fetched?.name).toBe("cat.jpg");
    expect(new TextDecoder().decode(fetched?.bytes)).toBe("jpeg bytes");
    expect(fake.calls.map((call) => call.host)).toEqual([
      "graph.facebook.com",
      "lookaside.fbsbx.com",
    ]);
  });

  it("says the file has gone when Meta no longer has it", async () => {
    expect(
      await port().fetchAttachment?.(
        thread,
        { ...attachment, reference: "media-expired" },
        ctl
      )
    ).toBeUndefined();
  });

  it("follows no redirect, on any call it makes", async () => {
    fake.holdMedia("media-77", "image/jpeg", new TextEncoder().encode("jpeg"));
    const seen: RequestInit["redirect"][] = [];
    const instance = portOn((input, init) => {
      seen.push(init?.redirect);
      return fake.fetch(input, init);
    });
    await instance.fetchAttachment?.(thread, attachment, ctl);
    expect(seen).toEqual(["error", "error"]);
  });

  it("stops reading a file that turns out bigger than Meta said", async () => {
    fake.holdMedia("media-77", "image/jpeg", new Uint8Array(4));
    const chunk = new Uint8Array(1024 * 1024);
    let served = 0;
    const instance = portOn((input, init) => {
      const { hostname } = new URL(
        input instanceof Request ? input.url : input
      );
      if (hostname !== "lookaside.fbsbx.com") return fake.fetch(input, init);
      return Promise.resolve(
        new Response(
          new ReadableStream({
            pull(controller) {
              served += chunk.length;
              controller.enqueue(chunk);
            },
          })
        )
      );
    });
    expect(
      await instance.fetchAttachment?.(thread, attachment, ctl)
    ).toBeUndefined();
    // It never ends by itself, so getting here at all means something stopped it.
    expect(served).toBeLessThan(200 * chunk.length);
  });

  // The token is good for the whole account. It goes to nobody a response names.
  it.each([
    ["another host", "https://evil.example/whatsapp_business/attachments/"],
    ["a look-alike host", "https://fbsbx.com.evil.example/x"],
    ["plain http", "http://lookaside.fbsbx.com/x"],
    ["a local address", "https://169.254.169.254/latest/meta-data/"],
    ["not a URL", "nonsense"],
  ])("will not send the token to %s", async (_name, url) => {
    fake.holdMedia("media-77", "image/jpeg", new Uint8Array(4));
    fake.mediaLinkOverride = url;
    await expect(
      port().fetchAttachment?.(thread, attachment, ctl)
    ).rejects.toMatchObject({ code: "whatsapp.media_link" });
    expect(fake.calls.map((call) => call.host)).toEqual(["graph.facebook.com"]);
  });
});

const manyOptions = (count: number) =>
  Array.from({ length: count }, (_unused, index) => ({
    id: `option-${String(index + 1)}`,
    label: `Choice ${String(index + 1)}`,
  }));

describe("asking for a choice", () => {
  it("draws up to three options as buttons", async () => {
    const outcome = await port().askChoice(
      thread,
      "Which one?",
      manyOptions(3),
      "k",
      ctl
    );
    expect(outcome.mode).toBe("native");
    expect(fake.sent[0]).toMatchObject({
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "Which one?" },
        action: {
          buttons: [
            { type: "reply", reply: { id: "option-1", title: "Choice 1" } },
            { type: "reply", reply: { id: "option-2", title: "Choice 2" } },
            { type: "reply", reply: { id: "option-3", title: "Choice 3" } },
          ],
        },
      },
    });
  });

  it("will not draw a fourth button, which Meta would refuse", async () => {
    const outcome = await port().askChoice(
      thread,
      "Which one?",
      manyOptions(4),
      "k",
      ctl
    );
    expect(outcome.mode).toBe("native");
    expect(fake.sent[0]).toMatchObject({ interactive: { type: "list" } });
  });

  it("draws four to ten as a list", async () => {
    await port().askChoice(thread, "Which one?", manyOptions(10), "k", ctl);
    expect(fake.sent[0]).toMatchObject({
      interactive: {
        type: "list",
        action: { button: "Choose" },
      },
    });
    expect(JSON.stringify(fake.sent[0])).toContain("option-10");
  });

  it("uses a list for a label too long for a button, and keeps every word", async () => {
    const label = "A label far too long to fit on a reply button at all";
    const outcome = await port().askChoice(
      thread,
      "Which one?",
      [
        { id: "a", label },
        { id: "b", label: "Short" },
      ],
      "k",
      ctl
    );
    expect(outcome.mode).toBe("native");
    expect(fake.sent[0]).toMatchObject({
      interactive: {
        type: "list",
        action: {
          sections: [
            {
              rows: [
                {
                  id: "a",
                  title: label.slice(0, 24),
                  description: label.slice(24),
                },
                { id: "b", title: "Short" },
              ],
            },
          ],
        },
      },
    });
  });

  it("uses a list when two labels are the same, which buttons may not be", async () => {
    await port().askChoice(
      thread,
      "Which?",
      [
        { id: "a", label: "Same" },
        { id: "b", label: "Same" },
      ],
      "k",
      ctl
    );
    expect(fake.sent[0]).toMatchObject({ interactive: { type: "list" } });
  });

  it("falls back to numbered text past ten, and says so", async () => {
    const outcome = await port().askChoice(
      thread,
      "Which one?",
      manyOptions(11),
      "k",
      ctl
    );
    expect(outcome).toMatchObject({ mode: "degraded", as: "numbered text" });
    expect(fake.sent[0]?.text).toEqual({
      body: [
        "Which one?",
        ...manyOptions(11).map(
          (option, index) => `${String(index + 1)}. ${option.label}`
        ),
      ].join("\n"),
    });
  });

  it("falls back to numbered text when a label fits nowhere", async () => {
    const outcome = await port().askChoice(
      thread,
      "Which?",
      [{ id: "a", label: "x".repeat(97) }],
      "k",
      ctl
    );
    expect(outcome).toMatchObject({ as: "numbered text" });
  });

  it("uses a list when a prompt is too long for buttons", async () => {
    const outcome = await port().askChoice(
      thread,
      "x".repeat(1025),
      manyOptions(2),
      "k",
      ctl
    );
    expect(outcome.mode).toBe("native");
    expect(fake.sent[0]).toMatchObject({ interactive: { type: "list" } });
  });

  it("skips a question with no options", async () => {
    expect(
      await port().askChoice(thread, "Which?", [], "k", ctl)
    ).toMatchObject({ mode: "skipped" });
    expect(fake.calls).toEqual([]);
  });

  it("asks for a number with the button Meta draws itself", async () => {
    await port().askChoice(
      thread,
      "Share your number?",
      [{ id: "contact.share", label: "Share", requests: "contact" }],
      "k",
      ctl
    );
    expect(fake.sent[0]).toMatchObject({
      interactive: {
        type: "request_contact_info",
        action: { name: "request_contact_info" },
      },
    });
  });
});

describe("handing off to a page", () => {
  it.each(["oauth", "payment", "approval"] as const)(
    "draws a %s link as a button, in the words core owns",
    async (purpose) => {
      const outcome = await port().handoff(
        thread,
        purpose,
        "https://agent.example/h/abc",
        "k",
        ctl
      );
      expect(outcome.mode).toBe("native");
      expect(fake.sent[0]).toMatchObject({
        type: "interactive",
        interactive: {
          type: "cta_url",
          body: { text: handoffWording[purpose].prompt },
          action: {
            name: "cta_url",
            parameters: {
              display_text: handoffWording[purpose].button,
              url: "https://agent.example/h/abc",
            },
          },
        },
      });
    }
  );

  it.each([
    "http://agent.example/h",
    "javascript:alert(1)",
    "nonsense",
    "https//no-colon",
  ])("refuses to hand off to %s", async (url) => {
    expect(await port().handoff(thread, "oauth", url, "k", ctl)).toEqual({
      mode: "blocked",
      reason: "policy",
    });
    expect(fake.calls).toEqual([]);
  });
});

describe("opening with a template", () => {
  const initiate = (
    address: string,
    intent: { purpose?: string; text?: string; language?: string } = {}
  ) =>
    port().initiate(
      { channel: "whatsapp", address },
      { purpose: "agent_update", idempotencyKey: "k", ...intent },
      ctl
    );

  it("names an approved template and fills in its one variable", async () => {
    const outcome = await initiate(germanId, {
      text: "Your booking is done.",
      language: "de",
    });
    expect(outcome.mode).toBe("native");
    expect(fake.sent).toEqual([
      {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        recipient: germanId,
        type: "template",
        template: {
          name: "agent_update",
          language: { code: "de" },
          components: [
            {
              type: "body",
              parameters: [{ type: "text", text: "Your booking is done." }],
            },
          ],
        },
      },
    ]);
  });

  it("reaches a number when that is all it has", async () => {
    await initiate("+4915112345678");
    expect(fake.sent[0]).toMatchObject({
      to: "+4915112345678",
      template: { language: { code: "en_US" }, components: [] },
    });
  });

  it.each(["Not A Template", "drop table", "", "a".repeat(513)])(
    "sends nothing for %j, which cannot be an approved template's name",
    async (purpose) => {
      expect(await initiate(germanId, { purpose })).toEqual({
        mode: "blocked",
        reason: "policy",
      });
      expect(fake.calls).toEqual([]);
    }
  );

  it.each([
    ["a template that is not approved", 132_001],
    ["a one-tap template to an id, which Meta refuses", 131_062],
    ["a template Meta paused", 132_015],
  ])("reports %s as blocked", async (_name, code) => {
    fake.failNext({ status: 400, code });
    expect(await initiate(germanId)).toEqual({
      mode: "blocked",
      reason: "policy",
    });
  });

  it("reports someone who asked not to hear from us", async () => {
    fake.failNext({ status: 400, code: 131_050 });
    expect(await initiate(germanId)).toEqual({
      mode: "blocked",
      reason: "opt_out",
    });
  });
});

describe("the same send twice", () => {
  it("reaches a phone once, since Meta has no key and each message is charged", async () => {
    const instance = port();
    const first = await instance.say(
      thread,
      [{ text: "hello" }],
      { idempotencyKey: "same" },
      ctl
    );
    const second = await instance.say(
      thread,
      [{ text: "hello" }],
      { idempotencyKey: "same" },
      ctl
    );
    expect(second).toEqual(first);
    expect(fake.sent).toHaveLength(1);
  });

  it("reaches a phone once when the two race", async () => {
    const instance = port();
    await Promise.all([
      instance.say(thread, [{ text: "hi" }], { idempotencyKey: "same" }, ctl),
      instance.say(thread, [{ text: "hi" }], { idempotencyKey: "same" }, ctl),
    ]);
    expect(fake.sent).toHaveLength(1);
  });

  it("is two sends under two keys", async () => {
    const instance = port();
    await instance.say(thread, [{ text: "a" }], { idempotencyKey: "1" }, ctl);
    await instance.say(thread, [{ text: "b" }], { idempotencyKey: "2" }, ctl);
    expect(fake.sent).toHaveLength(2);
  });

  // The core uses one fixed key per person for the first bubble anyone ever gets.
  it("does not confuse two people who share a key", async () => {
    const instance = port();
    await instance.say(
      threadWith("DE.1"),
      [{ text: "hey" }],
      { idempotencyKey: "disclosure" },
      ctl
    );
    await instance.say(
      threadWith("DE.2"),
      [{ text: "hey" }],
      { idempotencyKey: "disclosure" },
      ctl
    );
    expect(fake.sent.map((message) => message.recipient)).toEqual([
      "DE.1",
      "DE.2",
    ]);
  });

  // A reply too long for one message is two charges, and the first of them has landed.
  it.each([
    // LAH7: Meta's own failure answer (a 4xx); a 5xx may have landed, below.
    ["failed", { status: 400, code: 131_000 }],
    ["was refused", { status: 429, code: 131_056 }],
  ])(
    "sends only what has not landed when the second piece %s",
    async (_how, failure) => {
      const long = `${"word ".repeat(1000)}end`;
      let posts = 0;
      const instance = portOn((input, init) => {
        posts += 1;
        if (posts === 2) fake.failNext(failure);
        return fake.fetch(input, init);
      });
      const send = () =>
        instance.say(thread, [{ text: long }], { idempotencyKey: "k" }, ctl);

      await send().catch(() => []);
      expect(fake.sent).toHaveLength(1);

      const outcomes = await send();
      expect(outcomes.map((outcome) => outcome.mode)).toEqual([
        "native",
        "native",
      ]);
      expect(
        new Set(fake.sent.map((message) => JSON.stringify(message.text))).size
      ).toBe(2);
      expect(fake.sent).toHaveLength(2);
    }
  );

  // LAH7: a second piece answered with a 5xx may have landed too: the failure says the first did,
  // its key is kept, and the same key sends nothing more.
  it("sends nothing more when the second piece may have landed", async () => {
    const long = `${"word ".repeat(1000)}end`;
    let posts = 0;
    const instance = portOn((input, init) => {
      posts += 1;
      if (posts === 2) fake.failNext({ status: 500, code: 131_000 });
      return fake.fetch(input, init);
    });
    const send = () =>
      instance.say(thread, [{ text: long }], { idempotencyKey: "k" }, ctl);
    const first = await send().catch((cause: unknown) => cause);
    expect(first).toBeInstanceOf(ChannelSendError);
    expect(first).toMatchObject({
      landing: "unknown",
      landed: [{ mode: "native" }],
    });
    expect(await send().catch((cause: unknown) => cause)).toBe(first);
    expect(fake.sent).toHaveLength(1);
    expect(posts).toBe(2);
  });

  // LAH7: Meta's own refusal (a 4xx) says it never went, so it can be tried again under its key.
  it("can be tried again after Meta said it failed", async () => {
    const instance = port();
    fake.failNext({ status: 400, code: 131_000 });
    const failed = await instance
      .say(thread, [{ text: "hi" }], { idempotencyKey: "k" }, ctl)
      .catch((cause: unknown) => cause);
    expect(failed).toBeInstanceOf(ChannelSendError);
    expect(failed).toMatchObject({ landing: "not_sent", retryable: true });
    const outcomes = await instance.say(
      thread,
      [{ text: "hi" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes[0]?.mode).toBe("native");
    expect(fake.sent).toHaveLength(1);
  });

  // LAH7: a 5xx, with Meta's code or without, may have come after Meta took it (and charged it):
  // it says so, and its key is kept, so the same key never sends it a second time.
  it("keeps a key after a 5xx that carries Meta's code", async () => {
    const instance = port();
    fake.failNext({ status: 500, code: 131_000 });
    const send = () =>
      instance.say(thread, [{ text: "hi" }], { idempotencyKey: "k" }, ctl);
    const first = await send().catch((cause: unknown) => cause);
    expect(first).toBeInstanceOf(ChannelSendError);
    expect(first).toMatchObject({ landing: "unknown", resendable: false });
    expect(await send().catch((cause: unknown) => cause)).toBe(first);
    expect(fake.sent).toHaveLength(0);
  });

  it("can be tried again after Meta refused it", async () => {
    const instance = port();
    fake.failNext({ status: 429, code: 131_056 });
    const refused = await instance.say(
      thread,
      [{ text: "hi" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(refused[0]).toMatchObject({ mode: "blocked", reason: "rate" });
    const outcomes = await instance.say(
      thread,
      [{ text: "hi" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes[0]?.mode).toBe("native");
  });

  // LAH1: a message whose request left and whose answer was lost may have reached them, and been
  // charged: it says so, and its key is kept, so the same key never sends it a second time.
  it.each([
    ["the connection broke after it left", "rejected"],
    ["the answer was cut off", "cut"],
  ] as const)("keeps a key when %s", async (_how, loss) => {
    let posts = 0;
    const instance = portOn((input, init) => {
      posts += 1;
      if (posts > 1) return fake.fetch(input, init);
      return loss === "rejected"
        ? Promise.reject(new TypeError("fetch failed"))
        : Promise.resolve(
            new Response('{"messages":[{"id":"wam', {
              status: 200,
              headers: { "content-type": "application/json" },
            })
          );
    });
    const send = () =>
      instance.say(thread, [{ text: "hi" }], { idempotencyKey: "k" }, ctl);
    const first = await send().catch((cause: unknown) => cause);
    // A send that may have landed, as `failureKindOf` reads it: never offered again as unsent.
    expect(first).toBeInstanceOf(ChannelSendError);
    expect(first).toMatchObject({ landing: "unknown", resendable: false });
    const again = await send().catch((cause: unknown) => cause);
    expect(again).toBe(first);
    expect(posts).toBe(1);
    expect(fake.sent).toHaveLength(0);
  });

  it("forgets a key after long enough that it must be a new send", async () => {
    const clock = testClock();
    const instance = portOn(fake.fetch, { now: clock.now });
    await instance.say(thread, [{ text: "hi" }], { idempotencyKey: "k" }, ctl);
    clock.advance(10 * 60 * 1000);
    await instance.say(thread, [{ text: "hi" }], { idempotencyKey: "k" }, ctl);
    expect(fake.sent).toHaveLength(2);
  });

  it("does not send a key that names a person to Meta", async () => {
    await port().say(
      thread,
      [{ text: "hi" }],
      { idempotencyKey: "decline:abcdef0123456789" },
      ctl
    );
    expect(JSON.stringify(fake.sent)).not.toContain("abcdef0123456789");
  });
});

describe("when Meta says no", () => {
  const say = () =>
    port().say(thread, [{ text: "hi" }], { idempotencyKey: "k" }, ctl);

  it("reports the pair rate with when to try again", async () => {
    fake.failNext({ status: 400, code: 131_056 });
    expect(await say()).toEqual([
      {
        mode: "blocked",
        reason: "rate",
        retryAfter: new Date(
          Date.parse("2026-11-10T12:00:06.000Z")
        ).toISOString(),
      },
    ]);
  });

  it.each([
    [130_429, "rate"],
    [80_007, "rate"],
    [131_047, "window"],
    [131_050, "opt_out"],
    [130_497, "market"],
    [368, "line_flagged"],
    [131_031, "line_flagged"],
    [131_048, "line_flagged"],
    [131_049, "policy"],
  ] as const)("reports %i as %s", async (code, reason) => {
    fake.failNext({ status: 400, code });
    expect((await say())[0]).toMatchObject({ mode: "blocked", reason });
  });

  it("fails a send it cannot explain, so a failure is never silent", async () => {
    fake.failNext({ status: 400, code: 131_026 });
    // A port failure that says Meta refused it, so it never went (LAH7).
    await expect(say()).rejects.toMatchObject({
      name: "ChannelSendError",
      code: "whatsapp.error_131026",
      landing: "not_sent",
      retryable: false,
    });
  });

  it("marks a server failure as worth trying again", async () => {
    fake.failNext({ status: 503, code: 131_016 });
    await expect(say()).rejects.toMatchObject({ retryable: true });
  });

  it("fails when Meta cannot be reached at all", async () => {
    const down = portOn(() => Promise.reject(new TypeError("fetch failed")));
    await expect(
      down.say(thread, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
    ).rejects.toMatchObject({
      code: "whatsapp.unreachable",
      retryable: true,
    });
  });

  it("fails when Meta's answer makes no sense", async () => {
    const odd = portOn(() => Promise.resolve(Response.json({ ok: true })));
    await expect(
      odd.say(thread, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
    ).rejects.toMatchObject({ code: "whatsapp.unreadable" });
  });

  it("keeps Meta's words and our token out of every error", async () => {
    fake.failNext({ status: 400, code: 131_026 });
    const failure = await say().catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(PortError);
    const text = JSON.stringify({
      message: failure instanceof Error ? failure.message : "",
      code: failure instanceof PortError ? failure.code : "",
    });
    expect(text).not.toContain("must not reach a log");
    expect(text).not.toContain(fakeCloudEnv.WHATSAPP_ACCESS_TOKEN);
  });

  it("sends nothing and says why when the credentials are gone", async () => {
    const empty = portOn(fake.fetch, { env: {} });
    await expect(
      empty.say(thread, [{ text: "x" }], { idempotencyKey: "k" }, ctl)
    ).rejects.toMatchObject({ code: "whatsapp.missing_credentials" });
    expect(fake.calls).toEqual([]);
  });

  it("refuses a thread with no address the API would take", async () => {
    await expect(
      port().say(
        threadWith("person-1"),
        [{ text: "x" }],
        { idempotencyKey: "k", asDecline: true },
        ctl
      )
    ).rejects.toMatchObject({ code: "whatsapp.no_recipient" });
    expect(fake.calls).toEqual([]);
  });
});
