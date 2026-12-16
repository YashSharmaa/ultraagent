/**
 * Shops that turn our page reader away and let a real browser in (decisions SXSY3-1, SXSY3-2,
 * SXSY3-4, SXSY3-7), through the worker's real `web_fetch` on real SQL. An acceptance test asks for
 * the Sony WH-1000XM5's price "on Amazon India, Flipkart and Croma"; a store may answer our reader
 * 429 or turn it away, so the person would hear no price, where the page opens at once in a
 * browser. Here the stores are fakes at real-looking addresses, and nothing is contacted: the
 * reader is refused by every store, our own browser (which says it is an AI agent's) is let in by
 * one store and turned away by the others, and a store that turns our browser away too is said as
 * not read, with its link: nothing tries it again another way.
 */
import { PGlite } from "@electric-sql/pglite";
import type { SessionContext } from "eve/context";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import type * as TraceModule from "@agent/lib/messaging/trace";
import { BrowserSiteRefusedError } from "@core/ports/browser";
import type { CreateBrowser, PageSnapshot } from "@core/ports/browser";
import type { RawPageMedia } from "@core/ports/page-media";
import {
  PageStatusError,
  RateLimitedError,
  TurnedAwayError,
} from "@core/ports/page-read";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { evidenceOfTask, readTask } from "@db/services/tasks";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { seedPrompts } from "@tests/helpers/prompts";
import { toolContextFor } from "@tests/helpers/tool-context";

type SessionAuth = SessionContext["session"]["auth"];

/** The acceptance test's own words. */
const acceptanceAsk =
  "I want to buy the Sony WH-1000XM5 headphones in black. What's the price right now on Amazon India, Flipkart and Croma, which is cheapest, and is it in stock there? Links please.";
/** Two stores' product pages, and Amazon's. */
const flipkart =
  "https://www.flipkart.com/sony-wh-1000xm5-best-noise-cancelling-wireless-over-ear-headphones-8-mics-comfortable-bluetooth-wired/p/itm9ee097bc0ae76";
const croma =
  "https://www.croma.com/sony-wh-1000xm5-bluetooth-headphone-with-mic-auto-noise-cancellation-optimizer-over-ear-black-/p/262565";
const amazon = "https://www.amazon.in/Sony-WH-1000XM5/dp/B09XS7JWHH";
/** A store whose reader refusal is a legal notice, which nothing ever tries another way. */
const notice = "https://www.notice.example/sony-wh-1000xm5";
/**
 * Amazon's robot check, served as a 503 in place of its page, and a site's own 503 that is no
 * store they named (the round-2 diagnosis's y3 fold-in).
 */
const amazonRobot = "https://www.amazon.in/dp/B09XS7JWHH/robot-check";
const headphones503 = "https://www.headphones.com/pages/sale";
/**
 * Pages of the stores they named that answer with an error no robot check gives (step F's cold
 * check): a stale product link that is gone, and passing server errors.
 */
const errorPages: ReadonlyMap<string, number> = new Map([
  ["https://www.flipkart.com/sony-wh-1000xm5/p/itm-stale", 404],
  ["https://www.amazon.in/dp/B09XS7JWHH/withdrawn", 410],
  ["https://www.croma.com/sony-wh-1000xm5/p/server-error", 500],
  ["https://www.flipkart.com/sony-wh-1000xm5/p/bad-gateway", 502],
  ["https://www.croma.com/sony-wh-1000xm5/p/gateway-timeout", 504],
]);
/**
 * Sites step y3's cold check found taken for stores they named, which are none (SXSY3-9): the
 * acceptance test's search's site named for the product and the maker's own page, scenario 06's
 * vendor, a news page they pasted and a forum they asked about; and a store's policy page a
 * research job reads.
 */
const headphones = "https://www.headphones.com/products/sony-wh-1000xm5";
const sony =
  "https://www.sony.co.in/electronics/headband-headphones/wh-1000xm5";
const granola = "https://www.granola.ai/pricing";
const nytimes =
  "https://www.nytimes.com/2026/11/26/technology/ai-shopping-agents.html";
