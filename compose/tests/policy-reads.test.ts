/**
 * A store's policy pages are read once, and a store that says 429 is left alone (decision SH2),
 * through the real gate: four product pages of one store checked side by side read each policy
 * page once; a read already on its way is waited for, not asked again; a 429 closes the site for
 * as long as it asked, a picture's 429 too; and our own pacing is told apart from the site's word.
 * Made-up adapters and hosts only.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import { checkFinePrint, policyLinksOf } from "@core/commerce/fine-print";
import { siteRateLimits } from "@core/net/ratelimit";
import { defineAdapter, plannedAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import { RateLimitedError } from "@core/ports/page-read";
import type { PageReadPort, PageReadRequest } from "@core/ports/page-read";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";
import { seedPrompts } from "@tests/helpers/prompts";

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

const policyText =
  "Shipping is free on every order across India. Returns are accepted within 7 days of delivery. ".repeat(
    4
  );

/** A made-up store's reader: each read counted, slow enough that reads overlap. */
function store(options: { tooMany?: (url: string) => boolean } = {}) {
  const reads: string[] = [];
  const pictures: string[] = [];
  const adapter = defineAdapter({
    handling: testHandling("reader-a", "page-read"),
    requiredEnv: [],
    create: (): PageReadPort => ({
      async read(request: PageReadRequest) {
        reads.push(request.url);
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
        if (options.tooMany?.(request.url)) {
          throw new RateLimitedError(
            "site",
            "The site asked for fewer requests.",
            20 * 60_000
          );
        }
        return {
          url: request.url,
          text: policyText,
          mediaType: "text/html",
          complete: true,
        };
      },
      fetchPicture(request) {
        pictures.push(request.url);
        return Promise.reject(
          new RateLimitedError("site", "The site asked for fewer requests.")
        );
      },
    }),
  });
  return { adapter, reads, pictures };
}

function composed(adapter: AnyAdapterDefinition) {
  let now = testNow;
  const composition = createComposition({
    file: testPlane((input) => {
      const main = input.stacks.main;
      if (main) main["page-read"] = ["reader-a"];
    }),
    registry: [...placeholders, adapter],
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

const productLinks = [
  { href: "/policies/shipping-policy", text: "Shipping policy" },
  { href: "/policies/refund-policy", text: "Refund policy" },
  { href: "/pages/terms-of-service", text: "Terms of service" },
];

const productPage = (slug: string) => ({
  pageUrl: `https://cots.example/products/${slug}`,
  pageText: `${slug} cot ₹12,999\nFree shipping on every order\nAdd to cart`,
  page: "product" as const,
  links: policyLinksOf(`https://cots.example/products/${slug}`, productLinks),
});

describe("a store's policy pages are read once (SH2)", () => {
  it("four product pages of one store checked side by side read each policy page once", async () => {
    const { adapter, reads } = store();
    const { stack } = composed(adapter);
    const ctl = controlFor("p");
    const results = await Promise.all(
      ["hamilton", "malmo", "sniglar", "dream"].map(async (slug) =>
        checkFinePrint(productPage(slug), {
          read: (url) => stack.pageRead.read({ url }, ctl),
          prompts: () => seedPrompts,
          ask: () => Promise.resolve(undefined),
        })
      )
    );
    expect(results.every((result) => result?.read.length === 3)).toBe(true);
    expect(reads.toSorted()).toEqual(
      [
        "https://cots.example/pages/terms-of-service",
        "https://cots.example/policies/refund-policy",
        "https://cots.example/policies/shipping-policy",
      ].toSorted()
    );
    // And a later job of theirs, a minute on, reads them from the cache.
    await checkFinePrint(productPage("later"), {
      read: (url) => stack.pageRead.read({ url }, ctl),
      prompts: () => seedPrompts,
      ask: () => Promise.resolve(undefined),
    });
    expect(reads).toHaveLength(3);
  });

  it("a store that says 429 to the first policy page is asked nothing more, by any check or anyone", async () => {
    const { adapter, reads } = store({ tooMany: () => true });
    const { stack, later } = composed(adapter);
    const results = await Promise.all(
      ["hamilton", "malmo", "sniglar", "dream"].map(async (slug, at) =>
        checkFinePrint(productPage(slug), {
          read: (url) =>
            stack.pageRead.read({ url }, controlFor(at < 2 ? "p" : "q")),
          prompts: () => seedPrompts,
          ask: () => Promise.resolve(undefined),
        })
      )
    );
    // The same page asked at once by the same person is one request; each person's first is one
    // more at most, and nothing after the 429 goes.
    expect(reads.length).toBeLessThanOrEqual(2);
    expect(results.every((result) => result?.refused === "rate_limited")).toBe(
      true
    );
    // Left alone for as long as it asked (20 minutes), past our own five.
    later(siteRateLimits.backOffMs + 1000);
    await expect(
      stack.pageRead.read(
        { url: "https://cots.example/products/other" },
        controlFor("r")
      )
    ).rejects.toMatchObject({ code: "page_read.rate_limited", by: "site" });
    expect(reads.length).toBeLessThanOrEqual(2);
    later(20 * 60_000);
    await expect(
      stack.pageRead.read(
        { url: "https://cots.example/products/other" },
        controlFor("r")
      )
    ).rejects.toMatchObject({ code: "page_read.rate_limited" });
    expect(reads.length).toBeLessThanOrEqual(3);
  });

  it("a picture's 429 closes its host too, and nothing asks it again", async () => {
    const { adapter, pictures, reads } = store();
    const { stack } = composed(adapter);
    const ctl = controlFor("p");
    const picture = { maxBytes: 1024, maxMs: 1000 };
    await expect(
      stack.pageRead.fetchPicture(
        { url: "https://img.cots.example/a.jpg", ...picture },
        ctl
      )
    ).rejects.toMatchObject({ code: "page_read.rate_limited" });
    await expect(
      stack.pageRead.fetchPicture(
        { url: "https://img.cots.example/b.jpg", ...picture },
        ctl
      )
    ).rejects.toMatchObject({ code: "page_read.rate_limited", by: "site" });
    await expect(
      stack.pageRead.read({ url: "https://cots.example/products/x" }, ctl)
    ).rejects.toMatchObject({ by: "site" });
    expect(pictures).toHaveLength(1);
    expect(reads).toHaveLength(0);
  });

  it("our own pacing is ours, and closes nothing", async () => {
    const { adapter } = store();
    const { stack } = composed(adapter);
    const ctl = controlFor("p");
    await Promise.all(
      Array.from({ length: siteRateLimits.person.burst }, (_, index) =>
        stack.pageRead.read(
          { url: `https://cots.example/products/${String(index)}` },
          ctl
        )
      )
    );
    await expect(
      stack.pageRead.read({ url: "https://cots.example/products/next" }, ctl)
    ).rejects.toMatchObject({ code: "page_read.rate_limited", by: "us" });
    // Someone else still reads it: nothing was closed.
    await stack.pageRead.read(
      { url: "https://cots.example/products/next" },
      controlFor("q")
    );
  });
});
