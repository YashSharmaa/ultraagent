/**
 * The founders' dashboard (BG2-OPS), rendered with what it really reads, on
 * real SQL through the operator API's own answers. At `beta` with 3 testers active, every figure
 * about them says "too few"; at `internal` the founders' own figures show, each rate with its
 * exact interval; a speed target the counts cannot settle reads "undecided", never as met; a word
 * planted under a code never reaches the page; and the page, which reads itself again every 30
 * seconds with scripts off, writes one ledger row a minute. Its Live panel follows the operator
 * API's 5-second stream (F43, decision OPS3-1): the page's one script, run against the real poller,
 * shows a turn that lands within 5 seconds of it.
 *
 * With `DASHBOARD_PHONE` set to a folder and Chrome on this machine, the same page, built with the
 * app's own stylesheet, is opened in real Chromium at a phone's width in light and dark: nothing
 * may run off the side, every panel must be there, and a picture of each goes in that folder.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import type * as Ladder from "@core/compliance/ladder";
import type { LadderWorld } from "@core/compliance/ladder";
import type { ControlPlane, MarketStatus } from "@core/control-plane/types";
import { costDaily } from "@db/schema/costs";
import {
  auditEvents,
  costLedger,
  costSpendWindows,
  telemetryPoints,
  telemetrySpans,
} from "@db/schema/audit";
import { opsAlertEvents } from "@db/schema/alerts";
import { kpiDaily } from "@db/schema/kpis";
import { lastFoldableDay } from "@db/services/kpi-fold";
import { sloCountsHour } from "@db/schema/telemetry";
import { mintOperatorSession } from "@shared/identity/operator-access";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { z } from "zod";

const pglite = new PGlite();
const testDb = drizzle(pglite);

/** What the mocks read: the sitting's cookie and where `us` stands. */
interface Wiring {
  cookie?: string | undefined;
  standing: MarketStatus;
}

const wiring = vi.hoisted((): Wiring => ({ standing: "internal" }));

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "ops_session" && wiring.cookie !== undefined
          ? { value: wiring.cookie }
          : undefined,
    }),
}));
vi.mock("@app/ops/_lib/pool", () => ({
  readAs: async <T,>(
    _reader: string,
    read: (database: typeof testDb) => Promise<T>
  ) => read(testDb),
}));
vi.mock("@app/_lib/running-plane", () => ({
  readRunningPlane: (now: number) => {
    const us = controlPlane.markets.us;
    if (!us) throw new Error("The plane has no us market.");
    const plane: ControlPlane = {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        us: { ...us, status: wiring.standing },
      },
    };
    return Promise.resolve({
      plane,
      now,
      signoffs: [],
      rejected: [],
      unreadable: false,
    });
  },
}));
vi.mock("@core/compliance/ladder", async (original) => ({
  ...(await original<typeof Ladder>()),
  marketStanding: (_world: LadderWorld, market: string) => ({
    status: market === "us" ? wiring.standing : "waitlist",
    heldBecause: undefined,
  }),
}));

const { default: DashboardPage } = await import("../dashboard/page");
const StreamRoute = await import("@app/ops/api/v1/stream/route");
const LiveScript = await import("../dashboard/live.js/route");
const { default: CostPage } = await import("../cost/page");
const { default: SloPage } = await import("../slo/page");

const token = "operator-token-for-a-test-0123456789";
const planted = "PLANTEDONEWORD";
const now = Date.now();
const traceId = "d".repeat(32);

async function rendered(query: Record<string, string> = {}) {
  const page = await DashboardPage({
    params: Promise.resolve({}),
    searchParams: Promise.resolve(query),
  });
  return renderToStaticMarkup(page);
}

