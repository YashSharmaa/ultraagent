/**
 * Each answer of the operator API, as one function the route and `pnpm ctl` both call, so the two
 * cannot disagree (decision OV31; R18). A view takes the database its role may read, the running
 * plane and a tally, and gives back `data` and `meta`. Everything that reaches `data` has passed
 * three gates: its numbers came from a read service, every code was checked against its own
 * closed list (OV19), and a figure with too few accounts behind it is `null` (OV10).
 *
 * Who is behind a figure, for small-cell suppression: a market standing at `internal` serves the
 * founders alone, and the founders' own figures and synthetic runs are exempt. Anywhere else the
 * window's own testers and public decide, counted live from the spend windows (TP-SMALL-CELLS), so
 * a view is never blank while 5 of them were active and never shown while fewer were. A cell-wide
 * view leaves out a market too small to show alone, or subtracting the other markets' views from
 * the cell's would give it back. Each split row has a floor of its own: a ledger row the accounts
 * the nightly fold counted behind it on whole days of its span, and a row of spans or points,
 * which name nobody, 20 events; under its floor a row is `null`, with a second one hidden beside a
 * lone hidden one. A `max`, `sum` or percentile needs 20 events too.
 */
import { alertRules } from "@config/settings";
import { marketStanding } from "@core/compliance/ladder";
import type { LadderWorld } from "@core/compliance/ladder";
import type { ControlPlane, MarketStatus } from "@core/control-plane/types";
import type { Population } from "@core/telemetry/population";
import { counterLabelList, counterPointNames } from "@core/telemetry/counters";
import { viewPopulations } from "@core/telemetry/population";
import { alertPrecision } from "@core/telemetry/alerts";
import { certifyTarget, sloTargets } from "@core/telemetry/slo";
import type { SloCertificate } from "@core/telemetry/slo";
import {
  alertEventCount,
  alertHistory,
  alertVerdictCounts,
  firingAlerts,
} from "@db/services/alerts";
import type { AuditDatabase } from "@db/services/audit/ledger";
import {
  costBreakdown,
  foldedAccountsBy,
} from "@db/services/observability/cost";
import type {
  CostGrouping,
  FoldedColumn,
} from "@db/services/observability/cost";
import { modelsView } from "@db/services/observability/models";
import {
  accountsActiveNow,
  opsOverview,
  protectedAccountsLive,
} from "@db/services/observability/overview";
import type { MarketScope } from "@db/services/observability/scope";
import { resourcesView } from "@db/services/observability/resources";
import { counterTotals } from "@db/services/observability/counters";
import { metricSeries, noLabel } from "@db/services/observability/series";
import { splitAccountsAtLeast } from "@db/services/observability/split-accounts";
import { enoughAccounts } from "@core/telemetry/split-accounts";
import type { SeriesStep } from "@db/services/observability/series";
import { spanBreakdown, spanSeries } from "@db/services/observability/spans";
import { toolsView } from "@db/services/observability/tools";
import { trafficView } from "@db/services/observability/traffic";
import { vendorsView } from "@db/services/observability/vendors";
import {
  consoleOverview,
  listRecentTraces,
} from "@db/services/operator-console";
import {
  metricSample,
  readTraceTimeline,
  sloHourBlocks,
} from "@db/services/telemetry";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { aliasOf } from "./aliases";
import type { ApiSitting } from "./aliases";
import { sanitizeAttributes } from "@core/telemetry/sanitize";
import type { CodeTally } from "./codes";
import {
  hasClosedList,
  seriesDimensions,
  servedMetrics,
  servedSpans,
  spanDimensions,
} from "./codes";
import type { AnswerData } from "./schemas";
import type { AnswerMeta } from "../_lib/shape";
import {
  eventsShown,
  latencyShown,
  peopleAcross,
  rateShown,
  shownPeople,
  smallCell,
  suppressCells,
} from "./suppress";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

/** What every view is handed besides its database. */
export interface ViewContext {
  readonly now: number;
  /** The running plane: the file, then the env, then the database. */
  readonly plane: ControlPlane;
  /** The same plane with its sign-offs, for where each market really stands. */
  readonly world: LadderWorld;
  readonly tally: CodeTally;
}

export function standingOf(world: LadderWorld, market: string) {
  if (!Object.hasOwn(world.plane.markets, market)) return undefined;
  return marketStanding(world, market).status;
}

/** Which groups a view counts: what was asked, or what the standing says (OV26). */
export function groupsFor(
  plane: ControlPlane,
  market: string | undefined,
  asked: readonly Population[] | undefined
) {
  return asked ?? viewPopulations(plane.markets, market);
}

const protectedPopulations: ReadonlySet<Population> = new Set([
  "tester",
  "public",
]);

const servingStandings: ReadonlySet<MarketStatus> = new Set(["beta", "live"]);

const dayMs = 24 * 60 * 60 * 1000;

function dayStartOf(at: number) {
  return Math.floor(at / dayMs) * dayMs;
}

/** The cell rule's reading of one view (OV10, OV61; TP-SMALL-CELLS). */
export interface Floor {
  /** Nobody in it needs hiding from the founders: their own, synthetic runs, or markets only they reach. */
  readonly exempt: boolean;
  /** Testers and the public active in the window, in the markets the view reads. */
  readonly accounts: number | undefined;
  /** Markets whose testers and public are protected: standing at `beta` or `live`. */
  readonly serving: readonly string[];
  /** Markets a cell-wide view leaves out, each too small to show on its own. */
  readonly heldBack: readonly string[];
  /** The window's own count per market, for a split by market. */
  readonly byMarket: ReadonlyMap<string, number>;
}

function servingMarkets(context: ViewContext) {
  return Object.keys(context.plane.markets).filter((market) => {
    const standing = standingOf(context.world, market);
    return standing !== undefined && servingStandings.has(standing);
  });
}

/**
 * Whether a view's figures may be shown, and how many protected accounts stand behind them. A
 * view of the founders or synthetic runs alone, or of markets nobody but the founders reach, is
 * exempt. Otherwise the testers and public with a billed call inside the window itself count,
 * live, as `ops_reader` may read them. A cell-wide view holds back every market with fewer than 5
 * of them, even where several such markets would reach 5 together: then a small market's figures
 * enter no answer at all, and no difference of answers, across views or across days, can give
 * them back.
 */
async function floorOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly market: string | undefined;
    readonly populations: readonly Population[];
    readonly since: Date;
  }
): Promise<Floor> {
  const serving = servingMarkets(context);
  const exempt: Floor = {
    exempt: true,
    accounts: undefined,
    serving,
    heldBack: [],
    byMarket: new Map(),
  };
  if (!input.populations.some((group) => protectedPopulations.has(group))) {
    return exempt;
  }
  const reached =
    input.market === undefined
      ? serving
      : serving.filter((market) => market === input.market);
  if (reached.length === 0) return exempt;
  const byMarket = await protectedAccountsLive(database, {
    since: input.since,
    until: new Date(context.now),
  });
  const countOf = (market: string) => byMarket.get(market) ?? 0;
  if (input.market !== undefined) {
    // A market under the floor asked for alone is held back as a cell-wide view holds it: its
    // figures and its rows, since which tools, hours or models show is about its few people
    // too (decision DY5).
    return {
      exempt: false,
      accounts: countOf(input.market),
      serving,
      heldBack: countOf(input.market) < smallCell.inCell ? [input.market] : [],
      byMarket,
    };
  }
  // A market with none counted may still have turns no call was billed for: it stays out too.
  const heldBack = reached.filter(
    (market) => countOf(market) < smallCell.inCell
  );
  const accounts = reached
    .filter((market) => !heldBack.includes(market))
    .reduce((sum, market) => sum + countOf(market), 0);
  return { exempt: false, accounts, serving, heldBack, byMarket };
}

