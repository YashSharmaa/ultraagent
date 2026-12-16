import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { pageReadStopped, pictureFailureCodes } from "@core/ports/page-read";
import { createOwnReaderPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

function reader(answer: (url: string, init?: RequestInit) => Response) {
  const asked: { url: string; userAgent: string | null }[] = [];
  const deps: AdapterDeps = {
    env: {},
    fetch: (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      asked.push({
        url,
        userAgent: new Headers(init?.headers).get("user-agent"),
      });
      return Promise.resolve(answer(url, init));
    },
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  };
  return { port: createOwnReaderPort(deps), asked };
}

const request = (url: string, maxBytes = 1024) => ({
  url,
  maxBytes,
  maxMs: 2000,
});

describe("a picture fetched on our server", () => {
  it("comes back whole, as the site sent it, asked for under our own honest name", async () => {
    const { port, asked } = reader(
      () => new Response(png, { headers: { "content-type": "image/png" } })
    );
    const picture = await port.fetchPicture(
      request("http://93.184.216.34/a.png"),
      ctl
    );
    expect(picture).toEqual({
      url: "http://93.184.216.34/a.png",
      mediaType: "image/png",
      bytes: png,
    });
    expect(asked[0]?.userAgent).toBe(
      "Mozilla/5.0 (compatible; PageReader/1.0)"
    );
  });

  it("carries the naming page's origin alone as its referrer, and none where no page is named (OPA5)", async () => {
    const referrers: (string | null)[] = [];
    const { port } = reader((_url, init) => {
      referrers.push(new Headers(init?.headers).get("referer"));
      return new Response(png, { headers: { "content-type": "image/png" } });
    });
    await port.fetchPicture(
      {
        ...request("http://93.184.216.34/a.png"),
        page: "https://news.example/sport/xi-123.html?ref=home#top",
      },
      ctl
    );
    await port.fetchPicture(request("http://93.184.216.34/b.png"), ctl);
    await port.fetchPicture(
      { ...request("http://93.184.216.34/c.png"), page: "javascript:alert(1)" },
      ctl
    );
    expect(referrers).toEqual(["https://news.example/", null, null]);
  });

  it("is never fetched from a private address, the metadata service or a data address", async () => {
    const { port, asked } = reader(() => new Response(png));
    await Promise.all(
      [
        "http://127.0.0.1/a.png",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/a.png",
        "data:image/png;base64,AAAA",
        "file:///etc/passwd",
      ].map((url) =>
        expect(port.fetchPicture(request(url), ctl)).rejects.toMatchObject({
          code: "page_read.refused",
        })
      )
    );
    expect(asked).toEqual([]);
  });

  it("checks a redirect's address too, and refuses one that turns inward", async () => {
    const { port } = reader((url) =>
      url.endsWith("/a.png")
        ? new Response(null, {
            status: 302,
            headers: { location: "http://192.168.1.1/b.png" },
          })
        : new Response(png, { headers: { "content-type": "image/png" } })
    );
    await expect(
      port.fetchPicture(request("http://93.184.216.34/a.png"), ctl)
    ).rejects.toMatchObject({ code: "page_read.refused" });
  });

  it("refuses what is not a picture, and SVG among them", async () => {
    await Promise.all(
      ["text/html", "image/svg+xml", "application/octet-stream"].map((type) => {
        const { port } = reader(
          () => new Response("<svg/>", { headers: { "content-type": type } })
        );
        return expect(
          port.fetchPicture(request("http://93.184.216.34/a"), ctl)
        ).rejects.toMatchObject({ code: pictureFailureCodes.notPicture });
      })
    );
  });

  it("stops at the size limit and sends nothing cut short, whether the site says its size or not", async () => {
    const big = new Uint8Array(4096);
    const said = reader(
      () =>
        new Response(big, {
          headers: { "content-type": "image/jpeg", "content-length": "4096" },
        })
    );
    await expect(
      said.port.fetchPicture(request("http://93.184.216.34/a.jpg"), ctl)
    ).rejects.toBeInstanceOf(PortError);
    const unsaid = reader(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let chunk = 0; chunk < 8; chunk += 1) {
                controller.enqueue(new Uint8Array(512));
              }
              controller.close();
            },
          }),
          { headers: { "content-type": "image/jpeg" } }
        )
    );
    await expect(
      unsaid.port.fetchPicture(request("http://93.184.216.34/a.jpg"), ctl)
    ).rejects.toMatchObject({ code: pictureFailureCodes.tooLarge });
  });
});

describe("a page read with its own media", () => {
  it("carries what the page says it is for", async () => {
    const { port } = reader(
      () =>
        new Response(
          `<html><head><title>Mug</title><meta property="og:image" content="/mug.jpg">
<script type="application/ld+json">{"@type":"Product","name":"Blue mug","offers":{"price":"12.50","priceCurrency":"AUD"}}</script>
</head><body>${"words ".repeat(60)}</body></html>`,
          { headers: { "content-type": "text/html" } }
        )
    );
    const page = await port.read({ url: "http://93.184.216.34/mug" }, ctl);
    expect(page.media).toMatchObject({
      kind: "product",
      name: "Blue mug",
      price: { amount: 12.5, currency: "AUD" },
      images: ["http://93.184.216.34/mug.jpg"],
    });
  });
});

describe("a picture or a file that redirects (finding 85, A2B12)", () => {
  const redirect = (url: string) =>
    url.endsWith("/a.png") || url.endsWith("/a.pdf")
      ? new Response(null, {
          status: 302,
          headers: { location: "http://93.184.216.35/held" },
        })
      : new Response(png, { headers: { "content-type": "image/png" } });

  it("asks before each hop, and fetches nothing where the answer is no", async () => {
    const { port, asked } = reader(redirect);
    const hops: string[] = [];
    const mayFollow = (_from: string, to: string) => {
      hops.push(to);
      return false;
    };
    await expect(
      port.fetchPicture(
        { ...request("http://93.184.216.34/a.png"), mayFollow },
        ctl
      )
    ).rejects.toMatchObject({ code: pageReadStopped });
    await expect(
      port.fetchFile?.(
        { ...request("http://93.184.216.34/a.pdf"), mayFollow },
        ctl
      )
    ).rejects.toMatchObject({ code: pageReadStopped });
    expect(hops).toEqual([
      "http://93.184.216.35/held",
      "http://93.184.216.35/held",
    ]);
    expect(asked.map(({ url }) => url)).not.toContain(
      "http://93.184.216.35/held"
    );
  });
});