const reddit = "https://www.reddit.com/r/headphones/comments/xm5/review/";
const flipkartReturns = "https://www.flipkart.com/pages/returnpolicy";
/** Pages the reader reads as any page is read. */
const readable = new Map([
  [
    sony,
    "Sony WH-1000XM5 Wireless Noise Cancelling Headphones. Industry-leading noise cancellation.",
  ],
  [granola, "Granola pricing. Business: $14 per seat a month."],
  [
    flipkartReturns,
    "Returns policy. Most items can be returned within 7 days of delivery.",
  ],
]);
/** Scenario 06's own words: a research ask that names products and apps, and no store. */
const scenario06 =
  "I need a proper deep dive, not a quick answer: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Cover current pricing per seat, what each does with our recordings and transcripts (retention, and whether they train on our data), and integrations with Google Calendar, Slack and HubSpot. Give me sources and a clear recommendation. Take the time you need and tell me when you're done.";

type MetricLabels = Parameters<typeof TraceModule.traceMetric>[2];

const state = vi.hoisted(() => {
  const browsers: { url: string; shop: CreateBrowser["shop"]; id: string }[] =
    [];
  const closed: string[] = [];
  const metrics: { name: string; labels: MetricLabels }[] = [];
  return { browsers, closed, metrics };
});

vi.mock("@agent/lib/research/relevance", () => ({
  relevantResults: <T>(_auth: SessionAuth, results: readonly T[]) =>
    Promise.resolve({ results, leftOut: 0 }),
  relevantText: (_auth: SessionAuth, text: string) =>
    Promise.resolve({ text, leftOut: 0 }),
}));
vi.mock("@agent/lib/commerce/fine-print/check", () => ({
  checkStorePage: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<typeof ScreenModule>()),
  boundaryOn: () => Promise.resolve(false),
  screenedRead: (...[, text]: Parameters<typeof ScreenModule.screenedRead>) =>
    Promise.resolve({ text, status: "clean", note: undefined }),
}));
vi.mock("@agent/lib/messaging/trace", async (original) => ({
  ...(await original<typeof TraceModule>()),
  traceMetric: (
    ...[name, , labels]: Parameters<typeof TraceModule.traceMetric>
  ) => {
    state.metrics.push({ name, labels });
  },
}));
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string | undefined;
      readonly taskId?: string | undefined;
      readonly market: string;
    }) =>
      seedRegistry.forTurn(turn.turnKey ?? turn.taskId, {
        market: turn.market,
      }),
  };
});

/** What a store's own page says, as a browser shows it. */
const shown = (url: string, title: string, text: string): PageSnapshot => ({
  url,
  title,
  text,
  lines: text,
  whole: true,
  elements: [{ ref: "e1", role: "button", name: "Add to cart" }],
  signals: {
    captcha: false,
    twoFactor: false,
    login: false,
    blocked: false,
    legalNotice: false,
    canvas: false,
  },
  fingerprint: "f",
});

/** A store's firewall, as a browser it turned away shows it. */
const denied = (url: string): PageSnapshot => ({
  ...shown(
    url,
    "Access Denied",
    "Access Denied You don't have permission to access this page on this server."
  ),
  elements: [],
  signals: {
    captcha: false,
    twoFactor: false,
    login: false,
    blocked: true,
    legalNotice: false,
    canvas: false,
  },
});

/** Each store, as our own browser meets it: Flipkart lets it in, every other store turns it away. */
function snapshotOf(url: string): PageSnapshot {
  if (url === flipkart) {
    return shown(
      url,
      "SONY WH-1000XM5 Bluetooth Headset (Black)",
      "SONY WH-1000XM5 Bluetooth Headset (Black) ₹24,989 In stock Delivery by 29 Nov Sold by SVPeripherals"
    );
  }
  return denied(url);
}

/** Another of Croma's pages, whose connection drops for our own browser (IX1). */
const cromaSilver = "https://www.croma.com/sony-wh-1000xm5-silver/p/262566";

