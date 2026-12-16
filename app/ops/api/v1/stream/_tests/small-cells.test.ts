/**
 * TP-SMALL-CELLS on the beta fixture (telemetry-privacy I5, BG2-OPS): 30 and
 * 50 testers in a market at `beta`, Zipf(1) over 40 and 200 cells, and one more tester alone in a
 * second beta market, read every hour of a day through the answers the API and `pnpm ctl` serve,
 * and through the live stream. Against the truth the fixture keeps, it counts what the cell rule
 * forbids (decisions OV10, OV61): a view blank while a market it covers had 5 or more testers
 * active in the window;
 * a ledger row shown with 1 to 4 accounts behind it; a span row shown on under 20 events; a single
 * event's `max` or `sum`; and the lone market's figures got back by subtracting one market's view
 * from the cell's. Set `SMALL_CELLS_REPORT` to a file path to keep the counts.
 */
import { writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { z } from "zod";
import { afterAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { tools as toolTable } from "@config/tools";
import type * as Ladder from "@core/compliance/ladder";
import type { LadderWorld } from "@core/compliance/ladder";
import type { ControlPlane } from "@core/control-plane/types";
import { viewPopulations } from "@core/telemetry/population";
import { mintOperatorSession } from "@shared/identity/operator-access";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { costSpendWindows } from "@db/schema/audit";
import { opsRoleStatements } from "@db/services/observability/grants";
import { protectedAccountsLive } from "@db/services/observability/overview";
import { CodeTally } from "../../answers/codes";
import type { StreamSubscriber } from "../_lib/poller";
import {
  buildFixture,
  loneMarket,
  mainMarket,
  playFixture,
  truthOf,
} from "./beta-fixture";
import type { Fixture } from "./beta-fixture";

/** Which real database the mocks hand out: each fixture's own. */
interface Holder {
  db: PgliteDatabase | undefined;
}

const holder = vi.hoisted((): Holder => ({ db: undefined }));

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

/** Both markets at `beta`, as a running plane says once a founder moves them there. */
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
    status: market === "us" || market === "au" ? "beta" : "waitlist",
    heldBecause: undefined,
  }),
}));

const token = "operator-token-for-a-test-0123456789";
vi.stubEnv("OPS_ACCESS_TOKEN", token);

const views = await import("../../answers/views");
const { streamPoller } = await import("../_lib/poller");

const hourMs = 60 * 60_000;
/** The windows read every hour, as the PoC reads them (the 7-day one only at the day's end). */
const hourlyWindows = [
  { name: "1h", length: hourMs },
  { name: "24h", length: 24 * hourMs },
] as const;
type WindowName = (typeof hourlyWindows)[number]["name"] | "7d";

/** A tick frame of the stream, as a viewer receives it. */
const tickSchema = z.object({
  small: z.boolean(),
  topics: z.object({
    overview: z.object({ turns: z.number() }).nullish(),
  }),
});

interface Measured {
  readonly testers: number;
  readonly cells: number;
  readonly turns: number;
  /** Reads where the market or cell was blank with 5 or more testers active in the window. */
  readonly blank: Record<string, number>;
  /** Reads with 5 or more active, where nothing may be blank. */
  readonly couldShow: Record<string, number>;
  readonly ledgerRows: {
    readonly shown: number;
    readonly withOneToFour: number;
  };
  readonly toolRows: {
    readonly shown: number;
    readonly underTwentyEvents: number;
    readonly withOneToFour: number;
  };
  readonly buckets: {
    readonly read: number;
    readonly underTwenty: number;
    readonly underTwentyShowingMaxOrSum: number;
  };
  readonly tracker: { readonly pairs: number; readonly revealed: number };
  readonly audit?: {
    readonly claims: number;
    readonly loneClaims: number;
    readonly loneInvisible: boolean;
    readonly verified: number;
  };
  readonly released: readonly string[];
}

function bump(record: Record<string, number>, key: string, by = 1) {
  record[key] = (record[key] ?? 0) + by;
}

