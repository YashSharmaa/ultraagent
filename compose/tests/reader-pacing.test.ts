/**
 * A 429 closes only the reader it answered (CO-1), through the real gate. On the store runs of
 * 2026-11-20 our server fetched a product page as its own "photo", the store answered 429, and that
 * one answer shut the person's browser out of `/cart` twice, in the words "visited a lot". Here: a
 * server read's 429 leaves the browser free; the browser's own 429 closes the browser alone, and
 * its refusal says it was the site's limit, with the minutes; our own pacing says it is ours.
 * Made-up adapters and hosts only.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import { siteRateLimits } from "@core/net/ratelimit";
import { BrowserPacedError, BrowserRefusedError } from "@core/ports/browser";
import type { BrowserPort, BrowserSession } from "@core/ports/browser";
import { defineAdapter, plannedAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AdapterFor, AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import { RateLimitedError } from "@core/ports/page-read";
import type { PageReadPort } from "@core/ports/page-read";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

const placeholders: readonly AnyAdapterDefinition[] = [
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-a", "llm") }),
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-b", "llm") }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-a", "channel"),
  }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-b", "channel"),
  }),
];

/** A store that answers our server 429 on everything, pages and pictures alike. */
function busyStoreReader() {
  const asked: string[] = [];
  const adapter = defineAdapter({
    handling: testHandling("reader-a", "page-read"),
    requiredEnv: [],
    create: (): PageReadPort => ({
      read(request) {
        asked.push(request.url);
        return Promise.reject(
          new RateLimitedError("site", "The site asked for fewer requests.")
        );
      },
      fetchPicture(request) {
        asked.push(request.url);
        return Promise.reject(
          new RateLimitedError("site", "The site asked for fewer requests.")
        );
      },
    }),
  });
  return { adapter, asked };
}

/** One navigation, as a browser's own list of them would have it. */
async function* navigations() {
  await Promise.resolve();
  yield { url: "https://x.test/", at: "2026-11-20T00:00:00Z" };
}

/** A browser whose navigations land, and come back 429 wherever `tooMany` says. */
function browserAdapter(tooMany: (url: string) => boolean) {
  const went: string[] = [];
  const session: BrowserSession = {
    id: "s1",
    createdAt: "2026-11-20T00:00:00Z",
    active: true,
    writable: false,
  };
  const port: BrowserPort = {
    capabilities: () =>
      Promise.resolve({
        liveView: "none",
        nativeAutofill: false,
        scriptsRunBesideBrowser: false,
      }),
    create: () => Promise.resolve(session),
    get: () => Promise.resolve(session),
    resize: () => Promise.resolve(session),
    destroy: () => Promise.resolve(),
    findProfileWriter: () => Promise.resolve(null),
    debugEndpoint: () => Promise.resolve("ws://local"),
    observe: () => Promise.reject(new Error("unused")),
    target: () => Promise.resolve(null),
    act: (_session, action) => {
      const url = action.type === "navigate" ? action.url : "https://x.test/";
      went.push(url);
      return Promise.resolve({
        url,
        navigated: action.type === "navigate",
        status: tooMany(url) ? 429 : 200,
      });
    },
    input: () => Promise.resolve(),
    capture: () => Promise.resolve(new Uint8Array()),
    navigations,
    control: () => Promise.resolve(),
    hold: () => Promise.resolve(),
    openLiveView: () => Promise.reject(new Error("unused")),
    exportSignIn: (_sessionId, origin) =>
      Promise.resolve({ origin, cookies: [], localStorage: [] }),
    readMedia: () => Promise.reject(new Error("unused")),
    renderCard: () => Promise.reject(new Error("unused")),
  };
  const adapter: AdapterFor<"browser"> = defineAdapter({
    handling: testHandling("browser-a", "browser", {
      features: { liveView: { note: "Relayed in memory, never recorded." } },
    }),
    create: () => port,
  });
  return { adapter, went };
}

function composed(registry: readonly AnyAdapterDefinition[]) {
  let now = testNow;
  const composition = createComposition({
    file: testPlane((input) => {
      const main = input.stacks.main;
      if (main) {
        main["page-read"] = ["reader-a"];
        main.browser = ["browser-a"];
      }
    }),
    registry: [...placeholders, ...registry],
    readEnv: () => undefined,
    refreshMs: 1000,
    production: true,
    now: () => now,
    decisionSink: () => Promise.resolve(),
    fetch,
  });
  return {
    stack: composition.stackFor("us"),
    later: (ms: number) => {
      now += ms;
    },
  };
}