/** Flipkart's own markup prices it, as its page's structured data does. */
const flipkartMedia: RawPageMedia = {
  url: flipkart,
  title: "SONY WH-1000XM5 Bluetooth Headset (Black)",
  meta: [],
  jsonLd: [
    JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Product",
      name: "SONY WH-1000XM5 Bluetooth Headset (Black)",
      image: "https://rukminim2.flixcart.example/xm5.jpeg",
      offers: { "@type": "Offer", price: "24989", priceCurrency: "INR" },
    }),
  ],
  images: [],
  links: [],
};

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        pageRead: {
          // The reader, refused by every store, and reading any other page.
          read: ({ url }: { readonly url: string }) => {
            const text = readable.get(url);
            if (text !== undefined) {
              return Promise.resolve({
                url,
                title: text.split(".")[0],
                text,
                mediaType: "text/html",
                complete: true,
              });
            }
            // As the reader throws a site's own error answer, with its status (SXSF-8).
            const status =
              url === amazonRobot || url === headphones503
                ? 503
                : errorPages.get(url);
            if (status !== undefined) {
              return Promise.reject(
                new PageStatusError(
                  status,
                  `The page answered ${String(status)}.`,
                  { retryable: true }
                )
              );
            }
            return Promise.reject(
              url === flipkart
                ? new RateLimitedError(
                    "site",
                    "The site asked for fewer requests."
                  )
                : new TurnedAwayError(
                    url === notice
                      ? "The site turned the reader away (451)."
                      : "The site turned the reader away (403).",
                    url === notice
                  )
            );
          },
        },
        search: {
          search: () =>
            Promise.resolve({
              hits: [
                flipkart,
                croma,
                amazon,
                notice,
                cromaSilver,
                headphones,
                sony,
                granola,
                nytimes,
                reddit,
                flipkartReturns,
                amazonRobot,
                headphones503,
                ...errorPages.keys(),
              ].map((url) => ({
                url,
                title: "Sony WH-1000XM5",
                snippet: "Wireless noise cancelling headphones",
              })),
              latencyMs: 1,
            }),
        },
        browser: {
          create: (request: CreateBrowser) => {
            const id = `own-${String(state.browsers.length)}`;
            state.browsers.push({
              url: request.startUrl ?? "",
              shop: request.shop,
              id,
            });
            if (request.startUrl === cromaSilver) {
              return Promise.reject(
                new BrowserSiteRefusedError("www.croma.com")
              );
            }
            return Promise.resolve({
              id,
              createdAt: "2026-11-27T00:00:00Z",
              active: true,
              writable: false,
            });
          },
          observe: (id: string) => {
            const opened = state.browsers.find((one) => one.id === id);
            return Promise.resolve(snapshotOf(opened?.url ?? ""));
          },
          readMedia: (id: string) => {
            const opened = state.browsers.find((one) => one.id === id);
            return opened?.url === flipkart
              ? Promise.resolve(flipkartMedia)
              : Promise.reject(new Error("reading pictures is not supported"));
          },
          destroy: (id: string) => {
            state.closed.push(id);
            return Promise.resolve();
          },
        },
      },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
      routing: { market: "in" },
    }),
}));

const { default: webFetch } = await import("@agent/tools/web_fetch");
const { default: webSearch } = await import("@agent/tools/web_search");

const client = new PGlite();
const database = drizzle(client);
const shoppingId = "00000000-0000-4000-8000-0000000000e3";
const researchId = "00000000-0000-4000-8000-0000000000e4";
/** Research jobs whose words name sites that are no stores, and one that names two (SXSY3-9). */
const research06Id = "00000000-0000-4000-8000-0000000000e5";
const pastedId = "00000000-0000-4000-8000-0000000000e6";
const redditId = "00000000-0000-4000-8000-0000000000e7";
const policiesId = "00000000-0000-4000-8000-0000000000e8";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "person-web-fetch-shops",
    market: "in",
    method: "channel_sender",
    syntheticEmail: "person-web-fetch-shops@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-web-fetch-shops",
    userId: identity.userId,
    market: "in",
  });
  const row = (
    id: string,
    kind: "shopping" | "research",
    request: string,
    typed: readonly string[] = []
  ) => ({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "in",
    channel: "simulator" as const,
    subjectHash: "h",
    originTurnKey: `turn-${kind}`,
    kind,
    status: "running" as const,
    label: "Sony WH-1000XM5 prices",
    request,
    assignment: request,
    grantedTools: ["web_fetch", "web_search"],
    readOnly: kind === "research",
    tainted: false,
    stepLimit: 14,
    deadlineAt: new Date(Date.now() + 60 * 60_000),
    budgetMicros: 400_000,
    traceId: "0".repeat(32),
    vouchedHosts: [...typed],
  });
  await database.insert(backgroundTasks).values([
    row(shoppingId, "shopping", acceptanceAsk),
    // A research job about something else: a store page it reads is no store they named.
    row(researchId, "research", "how do noise cancelling headphones work"),
    row(research06Id, "research", scenario06),
    row(pastedId, "research", `Can you summarise this for me? ${nytimes}`, [
      "www.nytimes.com",
    ]),
    row(
      redditId,
      "research",
      "What does Reddit say about the Sony WH-1000XM5?"
    ),
    row(
      policiesId,
      "research",
      "How do Croma's and Flipkart's return policies compare?"
    ),
  ]);
});

