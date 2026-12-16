/**
 * What research reads share through the real gate (wave 3c plan, N3): a cache keyed on every
 * parameter and on the person, that a kill still holds back; a search that found nothing passed
 * to the next vendor; a cached page whose redirects are asked about again; and a site's rate
 * limit, with a 429 leaving the site alone. Made-up adapters and hosts only.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import type { ControlPlaneInput } from "@core/control-plane/types";
import { defineAdapter, plannedAdapter, PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import type { PageReadPort, PageReadRequest } from "@core/ports/page-read";
import type { SearchPort, SearchQuery } from "@core/ports/search";
import { siteRateLimits } from "@core/net/ratelimit";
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

function searcher(id: string, asked: SearchQuery[], hits: number) {
  return defineAdapter({
    handling: testHandling(id, "search"),
    requiredEnv: [],
    create: (): SearchPort => ({
      search(query) {
        asked.push(query);
        return Promise.resolve({
          hits: Array.from({ length: hits }, (_, index) => ({
            url: `https://${id}.example/${String(index)}`,
            title: id,
            snippet: query.text,
          })),
          latencyMs: 1,
        });
      },
    }),
  });
}

function reader(
  read: (request: PageReadRequest) => Promise<{ url: string; text: string }>
) {
  return defineAdapter({
    handling: testHandling("reader-a", "page-read"),
    requiredEnv: [],
    create: (): PageReadPort => ({
      async read(request) {
        const page = await read(request);
        return { ...page, mediaType: "text/html", complete: true };
      },
      fetchPicture: () => Promise.reject(new Error("no pictures here")),
    }),
  });
}

function composed(
  registry: readonly AnyAdapterDefinition[],
  edit?: (input: ControlPlaneInput) => void,
  readEnv: (name: string) => string | undefined = () => undefined
) {
  let now = testNow;
  const composition = createComposition({
    file: testPlane((input) => {
      const main = input.stacks.main;
      if (main) main["page-read"] = ["reader-a"];
      edit?.(input);
    }),
    registry: [...placeholders, ...registry],
    readEnv,
    refreshMs: 1000,
    production: true,
    now: () => now,
    decisionSink: () => Promise.resolve(),
    fetch,
  });
  return {
    source: composition.source,
    stack: composition.stackFor("us"),
    later: (ms: number) => {
      now += ms;
    },
  };
}

function alwaysYes() {
  return true;
}

function controlFor(subject?: string, extra: Partial<Ctl> = {}): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: subject,
    ...extra,
  };
}

describe("the research cache", () => {
  it("answers the same search for the same person, and asks again for anything different", async () => {
    const asked: SearchQuery[] = [];
    const { stack, later } = composed([
      searcher("search-a", asked, 2),
      searcher("search-b", [], 2),
    ]);
    await stack.search.search({ text: "llc fees" }, controlFor("person-a"));
    await stack.search.search({ text: "llc fees" }, controlFor("person-a"));
    expect(asked).toHaveLength(1);
    await stack.search.search(
      { text: "llc fees", freshness: "day" },
      controlFor("person-a")
    );
    await stack.search.search(
      { text: "llc fees", maxResults: 3 },
      controlFor("person-a")
    );
    await stack.search.search({ text: "llc fees" }, controlFor("person-b"));
    // Nobody to scope it to, nothing kept.
    await stack.search.search({ text: "llc fees" }, controlFor());
    await stack.search.search({ text: "llc fees" }, controlFor());
    expect(asked).toHaveLength(6);
    later(6 * 60_000);
    await stack.search.search({ text: "llc fees" }, controlFor("person-a"));
    expect(asked).toHaveLength(7);
  });

  it("holds a cached answer back once the vendor is killed, since the cache sits inside the gate", async () => {
    const asked: SearchQuery[] = [];
    let overrides = "";
    const { stack, later, source } = composed(
      [searcher("search-a", asked, 1)],
      (input) => {
        const main = input.stacks.main;
        if (main) main.search = ["search-a"];
      },
      (name) => (name === "CONTROL_PLANE_OVERRIDES" ? overrides : undefined)
    );
    await stack.search.search({ text: "q" }, controlFor("person-a"));
    overrides = '{"adapters.search-a.enabled":false}';
    later(2000);
    await source.refresh();
    await expect(
      stack.search.search({ text: "q" }, controlFor("person-a"))
    ).rejects.toThrow(/search/u);
    expect(asked).toHaveLength(1);
  });
});

describe("search provider fallback", () => {
  it("asks the next vendor when the first found nothing, and says nothing found when none did", async () => {
    const first: SearchQuery[] = [];
    const second: SearchQuery[] = [];
    const { stack } = composed([
      searcher("search-a", first, 0),
      searcher("search-b", second, 1),
    ]);
    const found = await stack.search.search({ text: "rare" }, controlFor("p"));
    expect(found.hits[0]?.title).toBe("search-b");
    expect([first.length, second.length]).toEqual([1, 1]);
    const none = composed([
      searcher("search-a", [], 0),
      searcher("search-b", [], 0),
    ]);
    expect(
      (await none.stack.search.search({ text: "rare" }, controlFor("p"))).hits
    ).toEqual([]);
  });
});

describe("a cached page", () => {
  it("asks about each redirect it took again, so it reaches nobody a hop would not", async () => {
    let reads = 0;
    const { stack } = composed([
      reader(async (request) => {
        reads += 1;
        if (request.mayFollow) {
          await request.mayFollow("https://a.example/", "https://b.example/");
        }
        return { url: "https://b.example/", text: "made up" };
      }),
    ]);
    await stack.pageRead.read(
      { url: "https://a.example/", mayFollow: alwaysYes },
      controlFor("p")
    );
    await stack.pageRead.read(
      { url: "https://a.example/", mayFollow: alwaysYes },
      controlFor("p")
    );
    expect(reads).toBe(1);
    await expect(
      stack.pageRead.read(
        { url: "https://a.example/", mayFollow: () => false },
        controlFor("p")
      )
    ).rejects.toMatchObject({ code: "page_read.redirect_stopped" });
    // A read that asks nothing at a redirect is a different read.
    await stack.pageRead.read({ url: "https://a.example/" }, controlFor("p"));
    expect(reads).toBe(2);
  });
});

describe("a site's rate limit, through the gate", () => {
  it("refuses one person's next read of a busy site, and leaves a site that said 429 alone", async () => {
    let tooMany = false;
    const { stack, later } = composed([
      reader((request) => {
        if (tooMany) {
          return Promise.reject(
            new PortError("page_read.rate_limited", "The site asked for fewer.")
          );
        }
        return Promise.resolve({ url: request.url, text: "made up" });
      }),
    ]);
    for (let index = 0; index < siteRateLimits.person.burst; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One read after another.
      await stack.pageRead.read(
        { url: `https://resy.example/${String(index)}` },
        controlFor("p")
      );
    }
    await expect(
      stack.pageRead.read(
        { url: "https://www.resy.example/next" },
        controlFor("p")
      )
    ).rejects.toMatchObject({ code: "page_read.rate_limited" });
    // Another person, another site.
    await stack.pageRead.read(
      { url: "https://resy.example/0" },
      controlFor("q")
    );
    tooMany = true;
    await expect(
      stack.pageRead.read({ url: "https://busy.example/" }, controlFor("q"))
    ).rejects.toMatchObject({ code: "page_read.rate_limited" });
    tooMany = false;
    later(1000);
    await expect(
      stack.pageRead.read(
        { url: "https://busy.example/other" },
        controlFor("r")
      )
    ).rejects.toMatchObject({ code: "page_read.rate_limited" });
    later(siteRateLimits.backOffMs);
    await stack.pageRead.read(
      { url: "https://busy.example/other" },
      controlFor("r")
    );
  });
});
