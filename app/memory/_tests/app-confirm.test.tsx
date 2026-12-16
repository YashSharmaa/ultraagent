/**
 * The memory page's one script of its own runs under the page's policy (cold review E1, decision
 * RAP7): it carries the nonce the proxy drew for this answer, read from the request as the
 * framework's own scripts' is, and nothing else about it changes.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(request.headers),
}));

const { AppConfirm } = await import("../app-confirm");

describe("the memory page's own script", () => {
  it("carries this answer's nonce, so the page's policy runs it", async () => {
    request.headers = new Headers({ "x-nonce": "bm9uY2UtZm9yLWEtdGVzdA==" });
    const html = renderToStaticMarkup(await AppConfirm());
    expect(html).toMatch(
      /<script nonce="bm9uY2UtZm9yLWEtdGVzdA==">\(function\(\)\{var d=null;/u
    );
    expect(html.match(/<script/gu)).toHaveLength(1);
  });

  it("carries none where no policy asked for one", async () => {
    request.headers = new Headers();
    const html = renderToStaticMarkup(await AppConfirm());
    expect(html).toContain("<script>(function(){");
    expect(html).not.toContain("nonce");
  });
});