/** What a page shows as its own words. */
function readable(html: string) {
  return html.replaceAll(/<[^>]+>/gu, " ").replaceAll(/\s+/gu, " ");
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
  const at = new Date(now - 10 * 60_000);
  const hour = new Date(
    Math.floor((now - 30 * 60_000) / 3_600_000) * 3_600_000
  );
  // The founders' own turns: 24 replies with a tool each, one of them failed.
  await testDb.insert(telemetrySpans).values(
    Array.from(
      { length: 24 },
      (_, index): (typeof telemetrySpans.$inferInsert)[] => [
        {
          traceId,
          spanId: (index * 2 + 1).toString(16).padStart(16, "0"),
          name: "turn",
          startedAt: at,
          durationMs: 1500,
          outcome: index === 0 ? "failed" : "ok",
          attributes: { market: "us", population: "founder" },
        },
        {
          traceId,
          spanId: (index * 2 + 2).toString(16).padStart(16, "0"),
          name: "tool.execute",
          startedAt: at,
          durationMs: 300,
          outcome: "ok",
          attributes: {
            market: "us",
            population: "founder",
            tool_name: index === 1 ? planted : "web_search",
            effect_class: "read",
          },
        },
      ]
    ).flat()
  );
  await testDb.insert(telemetryPoints).values([
    {
      name: "turn.tools",
      value: 2,
      labels: {
        market: "us",
        population: "founder",
        kind: "calls",
        route: "coordinator",
      },
      at,
    },
    {
      name: "result.send",
      value: 1,
      labels: { market: "us", population: "founder", outcome: planted },
      at,
    },
  ]);
  await testDb.insert(costLedger).values({
    at,
    traceId,
    subjectRef: "ab".repeat(16),
    market: "us",
    port: "llm",
    adapter: "openai",
    kind: "model",
    model: "gpt-6-luna",
    route: "reply",
    attempt: "first",
    work: "turn.reply",
    population: "founder",
    inputTokens: 1000,
    outputTokens: 100,
    costMicros: 2500,
  });
  // 30 of 50 replies under 2 s in one hour: a median the counts cannot settle either way.
  await testDb.insert(sloCountsHour).values({
    bucket: hour,
    objective: "tool_free_reply",
    market: "us",
    population: "founder",
    good: 30,
    total: 50,
  });
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  wiring.cookie = mintOperatorSession(Date.now())?.value;
  wiring.standing = "internal";
});

const panels = [
  "Now",
  "Speed",
  "Models",
  "Tools",
  "Counters",
  "Resources",
  "Cost per person and margins",
  "Alerts",
  "Company and customer numbers",
];

