/**
 * A browser reading a page in the plain reader's place (`CreateBrowser.heldBack`, the SXSY3-14 cold
 * check's H1): every request it makes, each hop of a redirect, a refresh's and a script's
 * navigation included, meets the reader's own table at the way out before it leaves, so a page that
 * sends it on to a site the table holds back (LinkedIn, a `blocked` site) never reaches it. Real
 * Chromium through the local-chromium adapter, made-up sites reached through pinned egress; each
 * site's hits are counted where they land, so a hop held back is one that never arrived.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserPort, CreateBrowser } from "@core/ports/browser";
import { isHeldBack } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath =
  chromiumForSuite("a browser held to the reader's table") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "au", signal: new AbortController().signal };

/** Every request that reached a made-up site, or LinkedIn's: its host and path. */
let hits: string[] = [];
afterEach(() => {
  hits = [];
});

const profile = "http://www.linkedin.com/in/jane-doe";
/** The reader's own table: one `blocked` site, and LinkedIn, which nothing automated reads. */
const table: NonNullable<CreateBrowser["heldBack"]> = {
  domains: { "bank-held.example": "blocked" },
  stops: [],
};

/** What each made-up page answers, by its host and path. */
const pages = new Map<string, () => Response>([
  [
    "listed.example/moved",
    () => new Response("", { status: 302, headers: { location: profile } }),
  ],
  [
    "listed.example/held-bank",
    () =>
      new Response("", {
        status: 301,
        headers: { location: "http://www.bank-held.example/fees" },
      }),
  ],
  [
    "listed.example/refresh",
    () =>
      html(
        `<meta http-equiv="refresh" content="0; url=${profile}"><p>Moving</p>`
      ),
  ],
  [
    "listed.example/script",
    () =>
      html(
        `<p>Moving</p><script>location.replace(${JSON.stringify(profile)});</script>`
      ),
  ],
  [
    "listed.example/fine",
    () =>
      new Response("", {
        status: 302,
        headers: { location: "http://www.other.example/page" },
      }),
  ],
]);

function html(body: string) {
  return new Response(`<!doctype html><html><body>${body}</body></html>`, {
    status: 200,
    headers: { "content-type": "text/html" },
  });
}

function port(): BrowserPort {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      // Only the made-up sites and LinkedIn resolve: Chromium's own background names reach nothing.
      resolve: (host) =>
        host.endsWith(".example") || host.endsWith("linkedin.com")
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no")),
      fetch: (url) => {
        const key = `${url.hostname}${url.pathname}`;
        if (url.pathname !== "/favicon.ico") hits.push(key);
        const page = pages.get(key);
        return Promise.resolve(
          page === undefined
            ? html(
                `<h1>${url.hostname}</h1><p>Jane Doe, the page's own words.</p>`
              )
            : page()
        );
      },
    },
  });
}

/** Opens `start`, reads it once if it opened, and closes: what came of it. */
async function readOnce(start: string, heldBack: CreateBrowser["heldBack"]) {
  const p = port();
  let id: string | undefined;
  try {
    const session = await p.create(
      {
        workspaceId: `held-${String(Math.random()).slice(2, 8)}`,
        persistProfile: false,
        takeoverExpected: false,
        startUrl: start,
        heldBack,
      },
      ctl
    );
    id = session.id;
    // A refresh's or a script's navigation goes after the load the open waited for.
    await new Promise((done) => setTimeout(done, 800));
    return { snapshot: await p.observe(id, ctl), error: undefined };
  } catch (error) {
    return { snapshot: undefined, error };
  } finally {
    if (id !== undefined) await p.destroy(id, ctl);
  }
}

const reachedHeld = () =>
  hits.some(
    (hit) => hit.includes("linkedin.com") || hit.includes("bank-held.example")
  );

describe.skipIf(!have)("a browser held to the reader's table (H1)", () => {
  it("never reaches LinkedIn or a blocked site through a 30x, and says the stop as that", async () => {
    for (const start of [
      "http://listed.example/moved",
      "http://listed.example/held-bank",
    ]) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- One browser at a time. */
      const read = await readOnce(start, table);
      expect(reachedHeld()).toBe(false);
      expect(isHeldBack(read.error)).toBe(true);
    }
  });

  it("never reaches LinkedIn through a refresh, and the hop is on the snapshot", async () => {
    const start = "http://listed.example/refresh";
    const read = await readOnce(start, table);
    expect(reachedHeld()).toBe(false);
    expect(hits).toContain("listed.example/refresh");
    // Asked for, and stopped at the way out: a reader puts each hop to its own rules.
    expect(read.snapshot?.hops).toEqual([start, profile]);
    expect(read.snapshot?.text ?? "").not.toContain("Jane Doe");
  });

  it("never reaches LinkedIn through a script, which sends it on as the page opens", async () => {
    const read = await readOnce("http://listed.example/script", table);
    expect(reachedHeld()).toBe(false);
    expect(hits).toContain("listed.example/script");
    // The script runs before the page has loaded, so the open itself ends as that stop.
    expect(isHeldBack(read.error)).toBe(true);
  });

  it("follows a hop to any other site, with each hop on the snapshot", async () => {
    const read = await readOnce("http://listed.example/fine", table);
    expect(read.error).toBeUndefined();
    expect(hits).toEqual(["listed.example/fine", "www.other.example/page"]);
    expect(read.snapshot?.hops).toEqual([
      "http://listed.example/fine",
      "http://www.other.example/page",
    ]);
  });

  it("without the table, as every other browser of ours, the hop goes (what H1 found)", async () => {
    await readOnce("http://listed.example/moved", undefined);
    expect(hits).toContain("www.linkedin.com/in/jane-doe");
  });
});
