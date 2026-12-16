/**
 * The floor over every route under `app/ops` (F29, decision DOP2): no operator view may say
 * anything about fewer accounts than the floor. Each route and page is in one of four groups below,
 * and a route nobody has placed fails the first test, so a new one cannot ship unread.
 *
 * - **Aggregates** are read twice at the same minute: once after a day of the beta fixture with 4
 *   testers in one market at `beta` and 1 in another (every market under the floor of 5), and once
 *   with every table emptied. What each answers must be the same both times. A figure, a row, a
 *   label or a bucket that came from those 5 people is a difference, whichever way it is shown.
 * - **One record** views open one account, one trace or one ledger row by its id, on the ledger
 *   and on that person's chain where there is one: what they show is a record, not a figure, and
 *   reading it is the operator's own act (decisions OV2, OV23, R11).
 * - **No figure** routes say nothing that comes from anyone's use: the door, the schema, the
 *   catalogue, the plane, an adapter's declaration.
 * - **Stream**: the live stream's ticks are read through the same answers on the beta fixture in
 *   `stream/_tests/small-cells.test.ts`, every hour of a day.
 *
 * Every person in the fixture is made up. Real SQL (PGlite with the tree's schema).
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { tools as toolTable } from "@config/tools";
import type * as Ladder from "@core/compliance/ladder";
import type { LadderWorld } from "@core/compliance/ladder";
import type { ControlPlane } from "@core/control-plane/types";
import { mintOperatorSession } from "@shared/identity/operator-access";
import { applyTreeSchema } from "@tests/helpers/living-world";
import {
  buildFixture,
  loneMarket,
  mainMarket,
  playFixture,
} from "../stream/_tests/beta-fixture";

interface Holder {
  db: PgliteDatabase | undefined;
  cookie: string | undefined;
}
const holder = vi.hoisted((): Holder => ({ db: undefined, cookie: undefined }));

function heldDatabase() {
  if (holder.db === undefined) throw new Error("No fixture database yet.");
  return holder.db;
}

vi.mock("@db", () => ({
  get db() {
    return heldDatabase();
  },
}));
vi.mock("@app/ops/_lib/pool", () => ({
  readAs: async <T>(
    _reader: string,
    read: (database: PgliteDatabase) => Promise<T>
  ) => read(heldDatabase()),
}));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "ops_session" && holder.cookie !== undefined
          ? { value: holder.cookie }
          : undefined,
    }),
}));

/** Both fixture markets at `beta`, as a running plane says once a founder moves them there. */
function betaPlane(): ControlPlane {
  const markets = { ...controlPlane.markets };
  for (const market of [mainMarket, loneMarket]) {
    const entry = markets[market];
    if (!entry) throw new Error(`The plane has no ${market} market.`);
    markets[market] = { ...entry, status: "beta" };
  }
  return { ...controlPlane, markets };
}

vi.mock("@app/_lib/running-plane", () => ({
  readRunningPlane: (now: number) =>
    Promise.resolve({
      plane: betaPlane(),
      now,
      signoffs: [],
      rejected: [],
      unreadable: false,
    }),
}));
vi.mock("@core/compliance/ladder", async (original) => ({
  ...(await original<typeof Ladder>()),
  marketStanding: (_world: LadderWorld, market: string) => ({
    status:
      market === mainMarket || market === loneMarket ? "beta" : "waitlist",
    heldBecause: undefined,
  }),
}));

const token = "operator-token-for-a-test-0123456789";
vi.stubEnv("OPS_ACCESS_TOKEN", token);

const opsRoot = join(import.meta.dirname, "..", "..", "..");

/** Every page and route under `app/ops`, as a path from it. */
function everyRoute() {
  return readdirSync(opsRoot, { recursive: true })
    .map(String)
    .filter((path) => /(?:^|\/)(?:page\.tsx|route\.ts)$/u.test(path))
    .filter((path) => !path.split("/").some((part) => part.startsWith("_")))
    .toSorted();
}

const noProps = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

