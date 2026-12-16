/**
 * Days on their clock, wherever a page shows one (OS-5). The replay's cards read "Checked Nov 20,
 * 2026" on the 21st in India, because the card, its pictures and the page itself all formatted the
 * day in UTC. A page now carries the zone of the conversation it was made in; one kept before has
 * none and reads as it did. Made-up pages; the far variants are a zone west of UTC and one far east.
 */
import { describe, expect, it, vi } from "vitest";
import plane from "@config/control-plane";
import { assemblePage } from "@core/pages/assemble";
import { pageInputSchema } from "@core/pages/model";
import type { StoredPage } from "@core/pages/model";
import { pageHtml, pagePictureUnits } from "@core/pages/render";

const out = vi.hoisted(() => {
  const captions: string[] = [];
  // The conversation's zone, as its record holds it.
  const zones: (string | undefined)[] = ["Asia/Kolkata"];
  return { captions, zones };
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
vi.mock("@agent/lib/pages/zone", () => ({
  pageZoneOf: async () => out.zones[0],
}));

const { drawPageCard } = await import("@agent/lib/pages/picture");
const { sendPage } = await import("@agent/lib/pages/send");
const { pageCopyOf } = await import("@agent/lib/pages/copy");

const stack = {
  browser: {
    renderCard: async () => ({
      bytes: new Uint8Array([1, 2, 3]),
      mediaType: "image/png" as const,
      width: 780,
      height: 400,
    }),
  },
  channel: {
    capabilities: async () => {
      throw new Error("unread");
    },
  },
};
const ctl = { market: "in", signal: AbortSignal.timeout(10_000) };

function pageAt(checkedAt: number, zone?: string): StoredPage {
  return assemblePage(
    pageInputSchema.parse({
      kind: "plan",
      title: "Team day out",
      summary: "Where to meet and when.",
      sections: [
        {
          heading: "Plan",
          blocks: [{ type: "text", text: "Meet at the pier." }],
        },
      ],
    }),
    {
      checkedAt,
      until: checkedAt + 7 * 86_400_000,
      madeBy: "made by Testbot, an AI agent",
      seen: new Map(),
      leftOff: { email: "[email left off]", number: "[number left off]" },
      zone,
    }
  );
}

const lateEvening = Date.parse("2026-11-20T19:00:00Z");
const earlyMorning = Date.parse("2026-11-21T05:00:00Z");

async function cardWords(page: StoredPage) {
  // SAFETY: drawing a card reaches only the renderer, the one port given here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one port a card uses.
  const card = await drawPageCard(stack as never, ctl, plane, page);
  return card?.words ?? "";
}

describe("a page's day, on their clock (OS-5)", () => {
  it("reads the next day in India for a page checked at 19:00 UTC (the replay's cards)", async () => {
    const page = pageAt(lateEvening, "Asia/Kolkata");
    expect(page.zone).toBe("Asia/Kolkata");
    expect(await cardWords(page)).toContain("Nov 21, 2026");
    const copy = pageCopyOf(plane);
    expect(pageHtml(page, { mode: "owner", copy })).toContain("Nov 21, 2026");
    expect(
      pagePictureUnits(page, copy)
        .map((unit) => unit.html)
        .join("")
    ).toContain("Nov 21, 2026");
  });

  it("reads the day before west of UTC, and the same day far east", async () => {
    expect(
      await cardWords(pageAt(earlyMorning, "America/Los_Angeles"))
    ).toContain("Nov 20, 2026");
    expect(await cardWords(pageAt(lateEvening, "Australia/Sydney"))).toContain(
      "Nov 21, 2026"
    );
  });

  it("reads a page kept before, with no zone, as it did, and leaves off a zone no clock knows", async () => {
    expect(await cardWords(pageAt(lateEvening))).toContain("Nov 20, 2026");
    const unknown = pageAt(lateEvening, "Mars/Olympus_Mons");
    expect(unknown.zone).toBeUndefined();
    expect(await cardWords(unknown)).toContain("Nov 20, 2026");
  });

  it("draws a page kept with no zone on the conversation's clock when it is sent", async () => {
    out.captions.length = 0;
    out.zones[0] = "Asia/Kolkata";
    await sendPage({
      // SAFETY: sending a page reaches only its renderer and the channel, the two ports given here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two ports a page uses.
      stack: stack as never,
      ctl,
      plane,
      page: pageAt(lateEvening),
      conversationId: "conversation-os5",
      conversation: { channel: "telegram", conversationId: "1" },
      market: "in",
      subjectHash: "subject-os5",
      key: "page-os5",
    });
    expect(out.captions[0]).toContain("Nov 21, 2026");
  });
});