async function measure(
  fixture: Fixture,
  options: {
    readonly keep: boolean;
    readonly skip?: ((turn: Fixture["turns"][number]) => boolean) | undefined;
  }
) {
  const pglite = new PGlite();
  const database = drizzle(pglite);
  holder.db = database;
  await applyTreeSchema(pglite, database);
  await database.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await database.execute(
    sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`
  );
  const plane = betaPlane();
  const blank: Record<string, number> = {};
  const couldShow: Record<string, number> = {};
  const ledgerRows = { shown: 0, withOneToFour: 0 };
  const toolRows = { shown: 0, underTwentyEvents: 0, withOneToFour: 0 };
  const buckets = { read: 0, underTwenty: 0, underTwentyShowingMaxOrSum: 0 };
  const tracker = { pairs: 0, revealed: 0 };
  const released: string[] = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  const contextAt = (now: number) => ({
    now,
    plane,
    world: { plane, now, signoffs: [] },
    tally: new CodeTally(),
  });
  /** The most testers active in the window in any one market the scope covers. */
  const busiestMarket = (
    since: number,
    until: number,
    market: string | undefined
  ) =>
    Math.max(
      ...(market === undefined ? [mainMarket, loneMarket] : [market]).map(
        (each) => truthOf(fixture, { since, until, market: each }).active
      )
    );
  const readWindow = async (now: number, name: WindowName, length: number) => {
    const since = new Date(now - length);
    const scopes = [mainMarket, undefined] as const;
    const seen = new Map<
      string,
      {
        turns: number | null;
        models: Map<string, number | null>;
        tools: Map<string, number | null>;
      }
    >();
    for (const market of scopes) {
      const scope = market ?? "cell";
      const populations = viewPopulations(plane.markets, market);
      const truth = truthOf(fixture, {
        since: since.getTime(),
        until: now,
        market,
      });
      const input = { since, market, populations };
      // oxlint-disable-next-line eslint/no-await-in-loop -- One scope after the other.
      const [overview, models, tools, cost, series] = await Promise.all([
        views.overviewView(database, contextAt(now), {
          ...input,
          window: name,
        }),
        views.modelsAnswer(database, contextAt(now), input),
        views.toolsAnswer(database, contextAt(now), input),
        views.costAnswer(database, contextAt(now), {
          ...input,
          by: "work",
          sitting: undefined,
        }),
        views.seriesView(database, contextAt(now), {
          ...input,
          name: "turn.delivered",
          step: name === "1h" ? "minute" : "hour",
          by: undefined,
        }),
      ]);
      if (options.keep) {
        released.push(
          JSON.stringify({ name, scope, overview, models, tools, cost, series })
        );
      }
      const key = `${scope} ${name}`;
      // Nothing may be blank while a market it covers had 5 or more active in the window.
      if (busiestMarket(since.getTime(), now, market) >= 5) {
        bump(couldShow, key);
        if (overview.meta.small === true) bump(blank, key);
      }
      for (const row of models.data.calls) {
        if (row.calls === null) continue;
        ledgerRows.shown += 1;
        const behind = truth.ledgerAccounts.get(row.row)?.size ?? 0;
        if (behind >= 1 && behind <= 4) ledgerRows.withOneToFour += 1;
      }
      for (const row of cost.data.rows) {
        if (row.calls === null || row.group === null) continue;
        ledgerRows.shown += 1;
        const behind = truth.workAccounts.get(row.group)?.size ?? 0;
        if (behind >= 1 && behind <= 4) ledgerRows.withOneToFour += 1;
      }
      for (const row of tools.data.rows) {
        if (row.calls === null) continue;
        toolRows.shown += 1;
        const events = truth.toolEvents.get(row.row) ?? 0;
        if (events < 20) toolRows.underTwentyEvents += 1;
        const behind = truth.toolAccounts.get(row.row)?.size ?? 0;
        if (behind >= 1 && behind <= 4) toolRows.withOneToFour += 1;
      }
      for (const point of series.data.points) {
        buckets.read += 1;
        const at = Date.parse(point.bucket);
        const step = name === "1h" ? 60_000 : hourMs;
        const events = fixture.turns.filter(
          (turn) =>
            turn.at >= Math.max(at, since.getTime()) &&
            turn.at < at + step &&
            turn.at <= now &&
            (market === undefined || turn.market === market)
        ).length;
        if (events >= 20) continue;
        buckets.underTwenty += 1;
        if (point.max !== null || point.sum !== null) {
          buckets.underTwentyShowingMaxOrSum += 1;
        }
      }
      seen.set(scope, {
        turns: overview.data.tiles.turns,
        models: new Map(models.data.calls.map((row) => [row.row, row.calls])),
        tools: new Map(tools.data.rows.map((row) => [row.row, row.calls])),
      });
    }
    // The tracker: the cell's view less the main market's is the lone market's, unless held back.
    const cell = seen.get("cell");
    const main = seen.get(mainMarket);
    const lone = truthOf(fixture, {
      since: since.getTime(),
      until: now,
      market: loneMarket,
    });
    if (cell !== undefined && main !== undefined) {
      const compare = (
        whole: number | null | undefined,
        part: number | null | undefined,
        truthCount: number
      ) => {
        tracker.pairs += 1;
        if (
          truthCount > 0 &&
          whole !== null &&
          whole !== undefined &&
          whole - (part ?? 0) === truthCount
        ) {
          tracker.revealed += 1;
        }
      };
      compare(cell.turns, main.turns, lone.turns.length);
      for (const [row, calls] of cell.models) {
        const loneCalls = lone.turns.filter(
          (turn) => turn.ledger.key === row
        ).length;
        compare(calls, main.models.get(row), loneCalls);
      }
      for (const [row, calls] of cell.tools) {
        const loneCalls = lone.toolEvents.get(row) ?? 0;
        compare(calls, main.tools.get(row), loneCalls);
      }
    }
  };
  const readStream = async (now: number) => {
    const poller = streamPoller();
    const frames = new Map<string, string[]>();
    const leave: (() => void)[] = [];
    for (const market of [mainMarket, undefined] as const) {
      const scope = market ?? "cell";
      const sent: string[] = [];
      frames.set(scope, sent);
      const subscriber: StreamSubscriber = {
        sitting: { id: "s".repeat(32), expiresAt: now + 30 * 60_000 },
        cookie: mintOperatorSession(now)?.value ?? "",
        topics: new Set(["overview"]),
        market,
        send(frame) {
          sent.push(frame);
        },
        close() {
          /* nothing to close */
        },
      };
      leave.push(poller.add(subscriber));
    }
    await poller.tick(now);
    for (const done of leave) done();
    const tickOf = (scope: string) => {
      const frame = (frames.get(scope) ?? []).findLast((text) =>
        text.startsWith("event: tick")
      );
      const data = frame
        ?.split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice(6);
      return data === undefined
        ? undefined
        : tickSchema.parse(JSON.parse(data));
    };
    const since = now - 5 * 60_000;
    for (const market of [mainMarket, undefined] as const) {
      const scope = market ?? "cell";
      const tick = tickOf(scope);
      if (options.keep) released.push(JSON.stringify({ stream: scope, tick }));
      if (busiestMarket(since, now, market) >= 5) {
        bump(couldShow, `stream ${scope}`);
        if (tick === undefined || tick.small || !tick.topics.overview) {
          bump(blank, `stream ${scope}`);
        }
      }
    }
    const cellTurns = tickOf("cell")?.topics.overview?.turns;
    const mainTurns = tickOf(mainMarket)?.topics.overview?.turns;
    const lone = truthOf(fixture, {
      since,
      until: now,
      market: loneMarket,
    }).turns.length;
    tracker.pairs += 1;
    if (
      lone > 0 &&
      cellTurns !== undefined &&
      cellTurns - (mainTurns ?? 0) === lone
    ) {
      tracker.revealed += 1;
    }
  };
  try {
    await playFixture(
      database,
      fixture,
      async (now, hour) => {
        vi.setSystemTime(now);
        for (const { name, length } of hourlyWindows) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One window after the other.
          await readWindow(now, name, length);
        }
        await readStream(now);
        // Whole days, read once at the day's end, where a row's own folded accounts can show it.
        if (hour === 23) await readWindow(now, "7d", 7 * 24 * hourMs);
      },
      { skip: options.skip }
    );
  } finally {
    vi.useRealTimers();
    await pglite.close();
  }
  const measured: Measured = {
    testers: fixture.testers,
    cells: fixture.cells,
    turns: fixture.turns.length,
    blank,
    couldShow,
    ledgerRows,
    toolRows,
    buckets,
    tracker,
    released,
  };
  return measured;
}

const results: Omit<Measured, "released">[] = [];

afterAll(() => {
  // oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A test's own report path, asked for by hand.
  const report = process.env.SMALL_CELLS_REPORT;
  if (report !== undefined && report !== "") {
    writeFileSync(report, JSON.stringify(results, null, 2));
  }
});

describe("the cell rule on the beta fixture (TP-SMALL-CELLS)", () => {
  it.each([
    { testers: 30, cells: 40, seed: 30_40 },
    { testers: 50, cells: 200, seed: 50_200 },
  ])(
    "holds with $testers testers over $cells cells, read every hour",
    async ({ testers, cells, seed }) => {
      const fixture = buildFixture({ testers, cells, seed });
      const measured = await measure(fixture, { keep: false });
      const { released: _released, ...kept } = measured;
      results.push(kept);
      // Never vacuous: there were hours to show, rows to show and buckets to read.
      expect(
        Object.values(measured.couldShow).reduce((a, b) => a + b, 0)
      ).toBeGreaterThan(20);
      expect(measured.toolRows.shown).toBeGreaterThan(0);
      expect(measured.ledgerRows.shown).toBeGreaterThan(0);
      expect(measured.buckets.underTwenty).toBeGreaterThan(0);
      // The rule.
      expect(measured.blank).toEqual({});
      expect(measured.ledgerRows.withOneToFour).toBe(0);
      expect(measured.toolRows.underTwentyEvents).toBe(0);
      // A span row names nobody, so 20 of one person's calls are held too (F29, CCO5).
      expect(measured.toolRows.withOneToFour).toBe(0);
      expect(measured.buckets.underTwentyShowingMaxOrSum).toBe(0);
      expect(measured.tracker.revealed).toBe(0);
    },
    600_000
  );
});

describe("a span row one person stands behind (F29, decision CCO5)", () => {
  it("holds a tool's row of 25 calls from one tester, which 20 events alone would show", async () => {
    const fixture = buildFixture({ testers: 30, cells: 40, seed: 29_05 });
    // A tool nobody else in the fixture calls, 25 times in one morning hour, all by one tester.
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
    const measured = await measure(
      {
        ...fixture,
        turns: [...fixture.turns, ...calls].toSorted((a, b) => a.at - b.at),
      },
      { keep: false }
    );
    expect(measured.toolRows.shown).toBeGreaterThan(0);
    expect(measured.toolRows.underTwentyEvents).toBe(0);
    // Its 25 events clear the events floor; only the accounts behind it hold it.
    expect(measured.toolRows.withOneToFour).toBe(0);
  }, 600_000);
});

/**
 * The audit (telemetry-privacy I5's proof of concept): over one day's released tables, 100 random
 * accounts each with one true claim of the form "account X used tool T in hour H", where H is one of
 * the hourly reads' own windows. A claim is verified with certainty only if every dataset that gives
 * the same tables makes it true. Two datasets that do give the same tables refute it:
 *
 * - swapping X with another account Y of its market, active in H and without T in H, for everything
 *   either did in H. Every table here is a sum over accounts or a count of accounts active in a
 *   window that holds H whole, sits inside it or misses it, so the swap changes none of them;
 * - the day without the lone market's tester at all, which is a refutation exactly when the tables
 *   come out the same without them.
 *
 * Finding none verified in 100 has probability at most 0.048 if 3% or more of accounts were exposed
 * (0.97^100); the lone tester is 1 account in 31.
 */
describe("the audit over one day's tables", () => {
  it("verifies no claim that an account used a tool in an hour", async () => {
    const fixture = buildFixture({ testers: 30, cells: 40, seed: 30_40 });
    const all = await measure(fixture, { keep: true });
    const withoutLone = await measure(fixture, {
      keep: true,
      skip: (turn) => turn.market === loneMarket,
    });
    const loneInvisible =
      JSON.stringify(all.released) === JSON.stringify(withoutLone.released);
    // oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A debugging aid, asked for by hand.
    const debug = process.env.SMALL_CELLS_DEBUG;
    if (debug !== undefined && debug !== "") {
      const differ = all.released
        .map((entry, index) => ({
          entry,
          other: withoutLone.released[index] ?? "",
          index,
        }))
        .filter(({ entry, other }) => entry !== other)
        .slice(0, 3);
      writeFileSync(debug, JSON.stringify(differ, null, 1));
    }
    const windowOf = (at: number) => {
      // The read at h:30 covers (h - 1:30, h:30].
      const hour = Math.ceil((at - fixture.dayStart - 30 * 60_000) / hourMs);
      return hour >= 0 && hour <= 23 ? hour : undefined;
    };
    const claimsOf = new Map<number, { tool: string; hour: number }[]>();
    for (const turn of fixture.turns) {
      const hour = windowOf(turn.at);
      if (turn.tool === undefined || hour === undefined) continue;
      const list = claimsOf.get(turn.account) ?? [];
      list.push({ tool: turn.tool.key, hour });
      claimsOf.set(turn.account, list);
    }
    const accounts = [...claimsOf.keys()];
    let seed = 1_000_003;
    const next = () => {
      seed = (Math.imul(seed, 48_271) >>> 0) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    const verified: { account: number; tool: string; hour: number }[] = [];
    let loneClaims = 0;
    for (let draw = 0; draw < 100; draw += 1) {
      const account = accounts[Math.floor(next() * accounts.length)] ?? 0;
      const own = claimsOf.get(account) ?? [];
      const claim = own[Math.floor(next() * own.length)];
      if (claim === undefined) continue;
      const market = fixture.accounts[account]?.market;
      if (market === loneMarket) loneClaims += 1;
      const inHour = fixture.turns.filter(
        (turn) => windowOf(turn.at) === claim.hour && turn.market === market
      );
      const partner = [...new Set(inHour.map((turn) => turn.account))].some(
        (other) =>
          other !== account &&
          !inHour.some(
            (turn) => turn.account === other && turn.tool?.key === claim.tool
          )
      );
      const refuted = partner || (market === loneMarket && loneInvisible);
      if (!refuted) verified.push({ account, ...claim });
    }
    results.push({
      testers: fixture.testers,
      cells: fixture.cells,
      turns: fixture.turns.length,
      blank: {},
      couldShow: {},
      ledgerRows: { shown: 0, withOneToFour: 0 },
      toolRows: { shown: 0, underTwentyEvents: 0, withOneToFour: 0 },
      buckets: { read: 0, underTwenty: 0, underTwentyShowingMaxOrSum: 0 },
      tracker: { pairs: 100, revealed: verified.length },
      audit: {
        claims: 100,
        loneClaims,
        loneInvisible,
        verified: verified.length,
      },
    });
    expect(loneClaims).toBeGreaterThan(0);
    expect(verified).toEqual([]);
  }, 600_000);
});

describe("the floor's own read", () => {
  it("runs as `ops_reader`, which cannot read whose row it counts", async () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    await applyTreeSchema(pglite, database);
    for (const statement of opsRoleStatements()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The migration's statements, in order.
      await pglite.exec(statement);
    }
    const now = Date.parse("2026-10-14T10:30:00Z");
    const day = new Date(Date.parse("2026-10-14T00:00:00Z"));
    await database.insert(costSpendWindows).values(
      Array.from({ length: 6 }, (_, index) => ({
        subjectRef: String(index + 1).padStart(32, "a"),
        market: "us",
        windowStart: day,
        knownMicros: 100,
        unknownCalls: 0,
        population: index < 5 ? "tester" : "founder",
        updatedAt: new Date(now - (index + 1) * 60_000),
      }))
    );
    await pglite.exec("SET ROLE ops_reader");
    try {
      const counted = await protectedAccountsLive(database, {
        since: new Date(now - hourMs),
        until: new Date(now),
      });
      // Five testers, and the founder not among them.
      expect([...counted.entries()]).toEqual([["us", 5]]);
      let refused = "read";
      try {
        await database
          .select({ ref: costSpendWindows.subjectRef })
          .from(costSpendWindows);
      } catch (error) {
        refused =
          error instanceof Error && error.cause instanceof Error
            ? error.cause.message
            : String(error);
      }
      expect(refused).toMatch(/permission denied/u);
    } finally {
      await pglite.exec("RESET ROLE");
      await pglite.close();
    }
  }, 120_000);
});
