/**
 * The picture from an article (decision PPR2): on a turn, `show_photo`'s engine sends the picture a
 * page about no one thing declares as its own (its `og:image` and the like), with the page's name
 * and site under it and the page as its button, so they see where it came from. Before, every such
 * page was "not about one product, hotel or place", and the coordinator, with no tool for it, sent
 * a bare picture address or started a code job on a machine with no network (the live run of 7
 * December 2026). A job's photo stays its pick's; a listing's declared picture is never sent; a
 * page that declares none says so. Made-up pages; the picture fetch is faked at its own module.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Pictures from "@agent/lib/cards/pictures";
import { ownPicturesOf } from "@core/cards/caption";
import { pageMediaOf, rawMediaOfMarkup } from "@core/ports/page-media";

const fetched: string[] = [];
const askedAtEachHop: unknown[] = [];
vi.mock("@agent/lib/cards/pictures", async (importOriginal) => {
  const real = await importOriginal<typeof Pictures>();
  return {
    ...real,
    fetchPicture: (async (...args) => {
      fetched.push(args[2]);
      askedAtEachHop.push(args[4]);
      return {
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: "image/jpeg",
        width: 1280,
        height: 720,
        droppedFrames: 0,
      };
    }) satisfies typeof real.fetchPicture,
  };
});

const { photoOfPage } = await import("@agent/lib/cards/photo");

const article = pageMediaOf(
  rawMediaOfMarkup(
    `<!doctype html><html><head><title>Captain picks his best XI | Example News</title>
<meta property="og:site_name" content="Example News">
<meta property="og:title" content="Captain picks his best XI">
<meta property="og:image" content="https://img.example-news.test/2026/12/xi.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"Captain picks his best XI","image":"https://img.example-news.test/2026/12/xi-ld.jpg"}</script>
</head><body><img src="https://ads.example-ads.test/banner.jpg" width="970" height="900"></body></html>`,
    "https://www.example-news.test/sport/xi-123.html"
  )
);

const listing = pageMediaOf(
  rawMediaOfMarkup(
    `<!doctype html><html><head><title>Backpacks | Example Store</title>
<meta property="og:image" content="https://img.example-store.test/banner.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"ItemList","itemListElement":[{"@type":"ListItem","position":1},{"@type":"ListItem","position":2}]}</script>
</head><body></body></html>`,
    "https://www.example-store.test/backpacks"
  )
);

const bare = pageMediaOf(
  rawMediaOfMarkup(
    `<!doctype html><html><head><title>Example Domain</title></head><body><p>Words only.</p></body></html>`,
    "https://example.test/"
  )
);

// SAFETY: the one use of the stack on these pages is the picture fetch, which is faked above.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- No browser or reader is reached.
const stack = {} as never;
const ctl = { market: "et", signal: new AbortController().signal };

describe("a page's own picture (PPR2)", () => {
  it("is what an article declares, its shared picture first, never its body's largest", () => {
    expect(article.kind).toBe("page");
    expect(ownPicturesOf(article)[0]).toBe(
      "https://img.example-news.test/2026/12/xi.jpg"
    );
    expect(ownPicturesOf(article)).not.toContain(
      "https://ads.example-ads.test/banner.jpg"
    );
  });

  it("is none for a listing, or a page that declares none", () => {
    expect(ownPicturesOf(listing)).toEqual([]);
    expect(ownPicturesOf(bare)).toEqual([]);
  });

  it("goes on a turn, with the page's name and site under it and the page as its button", async () => {
    fetched.length = 0;
    const found = await photoOfPage(
      stack,
      ctl,
      article,
      undefined,
      undefined,
      true
    );
    expect(found.found).toBe(true);
    if (!found.found) return;
    expect(fetched[0]).toBe("https://img.example-news.test/2026/12/xi.jpg");
    expect(found.photo.caption).toContain("Captain picks his best XI");
    expect(found.photo.caption).toContain("Example News");
    expect(found.photo.links).toEqual([
      {
        label: "Open on example-news.test",
        url: "https://www.example-news.test/sport/xi-123.html",
      },
    ]);
  });

  it("stays a pick's photo in a job: an article gives none there", async () => {
    expect(await photoOfPage(stack, ctl, article)).toEqual({
      found: false,
      why: "not_one_thing",
    });
  });

  it("says there is none for a page that declares none, and never sends a listing's", async () => {
    expect(
      await photoOfPage(stack, ctl, bare, undefined, undefined, true)
    ).toEqual({ found: false, why: "no_picture" });
    expect(
      await photoOfPage(stack, ctl, listing, undefined, undefined, true)
    ).toEqual({ found: false, why: "no_picture" });
  });
});

/** A page read's own question at each hop, here a no. */
const refuseEveryHop = (_from: string, _to: string) => Promise.resolve(false);

describe("a picture's redirects (PIC13)", () => {
  it("asks the page read's own question at each redirect of every picture fetched for it", async () => {
    askedAtEachHop.length = 0;
    await photoOfPage(
      stack,
      ctl,
      article,
      undefined,
      undefined,
      true,
      refuseEveryHop
    );
    expect(askedAtEachHop.length).toBeGreaterThan(0);
    expect(askedAtEachHop.every((asked) => asked === refuseEveryHop)).toBe(
      true
    );
  });

  it("hands that question to the reader, which asks it before following a hop", async () => {
    const { fetchPicture } = await vi.importActual<typeof Pictures>(
      "@agent/lib/cards/pictures"
    );
    const sent: unknown[] = [];
    const reader = {
      pageRead: {
        fetchPicture: (request: { readonly mayFollow?: unknown }) => {
          sent.push(request.mayFollow);
          return Promise.reject(new Error("refused at a hop"));
        },
      },
      media: { normalizeImage: () => Promise.reject(new Error("unused")) },
    };
    // SAFETY: the picture fetch and the drawing are all these read of the stack.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Two members, faked.
    const fake = reader as never;
    expect(
      await fetchPicture(
        fake,
        ctl,
        "https://img.example-news.test/x.jpg",
        "card",
        refuseEveryHop
      )
    ).toBe(undefined);
    expect(sent).toEqual([refuseEveryHop]);
    sent.length = 0;
    await fetchPicture(
      fake,
      ctl,
      "https://img.example-news.test/x.jpg",
      "card"
    );
    expect(sent).toEqual([undefined]);
  });
});