/** Whether a view covers a market that serves testers: one market, or the cell. */
function servesTesters(floor: Floor, market: string | undefined) {
  return market === undefined
    ? floor.serving.length > 0
    : floor.serving.includes(market);
}

/** What every read service is handed about which markets to read and whose rows are protected. */
function scopeOf(floor: Floor, market: string | undefined): MarketScope {
  return { market, heldBack: floor.heldBack, serving: floor.serving };
}

function small(floor: {
  readonly exempt: boolean;
  readonly accounts: number | undefined;
}) {
  return (
    !floor.exempt &&
    (floor.accounts === undefined || floor.accounts < smallCell.inCell)
  );
}

/** Which rows of one split show, by their place in it, and how many are held back. */
interface RowFloor {
  readonly shows: (index: number) => boolean;
  readonly hidden: number;
}

/**
 * Which rows of a split may show (TP-SMALL-CELLS): every one in an exempt view; elsewhere a row with
 * nothing from a tester or the public is the founders' own and shows, and any other needs its
 * accounts (where something counted them) or its events to reach the floor. A lone hidden row
 * takes the next smallest with it, since a total elsewhere could give it back.
 */
function rowsShown<T>(
  floor: Floor,
  rows: readonly T[],
  measure: {
    /** What came from testers and the public in markets that serve them: calls or events. */
    readonly protectedOf: (row: T) => number;
    /** The accounts behind it, where the fold counted them. Left out, the row is held to events. */
    readonly accountsOf?: ((row: T) => number | undefined) | undefined;
    /**
     * For a row held to events: at least how many accounts were behind it, from the rollup's hourly
     * counts (F29, CCO5). Unless that reaches the cell's floor, the row is held whatever its
     * events, since 20 calls from one person describe that person.
     */
    readonly accountsAtLeast?: ((row: T) => number | undefined) | undefined;
  }
): RowFloor {
  if (floor.exempt) return { shows: () => true, hidden: 0 };
  const { accountsOf, accountsAtLeast } = measure;
  const split = suppressCells(
    rows.map((row, index) => ({
      key: String(index),
      value: index,
      exempt: measure.protectedOf(row) === 0,
      accounts:
        accountsOf !== undefined
          ? accountsOf(row)
          : accountsAtLeast === undefined ||
              enoughAccounts(accountsAtLeast(row), smallCell.inCell)
            ? measure.protectedOf(row)
            : 0,
    })),
    {
      totalShown: true,
      floor:
        accountsOf === undefined ? smallCell.eventsPerRow : smallCell.inCell,
    }
  );
  const shown = new Set(
    split.cells.filter((cell) => !cell.small).map((cell) => cell.key)
  );
  return { shows: (index) => shown.has(String(index)), hidden: split.hidden };
}

/** A breakdown row's key among the rollup's hourly account counts: its name, then its values. */
function splitRowKey(
  row: {
    readonly name: string;
    readonly dims: Readonly<Record<string, string>>;
  },
  by: readonly string[]
) {
  return `${row.name}\n${by.map((each) => row.dims[each] ?? noLabel).join("|")}`;
}

/**
 * The rollup's floor under the accounts behind each row of a split, in the markets whose testers
 * and public the floor protects and the view reads. Nothing in an exempt view.
 */
async function accountsAtLeastOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  floor: Floor,
  input: {
    readonly since: Date;
    readonly until: Date;
    readonly market: string | undefined;
  },
  names: readonly string[],
  by: readonly string[]
): Promise<ReadonlyMap<string, number>> {
  const { serving } = floor;
  const markets =
    input.market === undefined
      ? serving
      : serving.filter((market) => market === input.market);
  if (floor.exempt || markets.length === 0) return new Map();
  return splitAccountsAtLeast(database, {
    by,
    names,
    since: input.since,
    until: input.until,
    markets,
  });
}

/**
 * A `max`, a `sum` or a percentile over this many events: in a protected view it needs 20 events
 * from testers and the public behind it, since over fewer it is one event's own value.
 */
function eventFigure<T>(
  floor: Floor,
  protectedEvents: number,
  value: T | null
): T | null {
  if (floor.exempt || protectedEvents === 0) return value;
  return eventsShown(protectedEvents) ? value : null;
}

function iso(at: Date | number) {
  return new Date(at).toISOString();
}

function metaOf(
  context: ViewContext,
  input: Partial<AnswerMeta> & {
    readonly populations: readonly Population[];
    readonly hidden?: number | undefined;
  }
): Partial<AnswerMeta> {
  return {
    source: input.source ?? "raw",
    estimated: input.estimated ?? false,
    floor: input.floor ?? false,
    small: input.small ?? false,
    suppressedValues: context.tally.suppressed + (input.hidden ?? 0),
    population: [...input.populations],
  };
}

function hide<T>(isSmall: boolean, value: T): T | null {
  return isSmall ? null : value;
}

// meta -------------------------------------------------------------------------------------

export function metaView(context: ViewContext) {
  const { plane } = context;
  const data: AnswerData<"meta"> = {
    cell: { id: plane.cell.id, atRest: plane.cell.atRest },
    markets: Object.keys(plane.markets)
      .toSorted()
      .map((market) => ({
        row: market,
        market,
        standing: standingOf(context.world, market) ?? "off",
      })),
    metrics: [...servedMetrics],
    spans: [...servedSpans],
    seriesDimensions: [...seriesDimensions],
    spanDimensions: [...spanDimensions],
    populations: ["founder", "tester", "public", "synthetic", "none"],
    windows: ["15m", "1h", "24h", "7d", "30d"],
    steps: ["minute", "hour", "day"],
    topics: [...streamTopics],
    thresholds: { ...smallCell },
  };
  return {
    data,
    meta: metaOf(context, { source: "config", populations: [] }),
  };
}

/** What the stream may carry. Every one is an aggregate (OV11). */
export const streamTopics = [
  "overview",
  "models",
  "tools",
  "vendors",
  "cost",
  "traffic",
  "resources",
  "alerts",
] as const;
export type StreamTopic = (typeof streamTopics)[number];

// overview ---------------------------------------------------------------------------------

function firingRows(
  rows: Awaited<ReturnType<typeof firingAlerts>>
): AnswerData<"alerts">["firing"] {
  return rows.flatMap((row) =>
    row.firing === null
      ? []
      : [
          {
            row: `${row.rule}|${row.scope}`,
            rule: row.rule,
            name: alertRules.find((rule) => rule.id === row.rule)?.name ?? "",
            scope: row.scope,
            severity: row.firing,
            since: row.since === null ? null : iso(row.since),
            value: row.value,
          },
        ]
  );
}

