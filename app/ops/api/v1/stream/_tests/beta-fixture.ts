/**
 * The beta fixture (TP-SMALL-CELLS, telemetry-privacy I5's proof of concept): testers in one market
 * standing at `beta`, and a lone tester in a second, taking turns as a Poisson process over two UTC
 * days. Each turn's model call lands in one of M ledger cells and its tool call in one of M tool
 * cells, both by Zipf(1). It runs on real SQL through the real writers (`recordCost`) and the real
 * nightly fold, which runs at :17 every hour as the schedule does, and it keeps the truth beside the
 * database, so a test can say who stood behind every figure an answer showed. Seeded, so a run
 * comes out the same every time.
 */
import { tools } from "@config/tools";
import { telemetryPoints, telemetrySpans } from "@db/schema/audit";
import { usageDays } from "@db/schema/usage";
import { recordCost } from "@db/services/cost";
import { runKpiFold } from "@db/services/kpi-fold";
import { foldSplitAccounts } from "@db/services/split-accounts";
import { spendWindowStart } from "@core/telemetry/spend";
import type { AuditDatabase } from "@db/services/audit/ledger";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";

const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;

/** The second beta market's one tester: a cell nobody may see alone, or by subtraction. */
export const loneMarket = "au";
export const mainMarket = "us";
const adapter = "openai";
const model = "gpt-6-luna";

const routes = [
  "reply",
  "coordinator",
  "deep",
  "memory",
  "triage",
  "vision",
  "judge",
  "compaction",
  "browserWorker",
  "transcribe",
] as const;
const attempts = ["first", "sentinel", "rerun", "retry"] as const;
const works = [
  "turn.reply",
  "turn.coordinator",
  "turn.triage",
  "turn.vision",
  "decide.message",
  "job.research",
  "job.shopping",
  "job.browser",
  "routine",
  "monitor",
  "proactive",
  "memory",
  "compaction",
  "judge",
  "onboarding",
] as const;

interface LedgerCell {
  readonly route: string;
  readonly attempt: string;
  readonly work: string;
  /** As `/models` keys the row: adapter, model, route, attempt and work. */
  readonly key: string;
}

interface ToolCell {
  readonly tool: string;
  readonly effectClass: string;
  /** As `/tools` keys the row: the span's name, the tool and its effect class. */
  readonly key: string;
}

export interface Turn {
  readonly at: number;
  readonly account: number;
  readonly market: string;
  readonly ledger: LedgerCell;
  readonly tool: ToolCell | undefined;
  readonly deliveredMs: number;
  readonly failed: boolean;
  readonly costMicros: number;
}

export interface Fixture {
  readonly testers: number;
  readonly cells: number;
  /** The day the reads happen on, `YYYY-MM-DD`. The day before has turns too, folded on time. */
  readonly day: string;
  readonly dayStart: number;
  /** Every account: the main market's testers, then the lone one. */
  readonly accounts: readonly {
    readonly index: number;
    readonly market: string;
    readonly subjectRef: string;
    readonly personRef: string;
  }[];
  readonly turns: readonly Turn[];
  readonly ledgerCells: readonly LedgerCell[];
  readonly toolCells: readonly ToolCell[];
}

