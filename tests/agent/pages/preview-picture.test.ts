/**
 * The picture a research answer's one link preview is judged on (decision DDD7): the picture the
 * preview itself shows, the page's `og:image`, never the structured data's own image ahead of it
 * (CNX10). A product page whose structured data names a product photo and whose og:image is the
 * site's mark had the photo judged while the preview showed the mark. Made-up page.
 */
import { describe, expect, it, vi } from "vitest";
import type { Ctl } from "@core/ports/common";

// No database: nothing here reads one (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const url = "https://shop.example/p/1";
const markup = `<!doctype html><html><head>
<meta property="og:image" content="https://cdn.shop.example/og.png">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Kettle","image":"https://cdn.shop.example/kettle.jpg"}</script>
</head><body><h1>Kettle</h1></body></html>`;

/** The addresses the preview's picture was fetched from. */
const fetched = vi.hoisted((): string[] => []);

// The page's own read, from its markup by our own code; no picture is fetched for real.
vi.mock("@compose/production", async () => {
  const media = await import("@core/ports/page-media");
  return {
    productionComposition: {
      stackFor: () => ({
        pageRead: {
          read: () =>
            Promise.resolve({
              media: media.pageMediaOf(
                media.rawMediaOfMarkup(markup, "https://shop.example/p/1")
              ),
            }),
          fetchPicture: (input: { readonly url: string }) => {
            fetched.push(input.url);
            return Promise.reject(new Error("Not fetched in this test."));
          },
        },
      }),
    },
  };
});

const { productionComposition } = await import("@compose/production");
const { previewPictureOf } = await import("@agent/lib/pages/build");

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

describe("the picture a link preview is judged on (DDD7, CNX10)", () => {
  it("fetches the page's og:image, the picture the preview shows, ahead of the structured data's", async () => {
    const picture = await previewPictureOf(
      productionComposition.stackFor("us"),
      ctl,
      url,
      {
        mayRead: () => Promise.resolve(true),
        mayFollow: () => true,
      }
    );
    expect(picture).toBe("unread");
    expect(fetched).toEqual(["https://cdn.shop.example/og.png"]);
  });
});