/** The operator API's aggregates, each with what it is asked. */
const apiAggregates = {
  "api/v1/overview/route.ts": {
    route: await import("../overview/route"),
    query: "?window=24h",
  },
  "api/v1/series/route.ts": {
    route: await import("../series/route"),
    query: "?name=turn.delivered&window=24h&step=hour&by=market",
  },
  "api/v1/spans/series/route.ts": {
    route: await import("../spans/series/route"),
    query: "?name=tool.execute&window=24h&by=tool_name",
  },
  "api/v1/spans/breakdown/route.ts": {
    route: await import("../spans/breakdown/route"),
    query: "?name=tool.execute,subagent.run&by=tool_name,outcome&window=24h",
  },
  "api/v1/models/route.ts": {
    route: await import("../models/route"),
    query: "?window=24h",
  },
  "api/v1/tools/route.ts": {
    route: await import("../tools/route"),
    query: "?window=24h",
  },
  "api/v1/vendors/route.ts": {
    route: await import("../vendors/route"),
    query: "?window=24h",
  },
  "api/v1/cost/route.ts": {
    route: await import("../cost/route"),
    query: "?by=work&window=7d",
  },
  "api/v1/traffic/route.ts": {
    route: await import("../traffic/route"),
    query: "?window=24h",
  },
  "api/v1/resources/route.ts": {
    route: await import("../resources/route"),
    query: "?window=24h",
  },
  "api/v1/slo/route.ts": {
    route: await import("../slo/route"),
    query: "?window=24h",
  },
  "api/v1/counters/route.ts": {
    route: await import("../counters/route"),
    query: "?window=24h",
  },
  "api/v1/alerts/route.ts": {
    route: await import("../alerts/route"),
    query: "?window=7d",
  },
  "api/v1/traces/route.ts": {
    route: await import("../traces/route"),
    query: "",
  },
  "api/v1/kpis/route.ts": { route: await import("../kpis/route"), query: "" },
  "api/v1/cohorts/route.ts": {
    route: await import("../cohorts/route"),
    query: "",
  },
  "api/v1/funnels/route.ts": {
    route: await import("../funnels/route"),
    query: "?window=30d",
  },
  "api/v1/economics/route.ts": {
    route: await import("../economics/route"),
    query: "?month=2026-10&market=us",
  },
  "api/v1/accounts/route.ts": {
    route: await import("../accounts/route"),
    query: "",
  },
};

const consolePage = await import("../../../(console)/page");
const costPage = await import("../../../(console)/cost/page");
const sloPage = await import("../../../(console)/slo/page");
const dashboardPage = await import("../../../(console)/dashboard/page");
const portalPage = await import("../../../(console)/portal/page");
const tracesPage = await import("../../../(console)/traces/(search)/page");
const promptsPage = await import("../../../(console)/prompts/(list)/page");
const feedbackPage = await import("../../../(console)/feedback/page");

/** The console's pages that show figures, each rendered as an operator's browser gets it. */
const pageAggregates = {
  "(console)/page.tsx": () => consolePage.default(),
  "(console)/cost/page.tsx": () => costPage.default(noProps),
  "(console)/slo/page.tsx": () => sloPage.default(noProps),
  "(console)/dashboard/page.tsx": () => dashboardPage.default(noProps),
  "(console)/portal/page.tsx": () => portalPage.default(noProps),
  // It finds one trace from an id the operator holds, and lists the newest beside the search.
  "(console)/traces/(search)/page.tsx": () => tracesPage.default(noProps),
  // The prompt registry's artifacts, and calls per version set of the founders' own use only.
  "(console)/prompts/(list)/page.tsx": () => promptsPage.default(),
  // Notes people said yes to sending our team, tied to nobody (FBK12): its counts are of those
  // notes alone, so a day of anyone's use with none sent shows exactly what nobody's does.
  "(console)/feedback/page.tsx": () => feedbackPage.default(noProps),
} satisfies Readonly<
  Record<string, () => Promise<ReactElement> | ReactElement>
>;

/** What a span breakdown answers, as far as this test reads it. */
const breakdownAnswer = z.looseObject({
  data: z.looseObject({
    rows: z.array(
      z.looseObject({
        count: z.number().nullable(),
        dims: z.record(z.string(), z.string().nullable()),
      })
    ),
  }),
});

/** What every answer is: its data, whatever its shape. */
const answered = z.looseObject({ data: z.unknown() });