export async function overviewView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly window: string;
    readonly since: Date;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const floor = await floorOf(database, context, input);
  const recent = new Date(context.now - 15 * 60_000);
  const [numbers, active, firing, panel] = await Promise.all([
    opsOverview(database, {
      ...scopeOf(floor, input.market),
      since: input.since,
      now: context.now,
      populations: input.populations,
    }),
    // Who is here now: everyone where only the founders can be; the groups asked for where the
    // view is the founders' own in a market that serves testers; and testers and the public
    // otherwise, so the founders never read a tester's count off their own (TP-SMALL-CELLS).
    floor.exempt && !servesTesters(floor, input.market)
      ? accountsActiveNow(database, { now: context.now, minutes: 15 })
      : protectedAccountsLive(database, {
          since: recent,
          until: new Date(context.now),
          populations: floor.exempt ? input.populations : undefined,
        }),
    firingAlerts(database),
    consoleOverview(database, input.since),
  ]);
  const isSmall = small(floor);
  let activeNow: number;
  if (input.market !== undefined) {
    activeNow = active.get(input.market) ?? 0;
  } else if (floor.exempt) {
    activeNow = [...active.values()].reduce((sum, count) => sum + count, 0);
  } else {
    activeNow = peopleAcross(
      floor.serving.map((market) => active.get(market) ?? 0)
    );
  }
  const hidden = isSmall ? 10 : 0;
  const data: AnswerData<"overview"> = {
    window: input.window,
    market: input.market ?? null,
    tiles: {
      turns: hide(isSmall, numbers.turns),
      turnsFailed: hide(isSmall, numbers.turnsFailed),
      turnsFailedShare: hide(
        isSmall,
        rateShown(numbers.turnsFailed, numbers.turns)
      ),
      inbound: hide(isSmall, numbers.inbound),
      failures: numbers.failures,
      peopleActiveNow: shownPeople(activeNow, { exempt: floor.exempt }),
      spentMicros: hide(isSmall, numbers.spentMicros),
      unpricedCalls: hide(isSmall, numbers.unpricedCalls),
      deliveredP50Ms: hide(
        isSmall,
        eventFigure(
          floor,
          numbers.deliveredSamples,
          latencyShown(numbers.deliveredP50Ms, numbers.deliveredSamples, 50)
        )
      ),
      deliveredP90Ms: hide(
        isSmall,
        latencyShown(numbers.deliveredP90Ms, numbers.deliveredSamples, 90)
      ),
      deliveredSamples: hide(isSmall, numbers.deliveredSamples),
    },
    mustStayZero: numbers.mustStayZero.map((counter) => ({
      row: counter.name,
      name: counter.name,
      count: counter.count,
    })),
    alertsFiring: firingRows(firing),
    console: {
      openIncidents: panel.openIncidents,
      openRights: panel.openRights,
      recentDecisions: panel.recentDecisions,
      lastVerifyAt: panel.lastVerify ? iso(panel.lastVerify.at) : null,
      lastVerifyType: panel.lastVerify?.type ?? null,
      lastCheckpointAt: panel.lastCheckpoint
        ? iso(panel.lastCheckpoint.at)
        : null,
      lastCheckpointSeq: panel.lastCheckpoint?.seq ?? null,
    },
  };
  return {
    data,
    meta: metaOf(context, {
      populations: input.populations,
      floor: numbers.unpricedCalls > 0,
      small: isSmall,
      hidden,
    }),
  };
}

// series and spans -------------------------------------------------------------------------

export async function seriesView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly name: string;
    readonly since: Date;
    readonly step: SeriesStep;
    readonly by: string | undefined;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const floor = await floorOf(database, context, input);
  const rows = await metricSeries(database, {
    ...input,
    ...scopeOf(floor, input.market),
    until: new Date(context.now),
    // A point that says no group is the deployment's own, and is about nobody.
    populations: [...input.populations, "none"],
  });
  const isSmall = small(floor);
  let underFloor = 0;
  const data: AnswerData<"series"> = {
    name: input.name,
    step: input.step,
    by: input.by ?? null,
    points: rows.map((row) => {
      const group =
        input.by === undefined
          ? null
          : context.tally.shown(input.by, row.group, context.plane);
      // A bucket's count shows; what one event's value would give away needs 20 behind it.
      const figure = <T>(value: T | null) =>
        eventFigure(floor, row.protectedCount, value);
      if (!isSmall && figure(row.count) === null) underFloor += 1;
      return {
        row: `${iso(row.bucket)}|${group ?? "-"}`,
        bucket: iso(row.bucket),
        group,
        count: hide(isSmall, row.count),
        sum: hide(isSmall, figure(row.sum)),
        max: hide(isSmall, figure(row.max)),
        p50: hide(isSmall, figure(latencyShown(row.p50, row.count, 50))),
        p95: hide(isSmall, figure(latencyShown(row.p95, row.count, 95))),
      };
    }),
  };
  return {
    data,
    meta: metaOf(context, {
      populations: input.populations,
      small: isSmall,
      hidden: isSmall ? rows.length : underFloor,
    }),
  };
}

export async function spanSeriesView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly name: string;
    readonly since: Date;
    readonly step: SeriesStep;
    readonly by: string | undefined;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const floor = await floorOf(database, context, input);
  const rows = await spanSeries(database, {
    ...input,
    ...scopeOf(floor, input.market),
    until: new Date(context.now),
  });
  const isSmall = small(floor);
  let underFloor = 0;
  const data: AnswerData<"spans/series"> = {
    name: input.name,
    step: input.step,
    by: input.by ?? null,
    points: rows.map((row) => {
      const group =
        input.by === undefined
          ? null
          : context.tally.shown(input.by, row.group, context.plane);
      const figure = <T>(value: T | null) =>
        eventFigure(floor, row.protectedCount, value);
      if (!isSmall && figure(row.count) === null) underFloor += 1;
      return {
        row: `${iso(row.bucket)}|${group ?? "-"}`,
        bucket: iso(row.bucket),
        group,
        count: hide(isSmall, row.count),
        failed: hide(isSmall, figure(row.failed)),
        p50: hide(isSmall, figure(latencyShown(row.p50, row.count, 50))),
        p95: hide(isSmall, figure(latencyShown(row.p95, row.count, 95))),
      };
    }),
  };
  return {
    data,
    meta: metaOf(context, {
      populations: input.populations,
      small: isSmall,
      hidden: isSmall ? rows.length : underFloor,
    }),
  };
}

function breakdownRows(
  context: ViewContext,
  rows: Awaited<ReturnType<typeof spanBreakdown>>,
  isSmall: boolean,
  shows: (index: number) => boolean
): AnswerData<"spans/breakdown">["rows"] {
  return rows.map((row, index) => {
    const dims = Object.fromEntries(
      Object.entries(row.dims).map(([dimension, value]) => [
        dimension,
        context.tally.shown(dimension, value, context.plane),
      ])
    );
    const held = isSmall || !shows(index);
    return {
      row: `${row.name}|${Object.values(dims).join("|")}`,
      name: row.name,
      dims,
      count: hide(held, row.count),
      failed: hide(held, row.failed),
      denied: hide(held, row.denied),
      p50: hide(held, latencyShown(row.p50, row.count, 50)),
      p95: hide(held, latencyShown(row.p95, row.count, 95)),
      p99: hide(held, latencyShown(row.p99, row.count, 99)),
    };
  });
}

