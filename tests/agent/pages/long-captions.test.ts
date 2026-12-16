/**
 * A long page's pictures carry every fact they show in their captions (F15, N26): no picture takes
 * more words than a caption holds, and pictures whose words do not fit under one album go one at
 * a time, each with its own. Drawn by a stand-in renderer whose heights are made up; the page's
 * pieces, packing and sending are the product's own. Made-up page.
 */
import { describe, expect, it, vi } from "vitest";
import plane from "@config/control-plane";
import { assemblePage } from "@core/pages/assemble";
import { pageInputSchema } from "@core/pages/model";
import { pageCaptionMost } from "@core/pages/render";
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
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
}));

const { sendPage } = await import("@agent/lib/pages/send");

/** Two sentences a fact, each with its own number, so a lost one is seen. */
function facts(from: number, count: number) {
  return Array.from(
    { length: count },
    (_, at) =>
      `Fact ${String(from + at)} says the depot on route ${String(from + at)} opens at seven and closes at nine.`
  ).join(" ");
}

const page = assemblePage(
  pageInputSchema.parse({
    kind: "report",
    title: "Depot hours across the region",
    summary: "Every depot's hours, checked this week.",
    sections: [
      { heading: "North", blocks: [{ type: "text", text: facts(1, 7) }] },
      { heading: "South", blocks: [{ type: "text", text: facts(8, 7) }] },
      {
        heading: "Notes",
        blocks: [
          {
            type: "list",
            items: [
              "Fact 15 holidays close every depot",
              "Fact 16 bring an id",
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

/** Every piece 250 CSS pixels tall at twice that: three fit a screen by height alone. */
const stack = {
  browser: {
    renderCard: async (request: { readonly html: string }) => {
      const pieces = Math.max(1, request.html.split('class="unit').length - 1);
      return {
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: "image/png" as const,
        width: 780,
        height: pieces * 250 * 2,
      };
    },
  },
  channel: {
    capabilities: async () => {
      throw new Error("unread");
    },
    sendAlbum: async (
      ...[, , options]: Parameters<NonNullable<ChannelPort["sendAlbum"]>>
    ) => {
      out.albums.push(options.caption);
      return { mode: "native" as const, id: "album" };
    },
  },
};

describe("a long page's captions (F15)", () => {
  it("carry every fact its pictures show, none cut, each within a caption", async () => {
    const sent = await sendPage({
      // SAFETY: sending a page reaches only its renderer and the channel, the two ports given here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two ports a page uses.
      stack: stack as never,
      ctl: { market: "in", signal: AbortSignal.timeout(10_000) },
      plane,
      page,
      conversationId: "conversation-f15",
      conversation: { channel: "telegram", conversationId: "1" },
      market: "in",
      subjectHash: "subject-f15",
      key: "page-f15",
    });
    expect(sent.sent).toBe(true);
    const words = [
      ...out.captions,
      ...out.albums.filter((one) => one !== undefined),
    ];
    for (const caption of words) {
      expect(caption.length).toBeLessThanOrEqual(pageCaptionMost);
      expect(caption.endsWith("…")).toBe(false);
    }
    const all = words.join("\n");
    for (let fact = 1; fact <= 16; fact += 1) {
      expect(all).toContain(`Fact ${String(fact)} `);
    }
    // Too many words for one album's caption: each picture went with its own.
    expect(out.albums).toEqual([]);
    expect(sent.pictures).toBeGreaterThanOrEqual(2);
  });
});
