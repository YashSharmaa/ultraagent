/**
 * A page's own pictures and tables, and a file it links to (plan 2, harness 2.10): every picture
 * its markup shows, by the address it names, every table as rows of words, and one file fetched
 * under the same checks as a page. Made-up pages on a documentation address only.
 */
import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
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

const page = (body: string) => () =>
  new Response(
    `<html><body>${body}<p>${"word ".repeat(60)}</p></body></html>`,
    {
      headers: { "content-type": "text/html" },
    }
  );

describe("a page's pictures", () => {
  it("are every picture its markup shows, resolved, each once, with its words", async () => {
    const read = await reader(
      page(
        `<img src="/room.jpg" alt="The blue room" width="1200" height="800">
         <img src="https://cdn.example/logo.png" alt="">
         <img src="/room.jpg" alt="again">
         <img src="data:image/png;base64,AAAA">`
      )
    ).read({ url: "http://93.184.216.34/hotel/" }, ctl);
    expect(read.images).toEqual([
      {
        src: "http://93.184.216.34/room.jpg",
        alt: "The blue room",
        width: 1200,
        height: 800,
      },
      {
        src: "https://cdn.example/logo.png",
        alt: undefined,
        width: 0,
        height: 0,
      },
    ]);
  });
});

describe("a page's tables", () => {
  it("are rows of each cell's words, with the caption, and nothing from a script", async () => {
    const read = await reader(
      page(
        `<table><caption>Fees &amp; charges</caption>
           <thead><tr><th>Plan</th><th>Monthly</th></tr></thead>
           <tbody><tr><td>Basic</td><td>&#8377;199</td></tr>
           <tr><td><b>Pro</b></td><td>&#8377;499<script>x()</script></td></tr></tbody>
         </table>`
      )
    ).read({ url: "http://93.184.216.34/fees" }, ctl);
    expect(read.tables).toEqual([
      {
        caption: "Fees & charges",
        rows: [
          ["Plan", "Monthly"],
          ["Basic", "₹199"],
          ["Pro", "₹499"],
        ],
      },
    ]);
  });
});

describe("a file a page links to", () => {
  it("comes back whole, as the site sent it", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
    const file = await reader(
      () =>
        new Response(pdf, { headers: { "content-type": "application/pdf" } })
    ).fetchFile?.(
      { url: "http://93.184.216.34/menu.pdf", maxBytes: 1024, maxMs: 5000 },
      ctl
    );
    expect(file).toMatchObject({ mediaType: "application/pdf" });
    expect(Buffer.from(file?.bytes ?? [])).toEqual(Buffer.from(pdf));
  });

  it("is refused when it is a web page, too large, or behind a private address", async () => {
    const html = reader(page("x"));
    await expect(
      html.fetchFile?.(
        { url: "http://93.184.216.34/a", maxBytes: 1024, maxMs: 5000 },
        ctl
      )
    ).rejects.toBeInstanceOf(PortError);
    const big = reader(
      () =>
        new Response(new Uint8Array(4096), {
          headers: {
            "content-type": "application/pdf",
            "content-length": "4096",
          },
        })
    );
    await expect(
      big.fetchFile?.(
        { url: "http://93.184.216.34/big.pdf", maxBytes: 1024, maxMs: 5000 },
        ctl
      )
    ).rejects.toBeInstanceOf(PortError);
    await expect(
      reader(page("x")).fetchFile?.(
        { url: "http://169.254.169.254/latest", maxBytes: 1024, maxMs: 5000 },
        ctl
      )
    ).rejects.toBeInstanceOf(PortError);
  });
});