describe("the dashboard", () => {
  it("shows every panel, the founders' own figures with their intervals, and no planted word", async () => {
    const html = await rendered({ window: "1h" });
    const text = readable(html);
    for (const panel of panels) expect(html).toContain(`>${panel}<`);
    // 1 of 24 turns failed: shown with its exact interval, never a bare 4%.
    expect(text).toMatch(/4\.2% \(0\.1% to 21%, n 24\)/u);
    expect(text).toContain("web_search");
    expect(text).toContain("turn.tools");
    expect(html).not.toContain(planted);
    // With scripts off the page reads itself again; with them on, one same-origin file reads the
    // stream, and nothing is inline.
    expect(html).toMatch(
      /<noscript><meta (?=[^>]*http-equiv="refresh")(?=[^>]*content="30")[^>]*\/?><\/noscript>/u
    );
    expect([...html.matchAll(/<script\b[^>]*>/gu)].map(([tag]) => tag)).toEqual(
      ['<script defer="" src="/ops/dashboard/live.js">']
    );
    expect(html).toContain(
      '<script defer="" src="/ops/dashboard/live.js"></script>'
    );
  });

  it("says undecided where the counts cannot settle a target, and never that it was met", async () => {
    const html = await rendered({ window: "24h" });
    const row = html.slice(html.indexOf("tool_free_reply"));
    const cell = row.slice(0, row.indexOf("</tr>"));
    expect(readable(cell)).toContain("undecided");
    expect(readable(cell)).toMatch(/60% \(45% to 74%, n 50\)/u);
    expect(cell).not.toContain("certified");
    expect(cell).not.toMatch(/\bmet\b/u);
  });

  it("holds back every figure about 3 testers at beta, as too few and never 0", async () => {
    wiring.standing = "beta";
    await testDb.insert(costSpendWindows).values(
      Array.from({ length: 3 }, (_, index) => ({
        subjectRef: `tester-${String(index)}`,
        market: "us",
        windowStart: new Date(Math.floor(now / 86_400_000) * 86_400_000),
        knownMicros: 100,
        unknownCalls: 0,
        population: "tester",
        updatedAt: new Date(now - 60_000),
      }))
    );
    try {
      const html = await rendered({ window: "1h", market: "us" });
      const text = readable(html);
      expect(text).toContain(
        "Fewer than 5 testers and public were active in this window"
      );
      expect(text).toContain("too few");
      // Who is here now is a count of testers alone, and under 5 it says only that.
      expect(text).toContain("People here now under 5");
      expect(text).not.toMatch(/n 24\)/u);
      expect(html).not.toContain(planted);
    } finally {
      await testDb
        .delete(costSpendWindows)
        .where(eq(costSpendWindows.population, "tester"));
    }
  });

  // 2026-11-30: 30 days held 256 alert events and the panel said 200, the length of its capped list.
  it("counts every alert event in 30 days, past the 200 it lists", async () => {
    await testDb.insert(opsAlertEvents).values(
      Array.from({ length: 205 }, (_, index) => ({
        rule: "AL13",
        scope: "cell",
        kind: "fired" as const,
        severity: "ticket" as const,
        at: new Date(now - (index + 1) * 60_000),
      }))
    );
    try {
      const text = readable(await rendered({ window: "24h" }));
      expect(text).toContain("205 alert events in 30 days.");
    } finally {
      await testDb.delete(opsAlertEvents);
    }
  });

  // 2026-11-30: with only the founders served, every company figure read "too few" to them, and
  // the panel did not say which days the fold covers. Where only they and their testers
  // are, nobody is hidden from them (OV10); at beta the floor holds (DY5).
  it("shows the founders their own company numbers where only they are served, and says which days are folded", async () => {
    const dayOf = (back: number) =>
      new Date(now - back * 86_400_000).toISOString().slice(0, 10);
    await testDb.insert(kpiDaily).values([
      {
        day: dayOf(2),
        market: "us",
        population: "founder",
        peopleDau: 2,
        peopleWau: 2,
        peopleMau28: 2,
        accountsDau: 2,
        sessions: 3,
        engagedSessions: 2,
        turns: 9,
        valueEvents: 4,
      },
    ]);
    try {
      const internal = readable(await rendered({ window: "24h" }));
      const panel = internal.slice(
        internal.indexOf("Company and customer numbers")
      );
      expect(panel).toContain(`Folded through ${lastFoldableDay(now)}`);
      expect(panel).toContain(`Latest day shown: ${dayOf(2)}`);
      expect(panel).toMatch(/People that day 2\b/u);
      expect(panel).toMatch(/Value events 4\b/u);
      // The same day at beta holds its 2 people back, and the panel says it is folded but held.
      wiring.standing = "beta";
      const beta = readable(await rendered({ window: "24h" }));
      const held = beta.slice(beta.indexOf("Company and customer numbers"));
      expect(held).toContain(`Folded through ${lastFoldableDay(now)}`);
      expect(held).not.toContain(`Latest day shown: ${dayOf(2)}`);
      expect(held).not.toMatch(/People that day 2\b/u);
    } finally {
      await testDb.delete(kpiDaily);
    }
  });

  it("writes one ledger row a minute however often it reads itself again", async () => {
    await testDb.delete(auditEvents);
    await rendered();
    await rendered();
    const rows = await testDb
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.reasonCode, "ops.dashboard"));
    expect(rows).toHaveLength(1);
  });

  it("shows a turn in the Live panel within 5 seconds of it, from the stream (F43)", async () => {
    globalThis.opsStreamPoller = undefined;
    const html = await rendered({ window: "1h" });
    const stream = /data-live-stream="([^"]+)"/u.exec(html)?.[1];
    expect(stream).toBe("/ops/api/v1/stream?topics=overview");
    // The page's own figures, each a place the script writes into, as a browser would hold them.
    const shown = new Map(
      [...html.matchAll(/data-live="([\w-]+)">([^<]*)</gu)].map(
        ([, name, text]) => [name ?? "", { textContent: text ?? "" }]
      )
    );
    expect(shown.get("turns")?.textContent).toBe("waiting");
    const state = { value: "waiting" };
    const root = {
      getAttribute: (name: string) =>
        name === "data-live-stream" ? stream : null,
      setAttribute: (name: string, value: string) => {
        if (name === "data-live-state") state.value = value;
      },
      querySelectorAll: (selector: string) => {
        const element = shown.get(
          /^\[data-live="([\w-]+)"\]$/u.exec(selector)?.[1] ?? ""
        );
        return element ? [element] : [];
      },
    };
    const listeners = new Map<string, (event: { data: string }) => void>();
    const opened: string[] = [];
    class FakeEventSource {
      constructor(url: string) {
        opened.push(url);
      }
      addEventListener(
        name: string,
        listener: (event: { data: string }) => void
      ) {
        listeners.set(name, listener);
      }
      close() {
        opened.length = 0;
      }
    }
    runInNewContext(
      // What the route serves, run as a browser runs the file.
      await LiveScript.GET().text(),
      {
        document: {
          querySelector: (selector: string) =>
            selector === "[data-live-stream]" ? root : null,
        },
        EventSource: FakeEventSource,
        window: {
          EventSource: FakeEventSource,
          location: { reload: () => undefined },
        },
      }
    );
    expect(opened).toEqual([stream]);
    // The stream itself: the API's own route, on its real 5-second clock, with this sitting's
    // cookie, each frame it sends handed to the script as its EventSource would.
    const response = await StreamRoute.GET(
      new Request(`https://example.com${stream ?? ""}`, {
        headers: { cookie: `ops_session=${wiring.cookie ?? ""}` },
      })
    );
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The stream has no body.");
    const ticks: number[] = [];
    const pump = (async () => {
      const decoder = new TextDecoder();
      let held = "";
      for (;;) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- A stream is read a chunk at a time.
        const { done, value } = await reader.read();
        if (done) return;
        held += decoder.decode(value, { stream: true });
        let end = held.indexOf("\n\n");
        while (end !== -1) {
          const frame = held.slice(0, end);
          held = held.slice(end + 2);
          end = held.indexOf("\n\n");
          const event = /^event: (\w+)$/mu.exec(frame)?.[1];
          const data = /^data: (.*)$/mu.exec(frame)?.[1];
          if (event === undefined || data === undefined) continue;
          if (event === "tick") ticks.push(Date.now());
          listeners.get(event)?.({ data });
        }
      }
    })();
    const leave = async () => {
      await reader.cancel();
      await pump;
    };
    const spanId = "f".repeat(16);
    try {
      await new Promise((settle) => {
        setTimeout(settle, 1000);
      });
      // A founder's turn lands: the next tick is at most 5 seconds away.
      const landed = Date.now();
      await testDb.insert(telemetrySpans).values({
        traceId: "e".repeat(32),
        spanId,
        name: "turn",
        startedAt: new Date(landed),
        durationMs: 900,
        outcome: "ok",
        attributes: { market: "us", population: "founder" },
      });
      const deadline = landed + 7000;
      while (shown.get("turns")?.textContent !== "1" && Date.now() < deadline) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- A poll checks, then waits, then checks again.
        await new Promise((settle) => {
          setTimeout(settle, 25);
        });
      }
      expect(shown.get("turns")?.textContent).toBe("1");
      expect(Date.now() - landed).toBeLessThan(5000);
      expect(ticks.length).toBeGreaterThan(0);
      expect(state.value).toBe("live");
      expect(shown.get("scope")?.textContent).toBe("every market");
      expect(shown.get("at")?.textContent).toMatch(/^\d{2}:\d{2}:\d{2} UTC$/u);
      for (const [, element] of shown)
        expect(element.textContent).not.toBe("waiting");
    } finally {
      await leave();
      await testDb
        .delete(telemetrySpans)
        .where(eq(telemetrySpans.spanId, spanId));
    }
  }, 15_000);

  it("answers a market nobody is served in with not found, before it reads anything", async () => {
    await expect(rendered({ market: "zz" })).rejects.toThrow(/404|NOT_FOUND/u);
  });
});