export async function spanBreakdownView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly names: readonly string[];
    readonly since: Date;
    readonly by: readonly string[];
    readonly market: string | undefined;
    readonly populations: readonly Population[];
    readonly limit: number;
  }
) {
  const floor = await floorOf(database, context, input);
  const rows = await spanBreakdown(database, {
    ...input,
    ...scopeOf(floor, input.market),
  });
  const isSmall = small(floor);
  // Spans name nobody, so a split row is held to its events (TP-SMALL-CELLS) and to the accounts
  // the rollup counted behind it, as `/tools` is (F29, CCO5, DOP2): 20 of one person's spans
  // describe that person. A split the rollup does not count has nothing to prove 5 with, so its
  // testers' and public rows are held (fail closed); the founders' own still show.
  const accounts = await accountsAtLeastOf(
    database,
    floor,
    { since: input.since, until: new Date(context.now), market: input.market },
    input.names,
    input.by
  );
  const rowFloor = rowsShown(floor, rows, {
    protectedOf: (row) => row.protectedCount,
    accountsAtLeast: (row) => accounts.get(splitRowKey(row, input.by)),
  });
  const data: AnswerData<"spans/breakdown"> = {
    names: [...input.names],
    by: [...input.by],
    rows: breakdownRows(context, rows, isSmall, rowFloor.shows),
  };
  return {
    data,
    meta: metaOf(context, {
      populations: input.populations,
      small: isSmall,
      hidden: isSmall ? rows.length : rowFloor.hidden,
    }),
  };
}

// models, tools and vendors ----------------------------------------------------------------

/** The columns `/models` keys a call's row by, as the fold keeps them. */
const modelColumns: readonly FoldedColumn[] = [
  "adapter",
  "model",
  "route",
  "attempt",
  "work",
];

export async function modelsAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly since: Date;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const floor = await floorOf(database, context, input);
  const scope = scopeOf(floor, input.market);
  const modelSplit = ["adapter", "model"] as const;
  const until = { ...input, until: new Date(context.now) };
  const finishSplit = ["adapter", "model", "finish_reason"] as const;
  const [view, folded, speedAccounts, finishAccounts] = await Promise.all([
    modelsView(database, { ...input, ...scope }),
    floor.exempt
      ? new Map<string, number>()
      : foldedAccountsBy(database, {
          ...scope,
          from: input.since,
          until: new Date(context.now),
          columns: modelColumns,
          serving: floor.serving,
        }),
    accountsAtLeastOf(database, floor, until, ["model.call"], modelSplit),
    accountsAtLeastOf(database, floor, until, ["model.call"], finishSplit),
  ]);
  const isSmall = small(floor);
  const { plane } = context;
  const shown = (dimension: string, value: string | null) =>
    context.tally.shown(dimension, value, plane);
  // Ledger rows by the accounts the fold counted behind them; span and point rows by events.
  const callFloor = rowsShown(floor, view.spend, {
    protectedOf: (row) => row.protectedCalls,
    accountsOf: (row) =>
      folded.get(
        [row.adapter, row.model, row.route, row.attempt, row.work].join("|")
      ),
  });
  const speedFloor = rowsShown(floor, view.speed, {
    protectedOf: (row) => row.protectedCount,
    accountsAtLeast: (row) => speedAccounts.get(splitRowKey(row, modelSplit)),
  });
  const finishFloor = rowsShown(floor, view.finish, {
    protectedOf: (row) => row.protectedCount,
    accountsAtLeast: (row) => finishAccounts.get(splitRowKey(row, finishSplit)),
  });
  const fallbackFloor = rowsShown(floor, view.fallbacks, {
    protectedOf: (row) => row.protectedCount,
  });
  const data: AnswerData<"models"> = {
    calls: view.spend.map((row, index) => {
      const adapter = shown("adapter", row.adapter);
      const model = shown("model", row.model === "none" ? null : row.model);
      const route = shown("route", row.route === "none" ? null : row.route);
      const work = shown("work", row.work);
      const held = isSmall || !callFloor.shows(index);
      return {
        row: [adapter, model, route, row.attempt, work].join("|"),
        adapter,
        model,
        route,
        attempt: row.attempt === "none" ? null : shown("attempt", row.attempt),
        work,
        small: held,
        calls: hide(held, row.calls),
        knownMicros: hide(held, row.knownMicros),
        unknownCalls: hide(held, row.unknownCalls),
        inputTokens: hide(held, row.inputTokens),
        cachedTokens: hide(held, row.cachedTokens),
        cacheWriteTokens: hide(held, row.cacheWriteTokens),
        outputTokens: hide(held, row.outputTokens),
        reasoningTokens: hide(held, row.reasoningTokens),
      };
    }),
    speed: view.speed.map((row, index) => {
      const adapter = shown("adapter", row.dims.adapter ?? null);
      const model = shown("model", row.dims.model ?? null);
      const held = isSmall || !speedFloor.shows(index);
      return {
        row: `${adapter ?? "-"}|${model ?? "-"}`,
        adapter,
        model,
        count: hide(held, row.count),
        p50: hide(held, latencyShown(row.p50, row.count, 50)),
        p95: hide(held, latencyShown(row.p95, row.count, 95)),
        p99: hide(held, latencyShown(row.p99, row.count, 99)),
        ttftP95: hide(held, latencyShown(row.ttftP95, row.ttftSamples, 95)),
        coldShare: hide(held, rateShown(row.cold, row.count)),
      };
    }),
    finishReasons: view.finish.map((row, index) => {
      const adapter = shown("adapter", row.dims.adapter ?? null);
      const model = shown("model", row.dims.model ?? null);
      const finishReason = shown(
        "finish_reason",
        row.dims.finish_reason === "none"
          ? null
          : (row.dims.finish_reason ?? null)
      );
      return {
        row: `${adapter ?? "-"}|${model ?? "-"}|${finishReason ?? "-"}`,
        adapter,
        model,
        finishReason,
        count: hide(isSmall || !finishFloor.shows(index), row.count),
      };
    }),
    fallbacks: view.fallbacks.map((row, index) => {
      const adapter = shown("adapter", row.labels.adapter ?? null);
      const route = shown("route", row.labels.route ?? null);
      return {
        row: `${adapter ?? "-"}|${route ?? "-"}`,
        adapter,
        route,
        count: hide(isSmall || !fallbackFloor.shows(index), row.sum),
      };
    }),
  };
  return {
    data,
    meta: metaOf(context, {
      source: "ledger",
      populations: input.populations,
      floor: view.spend.some((row) => row.unknownCalls > 0),
      small: isSmall,
      hidden: isSmall
        ? view.spend.length
        : callFloor.hidden +
          speedFloor.hidden +
          finishFloor.hidden +
          fallbackFloor.hidden,
    }),
  };
}