function controlFor(subject: string): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: subject,
  };
}

const opening = {
  workspaceId: "w",
  persistProfile: false,
  takeoverExpected: false,
};

describe("a 429 closes only the reader it answered (CO-1)", () => {
  it("our server's 429 on a store's page leaves the person's browser free to reach the cart", async () => {
    const reader = busyStoreReader();
    const browser = browserAdapter(() => false);
    const { stack } = composed([reader.adapter, browser.adapter]);
    const ctl = controlFor("p");
    await expect(
      stack.pageRead.fetchPicture(
        {
          url: "https://store.example/products/cabin",
          maxBytes: 1024,
          maxMs: 1000,
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "page_read.rate_limited" });
    // Our server leaves the store alone now...
    await expect(
      stack.pageRead.read({ url: "https://store.example/cart" }, ctl)
    ).rejects.toMatchObject({ code: "page_read.rate_limited", by: "site" });
    expect(reader.asked).toHaveLength(1);
    // ...and the browser still goes, to the cart and on.
    const session = await stack.browser.create(opening, ctl);
    for (const path of ["/products/cabin", "/cart", "/cart"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One navigation after another.
      await stack.browser.act(
        session.id,
        { type: "navigate", url: `https://store.example${path}` },
        ctl
      );
    }
    expect(browser.went.filter((url) => url.endsWith("/cart"))).toHaveLength(2);
  });

  it("the browser's own 429 closes the site to the browser, says it was the site's limit with the minutes, and leaves our server's reads alone", async () => {
    const browser = browserAdapter((url) => url.endsWith("/cart"));
    const reader = defineAdapter({
      handling: testHandling("reader-a", "page-read"),
      requiredEnv: [],
      create: (): PageReadPort => ({
        read: (request) =>
          Promise.resolve({
            url: request.url,
            text: "A page.",
            mediaType: "text/html",
            complete: true,
          }),
        fetchPicture: () => Promise.reject(new Error("unused")),
      }),
    });
    const { stack, later } = composed([reader, browser.adapter]);
    const ctl = controlFor("p");
    const session = await stack.browser.create(opening, ctl);
    await stack.browser.act(
      session.id,
      { type: "navigate", url: "https://store.example/cart" },
      ctl
    );
    later(60_000);
    const refused = await stack.browser
      .act(
        session.id,
        { type: "navigate", url: "https://store.example/cart" },
        ctl
      )
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(refused).toBeInstanceOf(BrowserPacedError);
    expect(refused).toBeInstanceOf(BrowserRefusedError);
    expect(refused).toMatchObject({ by: "site", host: "store.example" });
    const minutesLeft = Math.ceil((siteRateLimits.backOffMs - 60_000) / 60_000);
    expect(refused instanceof Error ? refused.message : "").toContain(
      `store.example asked for fewer visits a moment ago, so the browser leaves it alone for about ${String(minutesLeft)} more minutes`
    );
    expect(refused instanceof Error ? refused.message : "").not.toContain(
      "visited a lot"
    );
    expect(browser.went).toHaveLength(1);
    // Our server's reads of the same store still go.
    await expect(
      stack.pageRead.read({ url: "https://store.example/policies" }, ctl)
    ).resolves.toMatchObject({ complete: true });
    // And the browser goes again once the while is up.
    later(siteRateLimits.backOffMs);
    await stack.browser.act(
      session.id,
      { type: "navigate", url: "https://store.example/products/cabin" },
      ctl
    );
    expect(browser.went).toHaveLength(2);
  });

  it("our own pacing of the browser says it is ours, and closes nothing", async () => {
    const browser = browserAdapter(() => false);
    const reader = busyStoreReader();
    const { stack } = composed([reader.adapter, browser.adapter]);
    const ctl = controlFor("p");
    const session = await stack.browser.create(opening, ctl);
    for (let index = 0; index < siteRateLimits.person.burst; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One navigation after another.
      await stack.browser.act(
        session.id,
        { type: "navigate", url: `https://resy.example/${String(index)}` },
        ctl
      );
    }
    const refused = await stack.browser
      .act(session.id, { type: "navigate", url: "https://resy.example/" }, ctl)
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(refused).toMatchObject({ by: "us" });
    expect(refused instanceof Error ? refused.message : "").toContain(
      "visited a lot just now"
    );
    // Someone else's browser still goes there.
    await stack.browser.act(
      session.id,
      { type: "navigate", url: "https://resy.example/" },
      controlFor("q")
    );
  });
});