// The cost and service-level pages (F29, decision OPS3-7) -------------------------------------

describe("the cost and service-level pages hold the API's floor", () => {
  it("say too few for 3 testers at beta, where they once showed each one's spend and speed", async () => {
    wiring.standing = "beta";
    const hour = new Date(
      Math.floor((now - 30 * 60_000) / 3_600_000) * 3_600_000
    );
    await testDb.insert(costSpendWindows).values(
      Array.from({ length: 3 }, (_, index) => ({
        subjectRef: `tester-${String(index)}`,
        market: "us",
        windowStart: new Date(Math.floor(now / 86_400_000) * 86_400_000),
        knownMicros: 100,
        unknownCalls: 0,
        population: "tester",
        updatedAt: new Date(now - 60_000),
      }))
    );
    const daily = (population: string, knownMicros: number) => ({
      day: new Date(now).toISOString().slice(0, 10),
      market: "us",
      population,
      work: "turn.reply",
      port: "llm",
      adapter: "openai",
      kind: "model",
      model: "none",
      route: "reply",
      attempt: "first",
      knownMicros,
      calls: 7,
      inputTokens: 777,
      outputTokens: 77,
    });
    await testDb.insert(costDaily).values(daily("tester", 98_765));
    await testDb.insert(sloCountsHour).values({
      bucket: hour,
      objective: "tool_free_reply",
      market: "us",
      population: "tester",
      good: 3,
      total: 40,
    });
    try {
      const cost = readable(
        renderToStaticMarkup(
          await CostPage({
            params: Promise.resolve({}),
            searchParams: Promise.resolve({ by: "market", market: "us" }),
          })
        )
      );
      // Asked for alone, a market under the floor shows no row at all, as on a database nobody
      // used, and the page says why (decision DY5). Before DY5 its row showed, every figure held
      // back; the row itself said those 3 were active in the window.
      const costRow = cost.slice(
        cost.indexOf("Tokens out") + "Tokens out".length
      );
      expect(costRow).toMatch(
        /^ Nothing to show: fewer than 5 testers and public in this window\. /u
      );
      expect(costRow).not.toMatch(/too few too few/u);
      // The testers' own spend and tokens, which the page read straight from the sums before.
      expect(cost).not.toMatch(/0\.0988|98,?765|777/u);
      const slo = renderToStaticMarkup(
        await SloPage({
          params: Promise.resolve({}),
          searchParams: Promise.resolve({ market: "us" }),
        })
      );
      const row = slo.slice(slo.indexOf("Tool-free reply"));
      const cell = readable(row.slice(0, row.indexOf("</tr>")));
      expect(cell).toContain("no data");
      expect(cell).toContain("too few");
      expect(cell).not.toMatch(/undecided|certified|missed|\b40\b/u);
    } finally {
      await testDb
        .delete(costSpendWindows)
        .where(eq(costSpendWindows.population, "tester"));
      await testDb.delete(costDaily).where(eq(costDaily.population, "tester"));
      await testDb
        .delete(sloCountsHour)
        .where(eq(sloCountsHour.population, "tester"));
    }
  });

  it("show the founders' own figures at internal, where nobody needs hiding", async () => {
    await testDb.insert(costDaily).values({
      day: new Date(now).toISOString().slice(0, 10),
      market: "us",
      population: "founder",
      work: "turn.reply",
      port: "llm",
      adapter: "openai",
      kind: "model",
      model: "none",
      route: "reply",
      attempt: "first",
      knownMicros: 2500,
      calls: 1,
    });
    const cost = readable(
      renderToStaticMarkup(
        await CostPage({
          params: Promise.resolve({}),
          searchParams: Promise.resolve({ by: "market" }),
        })
      )
    );
    try {
      const costRow = cost.slice(
        cost.indexOf("Tokens out") + "Tokens out".length
      );
      expect(costRow).toMatch(/^ us \$0\.0025 1 0 /u);
    } finally {
      await testDb.delete(costDaily).where(eq(costDaily.population, "founder"));
    }
  });
});