export async function toolsAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly since: Date;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const floor = await floorOf(database, context, input);
  const rows = await toolsView(database, {
    ...input,
    ...scopeOf(floor, input.market),
  });
  const isSmall = small(floor);
  // A tool's spans name nobody, so its row is held to 20 events (TP-SMALL-CELLS), and to 5 accounts
  // the rollup's hourly counts prove were behind it (F29, CCO5).
  const toolSplit = ["tool_name", "effect_class"] as const;
  const accounts = await accountsAtLeastOf(
    database,
    floor,
    { ...input, until: new Date(context.now) },
    ["tool.execute", "subagent.run"],
    toolSplit
  );
  const rowFloor = rowsShown(floor, rows, {
    protectedOf: (row) => row.protectedCount,
    accountsAtLeast: (row) => accounts.get(splitRowKey(row, toolSplit)),
  });
  const data: AnswerData<"tools"> = {
    rows: rows.map((row, index) => {
      const tool = context.tally.shown(
        "tool_name",
        row.dims.tool_name === "none" ? null : (row.dims.tool_name ?? null),
        context.plane
      );
      const effectClass = context.tally.shown(
        "effect_class",
        row.dims.effect_class === "none"
          ? null
          : (row.dims.effect_class ?? null),
        context.plane
      );
      const held = isSmall || !rowFloor.shows(index);
      return {
        row: `${row.name}|${tool ?? "-"}|${effectClass ?? "-"}`,
        tool,
        effectClass,
        small: held,
        calls: hide(held, row.count),
        failedShare: hide(held, rateShown(row.failed, row.count)),
        deniedShare: hide(held, rateShown(row.denied, row.count)),
        p50: hide(held, latencyShown(row.p50, row.count, 50)),
        p95: hide(held, latencyShown(row.p95, row.count, 95)),
      };
    }),
  };
  return {
    data,
    meta: metaOf(context, {
      populations: input.populations,
      small: isSmall,
      hidden: isSmall ? rows.length : rowFloor.hidden,
    }),
  };
}

export async function vendorsAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly since: Date;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const floor = await floorOf(database, context, input);
  const scope = scopeOf(floor, input.market);
  const [view, folded] = await Promise.all([
    vendorsView(database, { ...input, ...scope }),
    floor.exempt
      ? new Map<string, number>()
      : foldedAccountsBy(database, {
          ...scope,
          from: input.since,
          until: new Date(context.now),
          columns: ["adapter"],
          serving: floor.serving,
        }),
  ]);
  const isSmall = small(floor);
  const { plane } = context;
  const adapters = new Set<string>([
    ...view.money.map((row) => row.adapter),
    ...view.latency.map((row) => row.dims.adapter ?? "none"),
    ...view.errors.map((row) => row.labels.adapter ?? "none"),
    ...view.refusals.map((row) => row.labels.adapter ?? "none"),
  ]);
  const raws = [...adapters]
    .toSorted()
    .filter((raw) => raw !== "none")
    .map((raw) => ({
      raw,
      money: view.money.filter((row) => row.adapter === raw),
      latency: view.latency.find((row) => row.dims.adapter === raw),
    }));
  // An adapter's money by the accounts the fold counted behind it; its errors by their events.
  const moneyFloor = rowsShown(floor, raws, {
    protectedOf: (entry) =>
      entry.money.reduce((sum, row) => sum + row.protectedCalls, 0) +
      (entry.latency?.protectedCount ?? 0),
    accountsOf: (entry) => folded.get(entry.raw),
  });
  const errorFloor = rowsShown(floor, view.errors, {
    protectedOf: (row) => row.protectedCount,
  });
  const refusalFloor = rowsShown(floor, view.refusals, {
    protectedOf: (row) => row.protectedCount,
  });
  const rows: AnswerData<"vendors">["rows"] = [];
  for (const [index, entry] of raws.entries()) {
    const adapter = context.tally.shown("adapter", entry.raw, plane);
    if (adapter === null || adapter === "other") continue;
    const { money, latency } = entry;
    const held = isSmall || !moneyFloor.shows(index);
    const calls = money.reduce((sum, row) => sum + row.calls, 0);
    const spans = latency?.count ?? 0;
    rows.push({
      row: adapter,
      adapter,
      small: held,
      calls: hide(held, calls),
      knownMicros: hide(
        held,
        money.reduce((sum, row) => sum + row.knownMicros, 0)
      ),
      unknownCalls: hide(
        held,
        money.reduce((sum, row) => sum + row.unknownCalls, 0)
      ),
      spans: hide(held, spans),
      failed: hide(held, latency?.failed ?? 0),
      p50: hide(
        held,
        eventFigure(
          floor,
          latency?.protectedCount ?? 0,
          latencyShown(latency?.p50, spans, 50)
        )
      ),
      p95: hide(held, latencyShown(latency?.p95, spans, 95)),
      p99: hide(held, latencyShown(latency?.p99, spans, 99)),
      errors: view.errors.flatMap((row, at) => {
        if (row.labels.adapter !== entry.raw) return [];
        const tag = context.tally.shown(
          "error_tag",
          row.labels.error_tag ?? null,
          plane
        );
        const count = isSmall || !errorFloor.shows(at) ? null : row.sum;
        return [{ row: tag ?? "-", tag, count }];
      }),
      refusals: view.refusals.flatMap((row, at) => {
        if (row.labels.adapter !== entry.raw) return [];
        const status = context.tally.shown(
          "error_tag",
          row.labels.error_tag ?? null,
          plane
        );
        const count = isSmall || !refusalFloor.shows(at) ? null : row.sum;
        return [{ row: status ?? "-", status, count }];
      }),
    });
  }
  return {
    data: { rows },
    meta: metaOf(context, {
      source: "ledger",
      populations: input.populations,
      floor: view.money.some((row) => row.unknownCalls > 0),
      small: isSmall,
      hidden: isSmall
        ? rows.length
        : moneyFloor.hidden + errorFloor.hidden + refusalFloor.hidden,
    }),
  };
}

// cost -------------------------------------------------------------------------------------

/** Groupings whose rows name a person: they need the person reader, and show aliases. */
export function isPersonGrouping(by: CostGrouping) {
  return by === "user" || by === "identity";
}

