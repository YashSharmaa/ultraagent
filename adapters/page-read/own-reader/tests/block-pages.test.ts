/**
 * A block page a site serves with a 200, in place of the page, is the site turning the reader away
 * (W22, ruling R9), so the chain tries its next reader and nothing lists it as read: the acceptance
 * run's tax research listed a portal's "Request Rejected" page as a source. Made-up pages of the
 * same shape as the three common ones (an F5 rejection, an Akamai denial, a Cloudflare block), on
 * a documentation address only. A real page that only mentions such words is still a page.
 */
import { describe, expect, it } from "vitest";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { createOwnReaderPort } from "../port";

const ctl: Ctl = { market: "in", signal: new AbortController().signal };

function reader(body: string) {
  const deps: AdapterDeps = {
    env: {},
    fetch: () =>
      Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        })
      ),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  };
  return createOwnReaderPort(deps);
}

const rejected = `<html><head><title>Request Rejected</title></head><body>The requested URL was rejected. Please consult with your administrator.<br><br>Your support ID is: 4471004471004471004<br><br><a href='javascript:history.back();'>[Go Back]</a></body></html>`;

const denied = `<HTML><HEAD>
<TITLE>Access Denied</TITLE>
</HEAD><BODY>
<H1>Access Denied</H1>
You don't have permission to access "http&#58;&#47;&#47;tutorial&#46;portal&#46;example&#47;" on this server.<P>
Reference&#32;&#35;18&#46;4471&#46;1763620000&#46;4471
</BODY>
</HTML>`;

const attention = `<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head><body>
<div id="cf-wrapper"><h1>Sorry, you have been blocked</h1><h2>You are unable to access portal.example</h2>
<p>This website is using a security service to protect itself from online attacks.</p>
<p>Cloudflare Ray ID: 8e4471aa4471 &bull; Your IP: Click to reveal &bull; Performance &amp; security by Cloudflare</p></div>
</body></html>`;

describe("a block page served as a page (W22)", () => {
  it("turns the reader away for an F5 rejection, an Akamai denial and a Cloudflare block", async () => {
    for (const body of [rejected, denied, attention]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
      await expect(
        reader(body).read({ url: "http://93.184.216.34/gst/lut" }, ctl)
      ).rejects.toMatchObject({
        code: "page_read.turned_away",
        retryable: true,
      });
    }
  });

  it("reads a real page that only talks about such pages", async () => {
    const article = `<html><head><title>Why a portal says Request Rejected</title></head><body><article>${"<p>Filing a letter of undertaking is done on the portal under Services, then User Services, then Furnish Letter of Undertaking. Some people see a page saying the requested URL was rejected or access denied when a browser extension interferes; clearing the cache usually helps.</p>".repeat(6)}</article></body></html>`;
    const page = await reader(article).read(
      { url: "http://93.184.216.34/help/lut" },
      ctl
    );
    expect(page.title).toBe("Why a portal says Request Rejected");
    expect(page.text).toContain("Furnish Letter of Undertaking");
  });
});