beforeEach(async () => {
  state.browsers.length = 0;
  state.closed.length = 0;
  state.metrics.length = 0;
  // Every job's search starts again, so a job searched by two cases lists its pages to both.
  await database
    .update(backgroundTasks)
    .set({ readableAddresses: [] })
    .where(
      inArray(backgroundTasks.id, [
        shoppingId,
        researchId,
        research06Id,
        pastedId,
        redditId,
        policiesId,
      ])
    );
});

afterAll(async () => {
  await client.close();
});

async function workerContext(taskId: string, callId: string) {
  const row = await readTask(database, taskId);
  if (!row) throw new Error("No task.");
  const auth: SessionAuth = { current: taskWorkerAuth(row), initiator: null };
  return toolContextFor({ auth, callId });
}

/** The refs the job's own search listed for each store's page. */
async function refsOf(taskId: string) {
  const found = await webSearch.execute(
    { query: "Sony WH-1000XM5 price" },
    await workerContext(taskId, `search-${taskId}`)
  );
  if (!("results" in found)) throw new Error("Nothing was found.");
  const results = z
    .array(z.object({ ref: z.string(), url: z.string() }))
    .parse(found.results);
  const refOf = (url: string) =>
    results.find((result) => result.url === url)?.ref ?? "";
  return refOf;
}

const readSchema = z.looseObject({
  evidence_id: z.string().optional(),
  url: z.string().optional(),
  text: z.string().optional(),
  unavailable: z.boolean().optional(),
  message: z.string().optional(),
  named_store: z.string().optional(),
});

describe("a shop that turns our reader away (SXSY3-1, SXSY3-2)", () => {
  it("reads Flipkart's page in our own browser after its 429 to the reader, with its price kept for progress", async () => {
    const refOf = await refsOf(shoppingId);
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: refOf(flipkart) },
        await workerContext(shoppingId, "fetch-flipkart")
      )
    );
    // Before: { unavailable: true, message: "That site asked us to slow down, ..." }, no price.
    expect(page.unavailable).toBeUndefined();
    expect(page.text).toContain("₹24,989");
    expect(page.evidence_id).toMatch(/^e/u);
    // One browser of ours, from India's way out where the file names one, and closed again.
    expect(state.browsers).toEqual([
      { url: flipkart, shop: { country: "IN" }, id: "own-0" },
    ]);
    expect(state.closed).toEqual(["own-0"]);
    // They named Flipkart: its worker is told to give its price in their answer (SXSY3-4).
    expect(page.named_store).toBe(seedPrompts.text("note/store.named").text);
    const evidence = await evidenceOfTask(database, shoppingId);
    expect(evidence.filter(({ kind }) => kind === "refused")).toEqual([]);
    expect(evidence.find(({ kind }) => kind === "page")?.url).toBe(flipkart);
    // What its markup prices it at, kept for the job's progress line (SXSY3-7).
    const price = evidence.find(({ kind }) => kind === "price");
    expect(price?.url).toBe(flipkart);
    expect(JSON.parse(price?.text ?? "{}")).toEqual({
      amount: 24_989,
      currency: "INR",
    });
    expect(state.metrics).toContainEqual({
      name: "shop.page_read",
      labels: { market: "in", kind: "own", outcome: "read" },
    });
  });

  it("says Croma's page is not read once our own browser is turned away too, and opens nothing else", async () => {
    const refOf = await refsOf(shoppingId);
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: refOf(croma) },
        await workerContext(shoppingId, "fetch-croma")
      )
    );
    expect(page.unavailable).toBe(true);
    expect(page.text).toBeUndefined();
    expect(page.message).toBe(seedPrompts.text("note/store.turned-away").text);
    // One browser, ours, from India's way out, closed again: no second try of any kind.
    expect(state.browsers.map(({ shop, id }) => ({ shop, id }))).toEqual([
      { shop: { country: "IN" }, id: "own-0" },
    ]);
    expect(state.closed).toEqual(["own-0"]);
    expect(state.metrics).toContainEqual({
      name: "shop.page_read",
      labels: { market: "in", kind: "own", outcome: "refused" },
    });
    expect(
      state.metrics.filter(
        ({ name, labels }) =>
          name === "shop.page_read" && labels?.kind !== "own"
      )
    ).toEqual([]);
    expect(await refusalsFor(shoppingId, croma)).toEqual([
      { site: "croma.com", why: "turned_away" },
    ]);
  });

  it("says Amazon's page is refused in the registry's words once our own browser is turned away", async () => {
    const refOf = await refsOf(shoppingId);
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: refOf(amazon) },
        await workerContext(shoppingId, "fetch-amazon")
      )
    );
    expect(page.unavailable).toBe(true);
    expect(page.message).toBe(seedPrompts.text("note/store.turned-away").text);
    expect(state.browsers.map(({ id }) => id)).toEqual(["own-0"]);
    const refused = (await evidenceOfTask(database, shoppingId)).filter(
      ({ kind }) => kind === "refused"
    );
    const records = refused.map(({ text }) =>
      z.object({ site: z.string(), why: z.string() }).parse(JSON.parse(text))
    );
    expect(records).toContainEqual({ site: "amazon.in", why: "turned_away" });
  });

  it("says a page whose connection drops for our own browser is not read, and tries it no other way (IX1)", async () => {
    const refOf = await refsOf(shoppingId);
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: refOf(cromaSilver) },
        await workerContext(shoppingId, "fetch-croma-silver")
      )
    );
    expect(page.unavailable).toBe(true);
    expect(page.message).toBe(seedPrompts.text("note/store.turned-away").text);
    expect(state.browsers.map(({ id }) => id)).toEqual(["own-0"]);
    // Ours never opened, so nothing is closed.
    expect(state.closed).toEqual([]);
  });

  it("tries nothing after a legal notice", async () => {
    const refOf = await refsOf(shoppingId);
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: refOf(notice) },
        await workerContext(shoppingId, "fetch-notice")
      )
    );
    expect(page.unavailable).toBe(true);
    expect(state.browsers).toEqual([]);
  });

  // SXSY3-14 (6 December): any job's page the reader was turned away from opens once more in our
  // own browser; it was none here before.
  it("opens only our own browser, once, for a job's page that is neither a shop's job nor a store they named", async () => {
    const refOf = await refsOf(researchId);
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: refOf(croma) },
        await workerContext(researchId, "fetch-research")
      )
    );
    expect(page.unavailable).toBe(true);
    expect(state.browsers).toEqual([
      { url: croma, shop: undefined, id: "own-0" },
    ]);
    // A research worker is told to read the same question elsewhere, never of a store's price
    // (DDD8): the founder's deep dive got the shop's words on a help page, and stopped reading.
    expect(page.message).toBe(
      seedPrompts.text("note/research.turned-away").text
    );
    expect(page.message).not.toMatch(/store|price/iu);
  });
});