// The page at a phone's width, in real Chromium -----------------------------------------------

const chromeAt = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => existsSync(path));
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- An opt-in check's own folder, asked for by hand.
const phoneFolder = process.env.DASHBOARD_PHONE;
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- Its debugging port, in the run's own range.
const phonePort = Number(process.env.DASHBOARD_PHONE_PORT ?? "64706");

/** What postcss gives back: the stylesheet it built. */
const builtSchema = z.object({ css: z.string() });

/** A postcss plugin, as postcss takes it, and nothing this file looks inside. */
interface PostcssPlugin {
  readonly postcssPlugin?: string | undefined;
}

/** postcss and Tailwind's plugin for it, as the build loads them. */
type Processor = (plugins: readonly PostcssPlugin[]) => {
  process: (
    css: string,
    options: { from: string }
  ) => PromiseLike<z.input<typeof builtSchema>>;
};
type PluginFactory = () => PostcssPlugin;

/** The app's own stylesheet, built as `next build` builds it. */
async function appStylesheet() {
  const requireHere = createRequire(import.meta.url);
  const tailwindAt = requireHere.resolve("@tailwindcss/postcss");
  const requireThere = createRequire(tailwindAt);
  const postcss = z
    .custom<Processor>((value) => value instanceof Function)
    .parse(requireThere("postcss"));
  const tailwind = z
    .custom<PluginFactory>((value) => value instanceof Function)
    .parse(requireHere("@tailwindcss/postcss"));
  const from = resolve("app/globals.css");
  const built = await postcss([tailwind()]).process(
    readFileSync(from, "utf8"),
    {
      from,
    }
  );
  return builtSchema.parse(built).css;
}