export async function costAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly since: Date;
    readonly by: CostGrouping;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
    /** The sitting whose aliases stand for people, for a grouping by person. */
    readonly sitting: ApiSitting | undefined;
    /** One port's calls alone, as the console's cost page asks (OPS3-7). */
    readonly port?: string | undefined;
  }
) {
  const floor = await floorOf(database, context, input);
  const scope = scopeOf(floor, input.market);
  const byPerson = isPersonGrouping(input.by);
  const [breakdown, folded] = await Promise.all([
    costBreakdown(database, {
      since: input.since,
      by: input.by,
      market: input.market,
      port: input.port,
      heldBack: scope.heldBack,
      serving: scope.serving,
      populations: input.populations,
    }),
    floor.exempt || byPerson
      ? new Map<string, number>()
      : foldedAccountsBy(database, {
          ...scope,
          // A day's sums are read whole from the window's first day (`cost_daily`).
          from: new Date(dayStartOf(input.since.getTime())),
          until: new Date(context.now),
          columns: [input.by],
          serving: floor.serving,
        }),
  ]);
  const isSmall = small(floor);
  // A row per person is that person's own, by alias and on the ledger (OV10). Any other row is
  // held to the accounts behind it: the window's own count for a market, the fold's for the rest.
  const rowFloor: RowFloor = byPerson
    ? { shows: () => true, hidden: 0 }
    : rowsShown(floor, breakdown.rows, {
        protectedOf: (row) => row.protectedCalls,
        accountsOf: (row) => {
          // The accounts are counted across every port, so one port's row could rest on fewer:
          // it shows only where nobody protected is behind it (fail closed; OPS3-7).
          if (input.port !== undefined) return undefined;
          const counted = folded.get(row.group);
          const live =
            input.by === "market" ? floor.byMarket.get(row.group) : undefined;
          return counted === undefined && live === undefined
            ? undefined
            : Math.max(counted ?? 0, live ?? 0);
        },
      });
  const rows: AnswerData<"cost">["rows"] = [];
  for (const [index, row] of breakdown.rows.entries()) {
    let group: string | null;
    if (byPerson) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One keyed hash per person, in memory.
      group = input.sitting ? await aliasOf(input.sitting, row.group) : null;
    } else if (input.by === "day") {
      group = /^\d{4}-\d{2}-\d{2}$/u.test(row.group) ? row.group : null;
    } else {
      group = context.tally.shown(input.by, row.group, context.plane);
    }
    const held = isSmall || !rowFloor.shows(index);
    rows.push({
      row: group ?? `-${String(rows.length)}`,
      group,
      small: held,
      knownMicros: hide(held, row.knownMicros),
      unknownCalls: hide(held, row.unknownCalls),
      calls: hide(held, row.calls),
      inputTokens: hide(held, row.inputTokens),
      cachedTokens: hide(held, row.cachedTokens),
      outputTokens: hide(held, row.outputTokens),
    });
  }
  return {
    data: { by: input.by, rows },
    meta: metaOf(context, {
      source: "ledger",
      populations: input.populations,
      floor: breakdown.floor,
      small: isSmall,
      hidden: isSmall ? rows.length : rowFloor.hidden,
    }),
  };
}

// traffic and resources --------------------------------------------------------------------

/**
 * A row's key from the values it shows and nothing else: a page keys on it, so a value its check
 * held back never reaches an answer through the key. A part held back is `-`, with the row's place
 * after, so two such rows never share a key.
 */
function keyOf(at: number, parts: readonly (string | null)[]) {
  const shown = parts.map((part) => part ?? "-");
  return parts.includes(null)
    ? [...shown, String(at)].join("|")
    : shown.join("|");
}

/** A gauge's or a kill's kind, as the traffic answer shows it. */
function shownKind(value: string | undefined) {
  return value === undefined || value === "none"
    ? null
    : value.replaceAll(/[^a-z0-9_]/gu, "") || null;
}

export async function trafficAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly since: Date;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const [view, floor] = await Promise.all([
    trafficView(database, { ...input, now: context.now }),
    floorOf(database, context, input),
  ]);
  const isSmall = small(floor);
  const { plane } = context;
  // A cell-wide view's row for a market held back is hidden, and so is the cell's own day, which
  // would give it back by subtraction (TP-SMALL-CELLS).
  const held = (row: string | undefined) =>
    isSmall ||
    (row !== undefined &&
      (floor.heldBack.includes(row) ||
        (row === "cell" && floor.heldBack.length > 0)));
  const market = (value: string) => context.tally.shown("market", value, plane);
  // A held row goes altogether, not only its figures: which quarter hours a market under the floor
  // was busy in is a figure about its few people too (F29, DOP2). Each row's key is built from
  // what it shows, checked once (a second check would count a held-back value twice).
  const shownRows = <T extends { readonly market: string }>(
    rows: readonly T[]
  ) => rows.filter((row) => !held(row.market));
  const buckets = shownRows(view.buckets);
  const days = shownRows(view.days);
  const turnStarts = shownRows(view.turnStarts);
  const gauges = view.gauges.filter((point) => !held(point.labels.market));
  const data: AnswerData<"traffic"> = {
    buckets: buckets.map((row, at) => {
      const shown = market(row.market);
      return {
        row: keyOf(at, [iso(row.bucket), shown]),
        bucket: iso(row.bucket),
        market: shown,
        activeEvents: hide(held(row.market), row.activeEvents),
        modelCalls: hide(held(row.market), row.modelCalls),
        tasksStarted: hide(held(row.market), row.tasksStarted),
        browsersOpened: hide(held(row.market), row.browsersOpened),
        busiestMinuteTurns: hide(held(row.market), row.busiestMinuteTurns),
        maxTurnsInFlight: hide(held(row.market), row.maxTurnsInFlight),
        maxBrowsersOpen: hide(held(row.market), row.maxBrowsersOpen),
      };
    }),
    days: days.map((row, at) => {
      const shown = market(row.market);
      return {
        row: keyOf(at, [iso(row.day), shown]),
        day: iso(row.day),
        market: shown,
        busiestBucket: iso(row.busiestBucket),
        activeEvents: hide(held(row.market), row.activeEvents),
        busiestMinuteTurns: hide(held(row.market), row.busiestMinuteTurns),
        maxTurnsInFlight: hide(held(row.market), row.maxTurnsInFlight),
        maxBrowsersOpen: hide(held(row.market), row.maxBrowsersOpen),
      };
    }),
    turnStarts: turnStarts.map((row, at) => {
      const shown = market(row.market);
      return {
        row: keyOf(at, [iso(row.bucket), shown]),
        bucket: iso(row.bucket),
        market: shown,
        turns: hide(held(row.market), row.turns),
      };
    }),
    now: gauges.map((point, at) => {
      const shownMarket =
        point.labels.market === undefined || point.labels.market === "none"
          ? null
          : market(point.labels.market);
      const kind = shownKind(point.labels.kind);
      return {
        row: keyOf(at, [point.name, shownMarket, kind]),
        name: point.name,
        market: shownMarket,
        kind,
        value: hide(held(point.labels.market), point.value),
      };
    }),
  };
  return {
    data,
    meta: metaOf(context, {
      populations: input.populations,
      small: isSmall,
      hidden:
        view.buckets.length -
        buckets.length +
        (view.days.length - days.length) +
        (view.turnStarts.length - turnStarts.length) +
        (view.gauges.length - gauges.length),
    }),
  };
}

/** A service class is one of the stack's own, never anything else. */
function serviceOf(value: string | undefined) {
  return value !== undefined &&
    ["agent", "scheduler", "web", "browser", "postgres", "ingress"].includes(
      value
    )
    ? value
    : null;
}

/** A replica's code: its service, a dash and a number, from its container's host name. */
function instanceOf(value: string | undefined) {
  return value !== undefined && /^[a-z]+-\d{1,3}$/u.test(value) ? value : null;
}

/** A short label value from a closed set of kinds and states, or nothing. */
function kindOf(value: string | undefined) {
  return value !== undefined &&
    /^[a-z][a-z0-9_]{0,31}$/u.test(value) &&
    value !== "none"
    ? value
    : null;
}