/** One record by its id, on the ledger before it is read. */
const oneRecord = {
  "api/v1/accounts/[alias]/route.ts":
    "one account's card, on that person's chain (OV23)",
  "api/v1/accounts/by-invite/route.ts":
    "one invite's tester, on their chain (OV23)",
  "api/v1/traces/[id]/route.ts": "one trace, on its person's chain (R11)",
  "(console)/traces/[id]/page.tsx": "one trace, on its person's chain (R11)",
  "(console)/audit/page.tsx": "the ledger's own rows, refs and codes only",
  "(console)/decisions/page.tsx":
    "the control plane's own decisions, by trace id",
  "(console)/rights/page.tsx":
    "each rights request and its legal clock, a duty owed to that person",
  "(console)/incidents/page.tsx":
    "incidents and their clocks, about no account",
  // The landing site's list (WLM33): each lead by reference and a masked email, never a name, so
  // a founder can invite them; a lead is someone with no account, and nothing here is a count.
  "(console)/waitlist/page.tsx":
    "each lead on the landing site's list, masked, to invite them",
};

/** Nothing here comes from anyone's use. */
const noFigure = {
  "api/v1/meta/route.ts": "the cell and its lists",
  "api/v1/schema.json/route.ts": "the answers' schemas",
  "api/v1/kpis/catalogue/route.ts": "what each KPI means",
  "(console)/markets/(list)/page.tsx":
    "the plane's markets and their obligations",
  "(console)/markets/[id]/page.tsx": "one market's obligations",
  "(console)/adapters/(list)/page.tsx": "the adapters and their declarations",
  "(console)/adapters/[id]/page.tsx": "one adapter's declaration",
  "login/page.tsx": "the door",
  "session/route.ts": "the door",
  "(console)/dashboard/live.js/route.ts": "the dashboard's script, no data",
  "(console)/prompts/[...id]/page.tsx":
    "one artifact's seed, versions and the founders' changes to it, about no account",
  // A founder's change to the prompt registry (PRG117): it shows nothing, and answers with a way
  // back to the artifact's own page.
  "(console)/prompts/change/[...id]/route.ts":
    "a founder's change to one artifact, answered with its page's address",
  // A founder's invite or removal of a lead (WLM35): it shows nothing, and answers with the
  // waitlist page's address.
  "(console)/waitlist/change/route.ts":
    "a founder's invite or removal of one lead, answered with its page's address",
};

const streamed = {
  "api/v1/stream/route.ts":
    "stream/_tests/small-cells.test.ts reads its ticks every hour",
};

function asked(path: string) {
  return new Request(`https://example.com/ops/${path}`, {
    headers: { cookie: `ops_session=${holder.cookie ?? ""}` },
  });
}

/** The answer's data, or the page's markup: what an operator would see. */
async function seen(now: number) {
  holder.cookie = mintOperatorSession(now)?.value;
  const out = new Map<string, unknown>();
  const refused: string[] = [];
  for (const [file, { route, query }] of Object.entries(apiAggregates)) {
    const path = file.replace(/\/route\.ts$/u, "");
    // oxlint-disable-next-line eslint/no-await-in-loop -- One route after the other.
    const response = await route.GET(asked(`${path}${query}`));
    if (response.status !== 200) refused.push(file);
    // oxlint-disable-next-line eslint/no-await-in-loop -- One route after the other.
    out.set(file, answered.parse(await response.json()).data);
  }
  for (const [file, render] of Object.entries(pageAggregates)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One page after the other.
    out.set(file, renderToStaticMarkup(await render()));
  }
  expect(refused).toEqual([]);
  return out;
}

afterAll(() => {
  vi.useRealTimers();
});