describe("only a shop is a store they named, and only a shopping job's worker prices one (SXSY3-9 to SXSY3-11)", () => {
  it("opens our own browser once for a page of a shopping job whose site is no store they named (the acceptance test's headphones.com)", async () => {
    const refOf = await refsOf(shoppingId);
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: refOf(headphones) },
        await workerContext(shoppingId, "fetch-headphones")
      )
    );
    expect(page.unavailable).toBe(true);
    // Ours, as any page of a shopping job, and nothing after it.
    expect(state.browsers.map(({ id }) => id)).toEqual(["own-0"]);
    expect(state.closed).toEqual(["own-0"]);
  });

  it("tells a shopping job's worker nothing of a store for a page of a site they did not name as one (the acceptance test's sony.co.in)", async () => {
    const refOf = await refsOf(shoppingId);
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: refOf(sony) },
        await workerContext(shoppingId, "fetch-sony")
      )
    );
    expect(page.text).toContain("Industry-leading noise cancellation");
    // Before: "They named this store. Give what this page shows ..., its price and whether it is
    // in stock", for the maker's own page.
    expect(page.named_store).toBeUndefined();
    expect(state.browsers).toEqual([]);
  });

  it("tells no research worker to price a page, whether their words name its site or a shop (scenario 06)", async () => {
    const vendor = readSchema.parse(
      await webFetch.execute(
        { ref: (await refsOf(research06Id))(granola) },
        await workerContext(research06Id, "fetch-granola")
      )
    );
    expect(vendor.text).toContain("$14 per seat");
    // Before: every research worker that read granola.ai, otter.ai, fireflies.ai, slack.com,
    // hubspot.com or google.com was told to give the page's price as a row of report_options.
    expect(vendor.named_store).toBeUndefined();
    // A shop they named, read on a research job: its words are for the shopping card alone.
    const policy = readSchema.parse(
      await webFetch.execute(
        { ref: (await refsOf(policiesId))(flipkartReturns) },
        await workerContext(policiesId, "fetch-flipkart-returns")
      )
    );
    expect(policy.text).toContain("within 7 days");
    expect(policy.named_store).toBeUndefined();
  });

  // SXSY3-14 (6 December): ours once each, as any job's page is.
  it("opens only our own browser, once, for a page they pasted, or a site they asked about, that is no shop", async () => {
    const pages = await Promise.all(
      (
        [
          [pastedId, nytimes],
          [redditId, reddit],
        ] as const
      ).map(async ([taskId, url]) =>
        readSchema.parse(
          await webFetch.execute(
            { ref: (await refsOf(taskId))(url) },
            await workerContext(taskId, `fetch-${taskId}`)
          )
        )
      )
    );
    expect(pages.map(({ unavailable }) => unavailable)).toEqual([true, true]);
    expect(
      state.browsers
        .map(({ url, shop }) => ({ url, shop }))
        .toSorted((a, b) => a.url.localeCompare(b.url))
    ).toEqual([
      { url: nytimes, shop: undefined },
      { url: reddit, shop: undefined },
    ]);
  });

  it("reads a shop they named on a research job in our own browser alone", async () => {
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: (await refsOf(policiesId))(croma) },
        await workerContext(policiesId, "fetch-croma-policies")
      )
    );
    expect(page.unavailable).toBe(true);
    expect(state.browsers.map(({ shop, id }) => ({ shop, id }))).toEqual([
      { shop: { country: "IN" }, id: "own-0" },
    ]);
  });
});