export async function resourcesAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: { readonly since: Date }
) {
  const view = await resourcesView(database, {
    since: input.since,
    now: context.now,
  });
  const { plane } = context;
  const data: AnswerData<"resources"> = {
    services: view.services.map((service) => ({
      row: service.serviceClass,
      service: service.serviceClass,
      measured: service.measured,
    })),
    // Each row keyed by what it shows, as the traffic answer's are.
    latest: view.latest.map((point, at) => {
      const service = serviceOf(point.labels.class);
      const instance = instanceOf(point.labels.instance);
      const kind = kindOf(point.labels.kind);
      return {
        row: keyOf(at, [point.name, service, instance, kind]),
        name: point.name,
        service,
        instance,
        kind,
        value: point.value,
        at: iso(point.at),
      };
    }),
    cell: view.cell.map((point, at) => {
      const kind = kindOf(point.labels.kind ?? point.labels.class);
      const state = kindOf(point.labels.state);
      return {
        // Its rows are one per class, state and kind, so the key holds each, as checked.
        row: keyOf(at, [
          point.name,
          kindOf(point.labels.class),
          state,
          kindOf(point.labels.kind),
        ]),
        name: point.name,
        kind,
        state,
        value: point.value,
        at: iso(point.at),
      };
    }),
    restarts: view.restarts.map((row, at) => {
      const service = serviceOf(row.labels.class);
      const instance = instanceOf(row.labels.instance);
      const kind = kindOf(row.labels.kind);
      return {
        row: keyOf(at, [service, instance, kind]),
        service,
        instance,
        kind,
        count: row.sum,
      };
    }),
    oomKills: view.oom.map((row, at) => {
      const service = serviceOf(row.labels.class);
      const instance = instanceOf(row.labels.instance);
      return {
        row: keyOf(at, [service, instance]),
        service,
        instance,
        count: row.sum,
      };
    }),
    memoryPeaks: view.peaks.map((row, at) => {
      const service = serviceOf(row.labels.class);
      const instance = instanceOf(row.labels.instance);
      return {
        row: keyOf(at, [service, instance]),
        service,
        instance,
        maxBytes: row.max,
      };
    }),
    browserKills: view.kills.map((row, at) => {
      const kind = kindOf(row.labels.kind);
      return { row: keyOf(at, [kind]), kind, count: row.sum };
    }),
    browserSeconds: view.browserSeconds.map((row, at) => {
      const market = context.tally.shown(
        "market",
        row.labels.market ?? null,
        plane
      );
      return { row: keyOf(at, [market]), market, seconds: row.sum };
    }),
    compute: view.compute.map((row) => {
      const market = context.tally.shown("market", row.market, plane);
      const work = context.tally.shown("work", row.work, plane);
      return {
        row: `${market ?? "-"}|${work ?? "-"}`,
        market,
        work,
        uses: row.uses,
        cpuSeconds: row.cpuSeconds,
        memoryGbSeconds: row.memoryGbSeconds,
        knownMicros: row.knownMicros,
        unknownCalls: row.unknownCalls,
      };
    }),
  };
  return {
    data,
    meta: metaOf(context, {
      populations: ["none"],
      floor: view.compute.some((row) => row.unknownCalls > 0),
    }),
  };
}

// slo, alerts and traces -------------------------------------------------------------------

/** A certificate as an answer shows it: its verdict and everything needed to check it by hand. */
function certificateShown(certificate: SloCertificate) {
  return {
    verdict: certificate.verdict,
    share: certificate.share,
    good: certificate.good,
    total: certificate.total,
    blocks: certificate.blocks,
    designEffect: certificate.designEffect,
    effectiveTotal: certificate.effectiveTotal,
    minRuns: certificate.minRuns,
  };
}

/**
 * Section 6's targets, each with its certificate (SPEED-CERT): the exact count at or under the line
 * by hour, the median's verdict and the tail's where a target has one, "undecided" and "not_enough"
 * as what they are and never as met, and the share at or under the line with its exact interval
 * (SPEED-CERT's `rateOf` interval). The histogram's percentiles stay beside it, as a guide.
 */
export async function sloAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly since: Date;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const floor = await floorOf(database, context, input);
  const scope = scopeOf(floor, input.market);
  const isSmall = small(floor);
  // A cell-wide percentile with a market held back could be that market's own value.
  const percentilesHeld = isSmall || floor.heldBack.length > 0;
  const until = new Date(context.now);
  const targets = await Promise.all(
    sloTargets.map(async (target) => {
      const [sample, blocks] = await Promise.all([
        metricSample(database, {
          name: target.metric,
          labels: { ...target.labels, market: input.market },
          since: input.since,
          until,
          populations: input.populations,
        }),
        // The same exact counts `pnpm ctl slo` reads (OV31), with a small market left out.
        sloHourBlocks(database, {
          objective: target.id,
          market: scope.market,
          heldBack: scope.heldBack,
          since: input.since,
          until,
          populations: input.populations,
        }),
      ]);
      return { target, sample, certificate: certifyTarget(target, blocks) };
    })
  );
  const data: AnswerData<"slo"> = {
    targets: targets.map(({ target, sample, certificate }) => ({
      row: target.id,
      id: target.id,
      unit: target.unit,
      targetP50: target.targetP50,
      samples: percentilesHeld ? 0 : sample.count,
      p50: hide(percentilesHeld, latencyShown(sample.p50, sample.count, 50)),
      p90: hide(percentilesHeld, latencyShown(sample.p90, sample.count, 90)),
      p95: hide(percentilesHeld, latencyShown(sample.p95, sample.count, 95)),
      p99: hide(percentilesHeld, latencyShown(sample.p99, sample.count, 99)),
      estimated: sample.estimated,
      verdict: isSmall ? "no_data" : certificate.median.verdict,
      median: isSmall ? null : certificateShown(certificate.median),
      tail:
        isSmall || certificate.tail === undefined
          ? null
          : {
              ...certificateShown(certificate.tail),
              gates: target.tail?.gates ?? false,
            },
      goodShare: isSmall
        ? null
        : rateShown(certificate.median.good, certificate.median.total),
    })),
  };
  return {
    data,
    meta: metaOf(context, {
      source: "raw_and_rollup",
      populations: input.populations,
      estimated: targets.some(({ sample }) => sample.estimated),
      small: isSmall,
      hidden: isSmall ? targets.length : 0,
    }),
  };
}

/** The labels a served counter carries, besides its market and group: its own and the plane's. */
const counterLabels = [
  "kind",
  "route",
  "outcome",
  "class",
  "state",
  "result",
  "stage",
  "surface",
  "channel",
  "adapter",
] as const;

/** Labels whose codes are the plane's own (checked against its lists, as `/series` checks them). */
const planeLabels: ReadonlySet<string> = new Set(["channel", "adapter"]);

function counterNamesServed() {
  const served: ReadonlySet<string> = new Set(servedMetrics);
  return counterPointNames.filter((name) => served.has(name));
}

/**
 * BG1-I's counters, the dashboard's own data: each served name's points and
 * their sum, and the same by each label it carries, every code checked against its own closed list
 * (`core/telemetry/counters.ts`). Points name nobody, so in a protected view a row needs 20 events
 * from testers and the public behind it, a lone hidden code taking the next smallest with it.
 */