describe("the floor over every route under app/ops (F29, DOP2)", () => {
  it("places every page and route in one group", () => {
    const placed = new Set([
      ...Object.keys(apiAggregates),
      ...Object.keys(pageAggregates),
      ...Object.keys(oneRecord),
      ...Object.keys(noFigure),
      ...Object.keys(streamed),
    ]);
    expect(everyRoute().filter((path) => !placed.has(path))).toEqual([]);
    expect([...placed].filter((path) => !everyRoute().includes(path))).toEqual(
      []
    );
  });

  /** What every aggregate shows after a day of `testers` in the main market, and on nothing. */
  async function readBoth(testers: number, seed: number) {
    const full = new PGlite();
    const fullDatabase = drizzle(full);
    await applyTreeSchema(full, fullDatabase);
    await fullDatabase.execute(
      sql`ALTER TABLE audit_events DISABLE TRIGGER USER`
    );
    await fullDatabase.execute(
      sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`
    );
    holder.db = fullDatabase;
    const fixture = buildFixture({ testers, cells: 12, seed, rate: 3 });
    // Never vacuous: they did something, in both markets.
    expect(new Set(fixture.turns.map((turn) => turn.market))).toEqual(
      new Set([mainMarket, loneMarket])
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    let at = 0;
    let withThem = new Map<string, unknown>();
    await playFixture(fullDatabase, fixture, async (now, hour) => {
      if (hour !== 23) return;
      at = now;
      vi.setSystemTime(now);
      withThem = await seen(now);
    });
    await full.close();
    expect(withThem.size).toBe(
      Object.keys(apiAggregates).length + Object.keys(pageAggregates).length
    );
    // The same minute read again on a database of its own that nobody used.
    const empty = new PGlite();
    const emptyDatabase = drizzle(empty);
    await applyTreeSchema(empty, emptyDatabase);
    holder.db = emptyDatabase;
    vi.setSystemTime(at);
    const without = await seen(at);
    await empty.close();
    vi.useRealTimers();
    return [...withThem.keys()].filter(
      (file) =>
        JSON.stringify(withThem.get(file)) !== JSON.stringify(without.get(file))
    );
  }

  it("shows nothing from 5 people in markets under the floor, on any aggregate", async () => {
    // 4 testers in the main market and the lone one in the other: every market under 5.
    expect(await readBoth(4, 4_05)).toEqual([]);
  }, 600_000);

  it("is not blind: once a market has 6, its figures show", async () => {
    const differs = await readBoth(6, 6_05);
    expect(differs).toContain("api/v1/overview/route.ts");
    expect(differs).toContain("api/v1/models/route.ts");
    expect(differs).toContain("(console)/dashboard/page.tsx");
  }, 600_000);

  /**
   * The verifier's QA (DY5): an aggregate asked for one market under the floor, beside a market
   * over it. Holding its figures is not enough: which rows exist (the tools one tester used, the
   * hours they were busy, the model that served them, "<5" active now) is about them too. So each
   * answer must be what the same question gets from a database nobody used.
   */
  it("shows nothing of a market under the floor when a view is asked for that market alone (DY5)", async () => {
    const asks = [
      ["api/v1/overview/route.ts", ["?window=24h", "?window=1h"]],
      ["api/v1/series/route.ts", ["?name=turn.delivered&window=24h&step=hour"]],
      ["api/v1/spans/series/route.ts", ["?name=tool.execute&window=24h"]],
      [
        "api/v1/spans/breakdown/route.ts",
        ["?name=tool.execute&by=tool_name&window=24h"],
      ],
      ["api/v1/models/route.ts", ["?window=24h"]],
      ["api/v1/tools/route.ts", ["?window=24h"]],
      ["api/v1/vendors/route.ts", ["?window=24h"]],
      ["api/v1/cost/route.ts", ["?by=work&window=7d", "?by=model&window=7d"]],
      ["api/v1/traffic/route.ts", ["?window=24h"]],
      ["api/v1/slo/route.ts", ["?window=24h"]],
      ["api/v1/counters/route.ts", ["?window=24h"]],
      ["api/v1/kpis/route.ts", [""]],
      ["api/v1/cohorts/route.ts", [""]],
      ["api/v1/funnels/route.ts", ["?window=30d"]],
      ["api/v1/economics/route.ts", ["?month=2026-10"]],
    ] as const satisfies readonly (readonly [
      keyof typeof apiAggregates,
      readonly string[],
    ])[];
    async function readLone(database: PgliteDatabase, now: number) {
      holder.db = database;
      holder.cookie = mintOperatorSession(now)?.value;
      const out = new Map<string, string>();
      for (const [file, queries] of asks) {
        const { route } = apiAggregates[file];
        for (const query of queries) {
          const glue = query === "" ? "?" : "&";
          const path = `${file.replace(/\/route\.ts$/u, "")}${query}${glue}market=${loneMarket}`;
          // oxlint-disable-next-line eslint/no-await-in-loop -- One route after the other.
          const response = await route.GET(asked(path));
          expect([path, response.status]).toEqual([path, 200]);
          out.set(
            path,
            // oxlint-disable-next-line eslint/no-await-in-loop -- One route after the other.
            JSON.stringify(answered.parse(await response.json()).data)
          );
        }
      }
      return out;
    }
    const full = new PGlite();
    const fullDatabase = drizzle(full);
    await applyTreeSchema(full, fullDatabase);
    await fullDatabase.execute(
      sql`ALTER TABLE audit_events DISABLE TRIGGER USER`
    );
    await fullDatabase.execute(
      sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`
    );
    // 6 in the main market, over the floor, and the lone tester in the other.
    const fixture = buildFixture({
      testers: 6,
      cells: 12,
      seed: 6_15,
      rate: 3,
    });
    expect(fixture.turns.some((turn) => turn.market === loneMarket)).toBe(true);
    vi.useFakeTimers({ toFake: ["Date"] });
    let at = 0;
    let withThem = new Map<string, string>();
    await playFixture(fullDatabase, fixture, async (now, hour) => {
      if (hour !== 23) return;
      at = now;
      vi.setSystemTime(now);
      withThem = await readLone(fullDatabase, now);
    });
    await full.close();
    const empty = new PGlite();
    const emptyDatabase = drizzle(empty);
    await applyTreeSchema(empty, emptyDatabase);
    vi.setSystemTime(at);
    const without = await readLone(emptyDatabase, at);
    await empty.close();
    vi.useRealTimers();
    expect(withThem.size).toBeGreaterThan(15);
    expect(
      [...withThem.keys()].filter(
        (path) => withThem.get(path) !== without.get(path)
      )
    ).toEqual([]);
  }, 600_000);

  it("holds a span row one person stands behind, whatever its events (CCO5 for every breakdown)", async () => {
    const database = drizzle(new PGlite());
    await applyTreeSchema(database.$client, database);
    await database.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
    await database.execute(
      sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`
    );
    holder.db = database;
    const fixture = buildFixture({
      testers: 8,
      cells: 12,
      seed: 8_05,
      rate: 3,
    });
    // A tool nobody else calls, 25 times in one morning hour, all by one tester.
    const [tool, entry] =
      Object.entries(toolTable).filter(([name]) => !name.endsWith("*"))[45] ??
      [];
    const ledger = fixture.ledgerCells[0];
    if (tool === undefined || entry === undefined || ledger === undefined) {
      throw new Error("The fixture has no such cell.");
    }
    const lone = {
      tool,
      effectClass: entry.effectClass,
      key: `tool.execute|${tool}|${entry.effectClass}`,
    };
    expect(fixture.turns.some((turn) => turn.tool?.key === lone.key)).toBe(
      false
    );
    const calls = Array.from({ length: 25 }, (_, index) => ({
      at: fixture.dayStart + 9 * 60 * 60_000 + index * 2 * 60_000,
      account: 0,
      market: mainMarket,
      ledger,
      tool: lone,
      deliveredMs: 1200,
      failed: false,
      costMicros: 900,
    }));
    vi.useFakeTimers({ toFake: ["Date"] });
    const rows: z.infer<typeof breakdownAnswer>["data"]["rows"][number][] = [];
    await playFixture(
      database,
      {
        ...fixture,
        turns: [...fixture.turns, ...calls].toSorted((a, b) => a.at - b.at),
      },
      async (now, hour) => {
        if (hour !== 23) return;
        vi.setSystemTime(now);
        holder.cookie = mintOperatorSession(now)?.value;
        const response = await apiAggregates[
          "api/v1/spans/breakdown/route.ts"
        ].route.GET(
          asked(
            "api/v1/spans/breakdown?name=tool.execute,subagent.run&by=tool_name,effect_class&window=24h"
          )
        );
        const body = breakdownAnswer.parse(await response.json());
        rows.push(...body.data.rows);
      }
    );
    vi.useRealTimers();
    await database.$client.close();
    const row = rows.find((each) => each.dims.tool_name === tool);
    // Its row is there, and its 25 events clear the events floor; only the accounts hold it.
    expect(row).toBeDefined();
    expect(row?.count).toBeNull();
  }, 600_000);
});