/** mulberry32: small, seeded and enough for a fixture. */
function randomFrom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Zipf(1) over n items: the cumulative weights, for drawing an index. */
function zipf(n: number) {
  const weights = Array.from({ length: n }, (_, index) => 1 / (index + 1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let running = 0;
  return weights.map((weight) => {
    running += weight / total;
    return running;
  });
}

function draw(cumulative: readonly number[], random: () => number) {
  const u = random();
  const index = cumulative.findIndex((edge) => u <= edge);
  return index === -1 ? cumulative.length - 1 : index;
}

function poisson(mean: number, random: () => number) {
  const limit = Math.exp(-mean);
  let count = 0;
  let product = random();
  while (product > limit) {
    count += 1;
    product *= random();
  }
  return count;
}

function hex(value: number, prefix: string) {
  return `${prefix}${value.toString(16).padStart(32 - prefix.length, "0")}`;
}

export function buildFixture(options: {
  readonly testers: number;
  readonly cells: number;
  readonly seed: number;
  /** Turns per tester per hour. */
  readonly rate?: number;
  readonly day?: string;
}): Fixture {
  const random = randomFrom(options.seed);
  const day = options.day ?? "2026-10-14";
  const dayStart = Date.parse(`${day}T00:00:00Z`);
  const ledgerCells: LedgerCell[] = [];
  outer: for (const work of works) {
    for (const route of routes) {
      for (const attempt of attempts) {
        if (ledgerCells.length === options.cells) break outer;
        ledgerCells.push({
          route,
          attempt,
          work,
          key: [adapter, model, route, attempt, work].join("|"),
        });
      }
    }
  }
  const toolCells = Object.entries(tools)
    .filter(([name]) => !name.endsWith("*"))
    .slice(0, options.cells)
    .map(([tool, entry]) => ({
      tool,
      effectClass: entry.effectClass,
      key: `tool.execute|${tool}|${entry.effectClass}`,
    }));
  if (ledgerCells.length < options.cells || toolCells.length < options.cells) {
    throw new Error("Not enough distinct cells for this fixture.");
  }
  const accounts = [
    ...Array.from({ length: options.testers }, (_, index) => ({
      index,
      market: mainMarket,
    })),
    { index: options.testers, market: loneMarket },
  ].map((account) => ({
    index: account.index,
    market: account.market,
    subjectRef: hex(account.index + 1, "a"),
    personRef: hex(account.index + 1, "b"),
  }));
  const ledgerOdds = zipf(ledgerCells.length);
  const toolOdds = zipf(toolCells.length);
  const turns: Turn[] = [];
  const rate = options.rate ?? 0.5;
  for (const account of accounts) {
    for (let hour = -24; hour < 24; hour += 1) {
      const count = poisson(rate, random);
      for (let turn = 0; turn < count; turn += 1) {
        const at = Math.floor(dayStart + (hour + random()) * hourMs);
        const ledger = ledgerCells[draw(ledgerOdds, random)];
        if (ledger === undefined) throw new Error("No ledger cell.");
        const withTool = random() < 0.6;
        // A log-normal delivery time around 1.8 s, as the founders' replies run.
        const z =
          Math.sqrt(-2 * Math.log(random() || 1e-9)) *
          Math.cos(2 * Math.PI * random());
        turns.push({
          at,
          account: account.index,
          market: account.market,
          ledger,
          tool: withTool ? toolCells[draw(toolOdds, random)] : undefined,
          deliveredMs: Math.round(1800 * Math.exp(0.35 * z)),
          failed: random() < 0.02,
          costMicros: 200 + Math.floor(random() * 3000),
        });
      }
    }
  }
  turns.sort((left, right) => left.at - right.at);
  return {
    testers: options.testers,
    cells: options.cells,
    day,
    dayStart,
    accounts,
    turns,
    ledgerCells,
    toolCells,
  };
}

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

function utcDay(at: number) {
  return new Date(at).toISOString().slice(0, 10);
}

/** Every person-level usage day the fold reads: the two days before the reads, and the reads' own. */
async function writeUsageDays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, fixture: Fixture) {
  const byDay = new Map<string, Map<number, number>>();
  for (const turn of fixture.turns) {
    const day = utcDay(turn.at);
    const counts = byDay.get(day) ?? new Map<number, number>();
    counts.set(turn.account, (counts.get(turn.account) ?? 0) + 1);
    byDay.set(day, counts);
  }
  // Two days back everyone came, so the fold has a day to count from the start.
  const twoBack = utcDay(fixture.dayStart - 2 * dayMs);
  byDay.set(
    twoBack,
    new Map(fixture.accounts.map((account) => [account.index, 3]))
  );
  const rows = [...byDay.entries()].flatMap(([day, counts]) =>
    [...counts.entries()].map(([index, turns]) => {
      const account = fixture.accounts[index];
      if (account === undefined) throw new Error("No such account.");
      return {
        identityRef: account.subjectRef,
        day,
        personRef: account.personRef,
        market: account.market,
        channel: "telegram",
        population: "tester",
        turns,
        activeMinutes: turns,
      };
    })
  );
  for (let start = 0; start < rows.length; start += 200) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In order, a batch at a time.
    await database.insert(usageDays).values(rows.slice(start, start + 200));
  }
}

function spanId(turn: number, part: number) {
  return (turn * 4 + part).toString(16).padStart(16, "0");
}