export async function countersAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: {
    readonly since: Date;
    readonly market: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const floor = await floorOf(database, context, input);
  const names = counterNamesServed();
  const labels = new Map(
    counterLabels.map((label) => [
      label,
      names.filter((name) => {
        // A name of this round carries a plane label where its list says the plane's own.
        const list = counterLabelList(name, label);
        return list === undefined ? planeLabels.has(label) : list.length > 0;
      }),
    ])
  );
  const read = await counterTotals(database, {
    ...scopeOf(floor, input.market),
    names,
    labels,
    since: input.since,
    until: new Date(context.now),
    // A point that says no group is the deployment's own, and is about nobody.
    populations: [...input.populations, "none"],
  });
  const isSmall = small(floor);
  let hidden = 0;
  const data: AnswerData<"counters"> = {
    names: names.map((name) => {
      const total = read.totals.find((row) => row.name === name);
      const points = total?.points ?? 0;
      const own = read.byLabel.filter((row) => row.name === name);
      const coded = own.map((row) => {
        const list = counterLabelList(name, row.label);
        let code: string | null;
        if (list === undefined) {
          code = context.tally.shown(row.label, row.code, context.plane);
        } else if (row.code === "none" || list.includes(row.code)) {
          code = row.code;
        } else {
          // Off its own list: the hub drops these, so one here is held back and pages (AL8).
          context.tally.suppressed += 1;
          context.tally.canary += 1;
          code = null;
        }
        return { row, code };
      });
      const rowFloor = rowsShown(floor, coded, {
        protectedOf: ({ row }) => row.protectedPoints,
      });
      hidden += rowFloor.hidden;
      return {
        row: name,
        name,
        small: isSmall,
        points: hide(isSmall, points),
        sum: hide(
          isSmall,
          eventFigure(floor, total?.protectedPoints ?? 0, total?.sum ?? null)
        ),
        labels: coded.map(({ row, code }, index) => {
          const held = isSmall || !rowFloor.shows(index);
          return {
            row: keyOf(index, [row.label, code]),
            label: row.label,
            code,
            small: held,
            points: hide(held, row.points),
            sum: hide(held, row.sum),
          };
        }),
      };
    }),
  };
  return {
    data,
    meta: metaOf(context, {
      populations: input.populations,
      small: isSmall,
      hidden: isSmall ? names.length : hidden,
    }),
  };
}

export async function alertsAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: { readonly since: Date }
) {
  const [firing, history, historyCount, verdicts] = await Promise.all([
    firingAlerts(database),
    alertHistory(database, { since: input.since, limit: 200 }),
    alertEventCount(database, { since: input.since }),
    alertVerdictCounts(database),
  ]);
  const data: AnswerData<"alerts"> = {
    firing: firingRows(firing),
    // Every event in the window, counted, where `history` lists the newest 200 of them.
    historyCount,
    history: history.map((event) => ({
      row: event.id,
      rule: event.rule,
      scope: event.scope,
      kind: event.kind,
      severity: event.severity,
      at: iso(event.at),
      value: event.value,
      inhibited: event.inhibited,
      verdict: event.verdict,
    })),
    rules: alertRules.map((rule) => ({
      row: rule.id,
      rule: rule.id,
      name: rule.name,
      kind: rule.kind,
    })),
    // Each rule's precision from the founders' verdicts (TP-VERDICT-COLUMN): Wilson's interval
    // once 10 are judged real or false, and nothing said before that.
    precision: alertRules.map((rule) => {
      const counted = verdicts.find((row) => row.rule === rule.id);
      const read = counted ? alertPrecision(counted) : undefined;
      return {
        row: rule.id,
        rule: rule.id,
        real: counted?.real ?? 0,
        falseAlarm: counted?.falseAlarm ?? 0,
        unsure: counted?.unsure ?? 0,
        precision: read
          ? {
              share: read.share,
              low: read.low,
              high: read.high,
              judged: read.judged,
            }
          : null,
      };
    }),
  };
  return { data, meta: metaOf(context, { source: "alerts", populations: [] }) };
}

export async function tracesAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, context: ViewContext) {
  const traces = await listRecentTraces(database);
  const data: AnswerData<"traces"> = {
    traces: traces.flatMap((trace) =>
      /^[a-f0-9]{32}$/u.test(trace.traceId)
        ? [
            {
              row: trace.traceId,
              traceId: trace.traceId,
              startedAt: iso(trace.startedAt),
              spans: trace.spans,
            },
          ]
        : []
    ),
  };
  return { data, meta: metaOf(context, { populations: [] }) };
}

/**
 * A span's attributes for its timeline: the sanitizer's own allow-list of names and values first,
 * as the console's trace page reads them, then every value that has a closed list of its own
 * checked against it. An id has no list to be on, and passes on the pattern alone.
 */
function attributesShown(
  context: ViewContext,
  attributes: Readonly<Record<string, string | number | boolean>>
) {
  const { clean, unknownNames, suspectValues } = sanitizeAttributes(attributes);
  context.tally.suppressed += unknownNames + suspectValues;
  const shown: Record<string, string | number | boolean> = {};
  for (const [name, value] of Object.entries(clean)) {
    // Every list here is a list of codes: a number or a flag under such a name is not one.
    if (!hasClosedList(name, context.plane)) {
      shown[name] = value;
      continue;
    }
    const checked = context.tally.shown(name, String(value), context.plane);
    if (checked !== null) shown[name] = checked;
  }
  return shown;
}

/** One trace's timeline, through the same closed lists as everything else. */
export async function traceAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  context: ViewContext,
  input: { readonly traceId: string }
) {
  const timeline = await readTraceTimeline(database, input.traceId);
  const { plane } = context;
  const data: AnswerData<"traces/{id}"> = {
    traceId: input.traceId,
    spans: timeline.spans.map((span) => ({
      row: span.spanId,
      spanId: /^[a-f0-9]{16}$/u.test(span.spanId) ? span.spanId : "hidden",
      parentSpanId:
        span.parentSpanId !== null && /^[a-f0-9]{16}$/u.test(span.parentSpanId)
          ? span.parentSpanId
          : null,
      name: context.tally.shown("span_name", span.name, plane) ?? "hidden",
      startedAt: iso(span.startedAt),
      durationMs: span.durationMs,
      outcome: context.tally.shown("outcome", span.outcome, plane),
      errorTag: context.tally.shown("error_tag", span.errorTag, plane),
      attributes: attributesShown(context, span.attributes),
    })),
    delivered: timeline.delivered.map((row) => ({
      row: row.id,
      at: iso(row.at),
      channel: context.tally.shown("channel", row.channel, plane),
      kind: kindOf(row.kind),
      outcome: kindOf(row.outcome),
    })),
    sources: timeline.sources.map((row) => ({
      row: row.id,
      fetchedAt: iso(row.fetchedAt),
      sourceKind: kindOf(row.sourceKind),
      tainted: row.tainted === 1,
    })),
    decisions: timeline.decisions.map((row) => ({
      row: row.id,
      at: iso(row.createdAt),
      port: context.tally.shown("port", row.port, plane),
      adapter: context.tally.shown("adapter", row.adapter, plane),
      outcome: kindOf(row.outcome),
      rule: kindOf(row.rule ?? undefined),
    })),
  };
  return { data, meta: metaOf(context, { populations: [] }) };
}