/** The job's refusals recorded for one page, by the link said beside it. */
async function refusalsFor(taskId: string, link: string) {
  return (await evidenceOfTask(database, taskId))
    .filter(({ kind, url }) => kind === "refused" && url === link)
    .map(({ text }) =>
      z.object({ site: z.string(), why: z.string() }).parse(JSON.parse(text))
    );
}

/**
 * The round-2 diagnosis's y3 fold-in (decision SXSF-8): a store they named that answers with its
 * own error in place of the page, as Amazon's robot check answers 503, refused the reader, and is
 * recorded to be said with its link like any refusal (SH4). It left no record before. Any other
 * site's error answer is a page that could not be read.
 */
describe("a store they named that answers with something other than its page (SXSF-8)", () => {
  it("records Amazon's 503 as the store refusing the reader, and tells the worker so in the registry's words", async () => {
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: (await refsOf(shoppingId))(amazonRobot) },
        await workerContext(shoppingId, "fetch-amazon-503")
      )
    );
    expect(page.unavailable).toBe(true);
    expect(page.message).toBe(seedPrompts.text("note/store.turned-away").text);
    expect(await refusalsFor(shoppingId, amazonRobot)).toEqual([
      { site: "amazon.in", why: "turned_away" },
    ]);
    // An error answer is no refusal a browser is sent to read past (SXSY3-1).
    expect(state.browsers).toEqual([]);
  });

  it("says only that the page could not be read for a site that is no store they named", async () => {
    const page = readSchema.parse(
      await webFetch.execute(
        { ref: (await refsOf(shoppingId))(headphones503) },
        await workerContext(shoppingId, "fetch-headphones-503")
      )
    );
    expect(page.unavailable).toBe(true);
    expect(page.message).toBe("That page could not be read.");
    expect(await refusalsFor(shoppingId, headphones503)).toEqual([]);
  });

  // Step F's cold check (SXSF-18): every error answer of a named store was taken for a refusal, so
  // one stale product link or one passing server error dropped that store for the whole job, the
  // worker told the store would not let us read it and the person that we couldn't get into it.
  it("says a named store's gone page or passing server error could not be read, and records no refusal", async () => {
    const refs = await refsOf(shoppingId);
    /* oxlint-disable eslint/no-await-in-loop -- One page after another, as a worker reads them. */
    for (const [link, status] of errorPages) {
      const page = readSchema.parse(
        await webFetch.execute(
          { ref: refs(link) },
          await workerContext(shoppingId, `fetch-${String(status)}`)
        )
      );
      expect(page.unavailable).toBe(true);
      expect(page.message).toBe("That page could not be read.");
      expect(await refusalsFor(shoppingId, link)).toEqual([]);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(state.browsers).toEqual([]);
  });
});