/** What the page measured of itself in the browser. */
const measuredSchema = z.object({
  inner: z.number(),
  scrollWidth: z.number(),
  wide: z.array(z.string()),
  panels: z.array(z.string()),
  theme: z.string().nullish(),
  background: z.string().nullable(),
  text: z.string().nullable(),
});
const evaluated = z.object({ result: z.object({ value: measuredSchema }) });

async function chromeAtPhoneWidth(
  folder: string,
  pages: Readonly<Record<string, string>>
): Promise<Record<string, z.output<typeof measuredSchema>>> {
  if (chromeAt === undefined) throw new Error("No Chrome on this machine.");
  const profile = join(folder, "chrome-profile");
  mkdirSync(profile, { recursive: true });
  const chrome = spawn(
    chromeAt,
    [
      "--headless=new",
      `--remote-debugging-port=${String(phonePort)}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--allow-file-access-from-files",
      "about:blank",
    ],
    { stdio: "ignore" }
  );
  const origin = `http://localhost:${String(phonePort)}`;
  try {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Waiting for Chrome, one try at a time.
      const ready = await fetch(`${origin}/json/version`).then(
        (answer) => answer.ok,
        () => false
      );
      if (ready) break;
      // oxlint-disable-next-line eslint/no-await-in-loop -- Waiting for Chrome, one try at a time.
      await new Promise((done) => {
        setTimeout(done, 200);
      });
    }
    const opened = z
      .object({ webSocketDebuggerUrl: z.string() })
      .parse(
        await (
          await fetch(`${origin}/json/new?about:blank`, { method: "PUT" })
        ).json()
      );
    const socket = new WebSocket(opened.webSocketDebuggerUrl);
    await new Promise((done) => {
      socket.addEventListener("open", done);
    });
    let nextId = 1;
    const answerSchema = z.object({
      id: z.number().optional(),
      result: z.unknown().optional(),
    });
    type Answer = z.output<typeof answerSchema>;
    const waiting = new Map<number, (answer: Answer) => void>();
    socket.addEventListener("message", (event) => {
      const answer = answerSchema.parse(JSON.parse(String(event.data)));
      if (answer.id !== undefined) waiting.get(answer.id)?.(answer);
    });
    const command = (
      method: string,
      params: Readonly<Record<string, string | number | boolean>> = {}
    ) =>
      new Promise<Answer["result"]>((done) => {
        const id = nextId;
        nextId += 1;
        waiting.set(id, (answer) => {
          done(answer.result);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    await command("Page.enable");
    await command("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    const seen: Record<string, z.output<typeof measuredSchema>> = {};
    for (const [name, file] of Object.entries(pages)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page after the other in one tab.
      await command("Page.navigate", { url: pathToFileURL(file).toString() });
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page after the other in one tab.
      await new Promise((done) => {
        setTimeout(done, 1500);
      });
      const measured = evaluated.parse(
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after the other in one tab.
        await command("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
          const inner = window.innerWidth;
          // Inside a strip that scrolls on its own (the section links, a wide table), past the edge
          // is where the rest of the strip is. Anywhere else it would run off the page.
          const scrolls = (element) => {
            for (let up = element.parentElement; up; up = up.parentElement) {
              const overflow = getComputedStyle(up).overflowX;
              if (overflow === "auto" || overflow === "scroll") return true;
            }
            return false;
          };
          const wide = [...document.querySelectorAll("body *")].filter((element) => {
            const box = element.getBoundingClientRect();
            return box.width > 0 && box.right > inner + 1 && !scrolls(element);
          }).slice(0, 10).map((element) => element.tagName + " " + String(element.className).slice(0, 60));
          const root = document.querySelector("[data-theme]");
          return {
            inner,
            scrollWidth: document.documentElement.scrollWidth,
            wide,
            panels: [...document.querySelectorAll("section[id] [data-slot=card-title]")].map((title) => title.textContent),
            theme: root?.getAttribute("data-theme"),
            background: root ? getComputedStyle(root).backgroundColor : null,
            text: root ? getComputedStyle(root).color : null,
          };
        })()`,
        })
      );
      const shot = z.object({ data: z.string() }).parse(
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after the other in one tab.
        await command("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: true,
        })
      );
      writeFileSync(
        join(folder, `dashboard-${name}.png`),
        Buffer.from(shot.data, "base64")
      );
      seen[name] = measured.result.value;
    }
    socket.close();
    return seen;
  } finally {
    chrome.kill("SIGKILL");
  }
}

describe("the dashboard at a phone's width, in real Chromium", () => {
  it.runIf(
    phoneFolder !== undefined && phoneFolder !== "" && chromeAt !== undefined
  )(
    "fits 390 pixels in light and dark, with every panel there",
    async () => {
      const folder = resolve(phoneFolder ?? "");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "app.css"), await appStylesheet());
      const files: Record<string, string> = {};
      for (const theme of ["light", "dark"] as const) {
        // The static copy reads itself again on no timer: the check opens it once.
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each theme's page in turn.
        const html = (await rendered({ window: "24h", theme })).replace(
          /<meta (?=[^>]*http-equiv="refresh")[^>]*>/u,
          ""
        );
        const file = join(folder, `dashboard-${theme}.html`);
        writeFileSync(
          file,
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="app.css"></head><body>${html}</body></html>`
        );
        files[theme] = file;
      }
      const seen = await chromeAtPhoneWidth(folder, files);
      writeFileSync(
        join(folder, "dashboard-phone.json"),
        JSON.stringify(seen, null, 2)
      );
      for (const theme of ["light", "dark"]) {
        const page = seen[theme];
        expect(page?.inner).toBe(390);
        expect(page?.scrollWidth).toBeLessThanOrEqual(390);
        expect(page?.wide).toEqual([]);
        expect(page?.panels).toEqual(panels);
        expect(page?.theme).toBe(theme);
      }
      expect(seen.light?.background).not.toBe(seen.dark?.background);
    },
    180_000
  );
});
