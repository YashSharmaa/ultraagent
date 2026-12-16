/**
 * Captions that do not repeat their pictures (OS-2, ruling E8). Where the channel draws a picture
 * itself, each picture of a page's content goes with a one-line caption, its headings, and every
 * word is on the page behind Open; the model is told so, and to give what they act on in its own
 * words, so a plan's times stay in the chat (S17). Where the channel draws no picture, or that is
 * unread, the full words stay the caption (N26). Made-up pages: a day plan in Hindi and a price
 * comparison.
 */
import { describe, expect, it, vi } from "vitest";
import plane from "@config/control-plane";
import { assemblePage } from "@core/pages/assemble";
import { pageInputSchema } from "@core/pages/model";
import type { ChannelPort } from "@core/ports/channel";

const out = vi.hoisted(() => {
  const captions: string[] = [];
  const albums: (string | undefined)[] = [];
  return { captions, albums };
});

vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: {
    readonly file?: { readonly caption?: string };
  }) => {
    if (input.file?.caption !== undefined)
      out.captions.push(input.file.caption);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({ logFailure: () => undefined }));
vi.mock("@agent/lib/pages/zone", () => ({ pageZoneOf: async () => undefined }));

const { sendPage, pageSentNote } = await import("@agent/lib/pages/send");

const plan = assemblePage(
  pageInputSchema.parse({
    kind: "plan",
    title: "पुणे टीम आउटिंग",
    summary: "दो दिन, छह लोग, बजट के अंदर।",
    sections: [
      {
        heading: "दिन 1",
        blocks: [
          {
            type: "steps",
            items: [
              { when: "07:15", title: "स्टेशन पर मिलना" },
              { when: "10:40", title: "किले की चढ़ाई" },
            ],
          },
        ],
      },
      {
        heading: "Prices compared",
        blocks: [
          {
            type: "table",
            columns: ["Place", "Per night"],
            rows: [
              ["Hillside Stay", "₹4,200"],
              ["Lake Lodge", "₹3,900"],
            ],
          },
        ],
      },
    ],
  }),
  {
    checkedAt: Date.parse("2026-11-15T09:00:00Z"),
    until: Date.parse("2026-11-22T09:00:00Z"),
    madeBy: "made by Testbot, an AI agent",
    seen: new Map(),
    leftOff: { email: "[email left off]", number: "[number left off]" },
  }
);

function stackDrawing(image: "native" | "none" | "unread") {
  return {
    browser: {
      renderCard: async (request: { readonly html: string }) => ({
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: "image/png" as const,
        width: 780,
        height: Math.max(1, request.html.split('class="unit').length - 1) * 500,
      }),
    },
    channel: {
      capabilities: async () => {
        if (image === "unread") throw new Error("unread");
        return {
          media: { image: { out: image, in: image } },
          buttons: { url: "native", app: "native" },
        };
      },
      sendAlbum: async (
        ...[, , options]: Parameters<NonNullable<ChannelPort["sendAlbum"]>>
      ) => {
        out.albums.push(options.caption);
        return { mode: "native" as const, id: "album" };
      },
    },
  };
}

async function send(image: "native" | "none" | "unread") {
  out.captions.length = 0;
  out.albums.length = 0;
  return sendPage({
    // SAFETY: sending a page reaches only its renderer and the channel, the two ports given here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two ports a page uses.
    stack: stackDrawing(image) as never,
    ctl: { market: "in", signal: AbortSignal.timeout(10_000) },
    plane,
    page: plan,
    conversationId: "conversation-e8",
    conversation: { channel: "telegram", conversationId: "1" },
    market: "in",
    subjectHash: "subject-e8",
    key: "page-e8",
  });
}

describe("a page's captions (OS-2, E8)", () => {
  it("are one line each where the channel draws the picture itself", async () => {
    const sent = await send("native");
    expect(sent.shortCaptions).toBe(true);
    const [card, ...rest] = out.captions;
    // The card keeps its summary.
    expect(card).toContain("दो दिन, छह लोग");
    const pictures = [
      ...rest,
      ...out.albums.filter((one) => one !== undefined),
    ];
    expect(pictures.length).toBeGreaterThan(0);
    const all = pictures.join("\n");
    for (const line of all.split("\n"))
      expect(line.length).toBeLessThanOrEqual(120);
    // Nothing the pictures show is said again under them.
    expect(all).not.toContain("07:15");
    expect(all).not.toContain("₹4,200");
    expect(all).toContain("दिन 1");
  });

  it("tells the model to give the answer in its own words: pick first, then each figure, ranked", async () => {
    const note = pageSentNote(await send("native"));
    expect(note).toContain("captioned with its heading alone");
    // The answer itself in words: the pick first, then each figure they asked for, ranked (QA3).
    expect(note).toContain(
      "Your reply is their answer, read without opening anything"
    );
    expect(note).toContain("ranked where it compares options");
    expect(note).toContain("each date and time they need");
    expect(note).not.toContain("what the pictures show");
  });

  it.each(["none", "unread"] as const)(
    "keep every word where the channel's pictures are %s",
    async (image) => {
      const sent = await send(image);
      expect(sent.shortCaptions).not.toBe(true);
      const all = [
        ...out.captions,
        ...out.albums.filter((one) => one !== undefined),
      ].join("\n");
      expect(all).toContain("07:15");
      expect(all).toContain("₹4,200");
      expect(pageSentNote(sent)).toContain("Do not repeat the page");
    }
  );
});
