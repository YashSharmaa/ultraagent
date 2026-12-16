/**
 * The browser worker's `send_page_photo` asks for a page's own picture (decision OPA2), as
 * `show_photo` does: a news article, a biography or an encyclopedia page in front of the worker
 * gives its own declared picture, where before it gave 'not about one thing'. Made-up page.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Photo from "@agent/lib/cards/photo";
import type * as Standing from "@agent/subagents/browser-agent/lib/standing";
import type * as PageMedia from "@core/ports/page-media";
import { toolContextFor } from "@tests/helpers/tool-context";

const asked = vi.hoisted(() => ({ ownPicture: new Array<boolean>() }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/cards/photo", () => ({
  cardPriceFor: (() =>
    Promise.resolve(undefined)) satisfies typeof Photo.cardPriceFor,
  photoOfPage: ((...[, , , , , ownPicture = false]) => {
    asked.ownPicture.push(ownPicture);
    return Promise.resolve({ found: false, why: "no_picture" });
  }) satisfies typeof Photo.photoOfPage,
}));
vi.mock("@core/ports/page-media", async (original) => ({
  ...(await original<typeof PageMedia>()),
  pageMediaOf: (() => ({
    kind: "page",
    url: "https://www.example-news.test/sport/kohli-ton",
    name: "Kohli's hundred",
    images: [],
    logos: [],
  })) satisfies typeof PageMedia.pageMediaOf,
}));
vi.mock("@agent/subagents/browser-agent/lib/standing", async (original) => ({
  ...(await original<typeof Standing>()),
  standingBrowser: () =>
    Promise.resolve({
      port: { readMedia: () => Promise.resolve({}) },
      stack: {},
      ctl: {},
      page: { text: "Kohli's hundred" },
    }),
}));

const { default: sendPagePhoto } =
  await import("@agent/subagents/browser-agent/tools/send_page_photo");

describe("send_page_photo on a page about no one thing (OPA2)", () => {
  it("asks for the page's own picture, as show_photo does", async () => {
    const result = await sendPagePhoto.execute(
      { session_id: "s-1" },
      toolContextFor()
    );
    expect(asked.ownPicture).toEqual([true]);
    expect(result).toMatchObject({ sent: false });
  });
});