/** One turn's rows: its billed call through the real writer, its spans and its delivery time. */
async function writeTurns<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  fixture: Fixture,
  from: number,
  until: number
) {
  const spans: (typeof telemetrySpans.$inferInsert)[] = [];
  const points: (typeof telemetryPoints.$inferInsert)[] = [];
  for (let index = from; index < until; index += 1) {
    const turn = fixture.turns[index];
    if (turn === undefined) continue;
    const account = fixture.accounts[turn.account];
    if (account === undefined) throw new Error("No such account.");
    const traceId = (index + 1).toString(16).padStart(32, "0");
    // oxlint-disable-next-line eslint/no-await-in-loop -- The writer's own transaction, in order.
    await recordCost(database, {
      at: turn.at,
      traceId,
      subjectRef: account.subjectRef,
      personRef: account.personRef,
      market: turn.market,
      port: "llm",
      adapter,
      kind: "model",
      model,
      route: turn.ledger.route,
      attempt: turn.ledger.attempt,
      work: turn.ledger.work,
      population: "tester",
      inputTokens: 1000,
      outputTokens: 120,
      costMicros: turn.costMicros,
      windowStarts: [
        spendWindowStart(turn.at, "day"),
        spendWindowStart(turn.at, "month"),
      ],
    });
    const attributes = { market: turn.market, population: "tester" };
    spans.push({
      traceId,
      spanId: spanId(index, 0),
      name: "turn",
      startedAt: new Date(turn.at),
      durationMs: turn.deliveredMs,
      outcome: turn.failed ? "failed" : "ok",
      attributes,
    });
    if (turn.tool !== undefined) {
      spans.push({
        traceId,
        spanId: spanId(index, 1),
        parentSpanId: spanId(index, 0),
        name: "tool.execute",
        startedAt: new Date(turn.at),
        durationMs: 300,
        outcome: "ok",
        attributes: {
          ...attributes,
          tool_name: turn.tool.tool,
          effect_class: turn.tool.effectClass,
        },
      });
    }
    points.push({
      name: "turn.delivered",
      value: turn.deliveredMs,
      labels: { ...attributes, kind: "tool_free" },
      at: new Date(turn.at),
    });
  }
  if (spans.length > 0) await database.insert(telemetrySpans).values(spans);
  if (points.length > 0) await database.insert(telemetryPoints).values(points);
}

/**
 * Plays the fixture forward: every turn written when it happens, the fold at :17 every hour from
 * the first day, and `read` called at :30 every hour of the reads' day with nothing written yet
 * from after that moment.
 */
export async function playFixture<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  fixture: Fixture,
  read: (now: number, hour: number) => Promise<void>,
  options: { readonly skip?: (turn: Turn) => boolean } = {}
) {
  await writeUsageDays(database, fixture);
  const actions: { readonly at: number; readonly kind: "fold" | "read" }[] = [];
  for (let hour = -24; hour < 24; hour += 1) {
    actions.push({
      at: fixture.dayStart + hour * hourMs + 17 * 60_000,
      kind: "fold",
    });
    if (hour >= 0) {
      actions.push({
        at: fixture.dayStart + hour * hourMs + 30 * 60_000,
        kind: "read",
      });
    }
  }
  const kept = fixture.turns
    .map((turn, index) => ({ turn, index }))
    .filter(({ turn }) => options.skip?.(turn) !== true);
  let next = 0;
  for (const action of actions) {
    let until = next;
    while (until < kept.length && (kept[until]?.turn.at ?? 0) <= action.at) {
      until += 1;
    }
    for (let at = next; at < until; at += 1) {
      const entry = kept[at];
      if (entry === undefined) continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- Time runs forward, one turn at a time.
      await writeTurns(database, fixture, entry.index, entry.index + 1);
    }
    next = until;
    if (action.kind === "fold") {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The schedule's own order.
      await runKpiFold(database, action.at);
      // oxlint-disable-next-line eslint/no-await-in-loop -- The minute rollup's own fold (F29, CCO5).
      await foldSplitAccounts(database, action.at);
    } else {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The schedule's own order.
      await read(
        action.at,
        Math.round((action.at - fixture.dayStart) / hourMs)
      );
    }
  }
}

/** What the truth says about one window: who was active, and who stood behind each row. */
export function truthOf(
  fixture: Fixture,
  input: {
    readonly since: number;
    readonly until: number;
    /** One market, or the whole cell. */
    readonly market: string | undefined;
  }
) {
  const inWindow = fixture.turns.filter(
    (turn) =>
      turn.at >= input.since &&
      turn.at <= input.until &&
      (input.market === undefined || turn.market === input.market)
  );
  const active = new Set(inWindow.map((turn) => turn.account));
  const ledgerAccounts = new Map<string, Set<number>>();
  const workAccounts = new Map<string, Set<number>>();
  const toolAccounts = new Map<string, Set<number>>();
  const toolEvents = new Map<string, number>();
  for (const turn of inWindow) {
    const add = (map: Map<string, Set<number>>, key: string) => {
      const set = map.get(key) ?? new Set<number>();
      set.add(turn.account);
      map.set(key, set);
    };
    add(ledgerAccounts, turn.ledger.key);
    add(workAccounts, turn.ledger.work);
    if (turn.tool !== undefined) {
      add(toolAccounts, turn.tool.key);
      toolEvents.set(turn.tool.key, (toolEvents.get(turn.tool.key) ?? 0) + 1);
    }
  }
  return {
    turns: inWindow,
    active: active.size,
    ledgerAccounts,
    workAccounts,
    toolAccounts,
    toolEvents,
  };
}
