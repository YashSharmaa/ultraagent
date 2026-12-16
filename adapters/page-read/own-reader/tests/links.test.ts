/**
 * The links a page's own markup carries, which a research worker may open one step on by ref
 * (wave 3c plan, N1), and a 429 that leaves the site alone. Made-up pages on a documentation
 * address only.
 */
import { describe, expect, it } from "vitest";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { createOwnReaderPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

function reader(response: () => Response) {
  const deps: AdapterDeps = {
    env: {},
    fetch: () => Promise.resolve(response()),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  };
  return createOwnReaderPort(deps);
}

const html = (body: string) => () =>
  new Response(
    `<html><body>${body}<p>${"word ".repeat(60)}</p></body></html>`,
    {
      headers: { "content-type": "text/html" },
    }
  );

describe("the links a page carries", () => {
  it("are its anchors, resolved, each once, without fragments, in page order", async () => {
    const page = await reader(
      html(
        `<a href="/fees?x=1&amp;y=2">Fees <b>2026</b></a>
         <a href='https://state.example/form#top'>Form</a>
         <a href=https://state.example/form>Form again</a>
         <a href="mailto:a@example.com">Mail</a>
         <a href="javascript:steal()">Click</a>
         <script>document.write('<a href="https://hidden.example/">x</a>')</script>
         <!-- <a href="https://commented.example/">x</a> -->
         Plain text https://words.example/collect?d=1 is no link.`
      )
    ).read({ url: "http://93.184.216.34/guide/" }, ctl);
    expect(page.links).toEqual([
      { href: "http://93.184.216.34/fees?x=1&y=2", text: "Fees 2026" },
      { href: "https://state.example/form", text: "Form" },
    ]);
  });

  it("are left out of a page that is not markup", async () => {
    const page = await reader(
      () =>
        new Response(`https://a.example/ ${"word ".repeat(60)}`, {
          headers: { "content-type": "text/plain" },
        })
    ).read({ url: "http://93.184.216.34/" }, ctl);
    expect(page.links).toBeUndefined();
  });

  it("stop at two hundred", async () => {
    const anchors = Array.from(
      { length: 300 },
      (_, index) => `<a href="/p/${String(index)}">p</a>`
    ).join("");
    const page = await reader(html(anchors)).read(
      { url: "http://93.184.216.34/" },
      ctl
    );
    expect(page.links).toHaveLength(200);
  });
});

describe("a site that says too many", () => {
  it("is not tried again by the next reader", async () => {
    await expect(
      reader(() => new Response("slow down", { status: 429 })).read(
        { url: "http://93.184.216.34/" },
        ctl
      )
    ).rejects.toMatchObject({
      code: "page_read.rate_limited",
      retryable: false,
    });
  });
});
