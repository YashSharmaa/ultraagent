/**
 * Money, read (plan 3.3.6, decision OV31): one function per number, called by `/ops/cost`,
 * `pnpm ctl cost` and the operator API alike, so they can never disagree. Every grouping reads
 * `cost_daily`, which holds every call, traced or not, except `user` and `identity`, which read
 * the ledger's person and subject columns. A person is never named here: a row for one carries
 * its ref only as far as the caller, which shows an alias scoped to that one sitting or run.
 *
 * Nothing here imports a model port, and nothing it reads goes to one (OV25).
 */
import { and, gte, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Population } from "@core/telemetry/population";
import { costLedger } from "../../schema/audit";
import { costDaily, costMonthly } from "../../schema/costs";
import type { AuditDatabase } from "../audit/ledger";
import { utcDayOf } from "../cost";
import { marketsWhere, protectedGroups, protectedRow } from "./scope";

/** What `--by` and `?by=` take. `user` is a person; `identity` one channel identity. */
export const costGroupings = [
  "user",
  "identity",
  "market",
  "adapter",
  "model",
  "work",
  "kind",
  "port",
  "route",
  "attempt",
  "population",
  "day",
] as const;
export type CostGrouping = (typeof costGroupings)[number];

export function isCostGrouping(value: string): value is CostGrouping {
  return costGroupings.some((grouping) => grouping === value);
}

/** The filters every grouping takes. Each is a closed code, checked by its caller. */
export interface CostQuery {
  readonly since: Date;
  readonly until?: Date | undefined;
  readonly by: CostGrouping;
  readonly market?: string | undefined;
  readonly port?: string | undefined;
  readonly kind?: string | undefined;
  readonly adapter?: string | undefined;
  /** The populations counted. Left out, every population is. */
  readonly populations?: readonly Population[] | undefined;
  /** For a cell-wide read, the markets it leaves out, each too small alone (TP-SMALL-CELLS). */
  readonly heldBack?: readonly string[] | undefined;
  /** Markets whose testers and public are protected: each row says how many calls came from them. */
  readonly serving?: readonly string[] | undefined;
}

interface CostRowTotal {
  /** The group's code, or a person's or identity's ref, which never reaches a page as itself. */
  readonly group: string;
  readonly knownMicros: number;
  /** Calls nobody could price that count against a ceiling. */
  readonly unknownCalls: number;
  /** Calls that came back with nothing at all. */
  readonly noResponseCalls: number;
  readonly calls: number;
  /** Calls from testers and the public in a market that serves them: what a floor applies to. */
  readonly protectedCalls: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly audioSeconds: number;
  readonly cpuSeconds: number;
  readonly memoryGbSeconds: number;
}

export interface CostBreakdown {
  readonly rows: readonly CostRowTotal[];
  /** True whenever a call in the window could not be priced: every total is then a floor. */
  readonly floor: boolean;
  /** Rows whose person was not on their trace and took their identity's ref instead. */
  readonly personFallbackCalls: number;
  readonly source: "cost_daily" | "cost_ledger";
}

const dailyColumns = {
  market: costDaily.market,
  adapter: costDaily.adapter,
  model: costDaily.model,
  work: costDaily.work,
  kind: costDaily.kind,
  port: costDaily.port,
  route: costDaily.route,
  attempt: costDaily.attempt,
  population: costDaily.population,
  day: costDaily.day,
} as const;

const sumOf = (column: SQL | AnyPgColumn) =>
  sql<string>`COALESCE(sum(${column}), 0)`;

function toTotal(row: Record<string, string | null>): CostRowTotal {
  return {
    group: row.group ?? "none",
    knownMicros: Number(row.knownMicros),
    unknownCalls: Number(row.unknownCalls),
    noResponseCalls: Number(row.noResponseCalls),
    calls: Number(row.calls),
    protectedCalls: Number(row.protectedCalls ?? 0),
    inputTokens: Number(row.inputTokens),
    cachedTokens: Number(row.cachedTokens),
    cacheWriteTokens: Number(row.cacheWriteTokens),
    outputTokens: Number(row.outputTokens),
    reasoningTokens: Number(row.reasoningTokens),
    audioSeconds: Number(row.audioSeconds),
    cpuSeconds: Number(row.cpuSeconds),
    memoryGbSeconds: Number(row.memoryGbSeconds),
  };
}

function byDay(query: CostQuery) {
  return and(
    gte(costDaily.day, utcDayOf(query.since.getTime())),
    query.until
      ? lt(costDaily.day, utcDayOf(query.until.getTime()))
      : undefined,
    marketsWhere(costDaily.market, {
      market: query.market,
      heldBack: query.heldBack,
    }),
    query.port ? sql`${costDaily.port} = ${query.port}` : undefined,
    query.kind ? sql`${costDaily.kind} = ${query.kind}` : undefined,
    query.adapter ? sql`${costDaily.adapter} = ${query.adapter}` : undefined,
    query.populations
      ? inArray(costDaily.population, [...query.populations])
      : undefined
  );
}

function byCall(query: CostQuery) {
  return and(
    gte(costLedger.at, query.since),
    query.until ? lt(costLedger.at, query.until) : undefined,
    marketsWhere(costLedger.market, {
      market: query.market,
      heldBack: query.heldBack,
    }),
    query.port ? sql`${costLedger.port} = ${query.port}` : undefined,
    query.kind ? sql`${costLedger.kind} = ${query.kind}` : undefined,
    query.adapter ? sql`${costLedger.adapter} = ${query.adapter}` : undefined,
    query.populations
      ? inArray(costLedger.population, [...query.populations])
      : undefined
  );
}

/**
 * Spend per whatever an operator asks, with what could not be priced counted beside it. From
 * `cost_daily` inside its 35 days; per person or identity, from the ledger, which keeps 13 months.
 */
export async function costBreakdown<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  query: CostQuery
): Promise<CostBreakdown> {
  if (query.by === "user" || query.by === "identity") {
    const column =
      query.by === "user" ? costLedger.personRef : costLedger.subjectRef;
    const unknown = sql`${costLedger.costMicros} IS NULL`;
    const rows = await database
      .select({
        group: sql<string | null>`${column}`,
        knownMicros: sumOf(costLedger.costMicros),
        unknownCalls: sql<string>`count(*) FILTER (WHERE ${unknown} AND ${costLedger.unknownReason} <> 'no_response')`,
        noResponseCalls: sql<string>`count(*) FILTER (WHERE ${unknown} AND ${costLedger.unknownReason} = 'no_response')`,
        calls: sql<string>`count(*)`,
        protectedCalls: sql<string>`count(*) FILTER (WHERE ${protectedRow(costLedger.market, costLedger.population, query.serving)})`,
        inputTokens: sumOf(costLedger.inputTokens),
        cachedTokens: sumOf(costLedger.cachedTokens),
        cacheWriteTokens: sumOf(costLedger.cacheWriteTokens),
        outputTokens: sumOf(costLedger.outputTokens),
        reasoningTokens: sumOf(costLedger.reasoningTokens),
        audioSeconds: sumOf(costLedger.audioSeconds),
        cpuSeconds: sumOf(costLedger.cpuSeconds),
        memoryGbSeconds: sumOf(costLedger.memoryGbSeconds),
      })
      .from(costLedger)
      .where(and(byCall(query), sql`${column} IS NOT NULL`))
      .groupBy(column)
      .orderBy(sql`COALESCE(sum(${costLedger.costMicros}), 0) DESC`);
    const totals = rows.map((row) => toTotal(row));
    return {
      rows: totals,
      floor: totals.some((row) => row.unknownCalls > 0),
      personFallbackCalls: 0,
      source: "cost_ledger",
    };
  }
  const column = dailyColumns[query.by];
  const rows = await database
    .select({
      group: sql<string | null>`${column}`,
      knownMicros: sumOf(costDaily.knownMicros),
      unknownCalls: sumOf(costDaily.unknownCalls),
      noResponseCalls: sumOf(costDaily.noResponseCalls),
      calls: sumOf(costDaily.calls),
      protectedCalls: sql<string>`COALESCE(sum(${costDaily.calls}) FILTER (WHERE ${protectedRow(costDaily.market, costDaily.population, query.serving)}), 0)`,
      inputTokens: sumOf(costDaily.inputTokens),
      cachedTokens: sumOf(costDaily.cachedTokens),
      cacheWriteTokens: sumOf(costDaily.cacheWriteTokens),
      outputTokens: sumOf(costDaily.outputTokens),
      reasoningTokens: sumOf(costDaily.reasoningTokens),
      audioSeconds: sumOf(costDaily.audioSeconds),
      cpuSeconds: sumOf(costDaily.cpuSeconds),
      memoryGbSeconds: sumOf(costDaily.memoryGbSeconds),
      fallback: sumOf(costDaily.personFallbackCalls),
    })
    .from(costDaily)
    .where(byDay(query))
    .groupBy(column)
    .orderBy(sql`COALESCE(sum(${costDaily.knownMicros}), 0) DESC`);
  const totals = rows.map((row) => toTotal(row));
  return {
    rows: totals,
    floor: totals.some((row) => row.unknownCalls > 0),
    personFallbackCalls: rows.reduce(
      (sum, row) => sum + Number(row.fallback),
      0
    ),
    source: "cost_daily",
  };
}

/**
 * The populations a turn-by-turn read may count (SXS4-4): the founders' own runs and synthetic ones.
 * A tester's or the public's turns, one by one with their times, would single a person out, which
 * no floor can stop (TP-SMALL-CELLS), so they are never read this way.
 */
export const turnPopulations = [
  "founder",
  "synthetic",
] as const satisfies readonly Population[];
export type TurnPopulation = (typeof turnPopulations)[number];

export function isTurnPopulation(value: string): value is TurnPopulation {
  return turnPopulations.some((population) => population === value);
}

/** One kind of call within a turn: by port, adapter, route, model and attempt. */
interface TurnCalls {
  readonly port: string;
  readonly adapter: string;
  readonly kind: string;
  readonly route: string | null;
  readonly model: string | null;
  readonly attempt: string | null;
  readonly firstAt: string;
  readonly calls: number;
  /** Calls nobody could price that count against a ceiling, as the ledger's other reads count them. */
  readonly unknownCalls: number;
  readonly knownMicros: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

/** One turn: the trace its message began, when its first call ended, and every call it made. */
export interface TurnCost {
  /** Null for the calls no trace carried, which are one group of their own, read last. */
  readonly traceId: string | null;
  readonly firstAt: string;
  readonly calls: readonly TurnCalls[];
}

/**
 * Which routes and models served each turn in a window, from the ledger, which holds every billed
 * call with its trace, route and model (SXS4-4): the next acceptance run reads which model answered
 * each of its turns here, with no conversation read. The founders' own and synthetic runs alone
 * (`turnPopulations`). Turns in the order their first call ended; calls inside one by that too.
 */
export async function costByTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  query: {
    readonly since: Date;
    readonly until?: Date | undefined;
    readonly market?: string | undefined;
    readonly populations: readonly TurnPopulation[];
  }
): Promise<readonly TurnCost[]> {
  const firstAt = sql<string>`to_char(min(${costLedger.at}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
  const rows = await database
    .select({
      traceId: costLedger.traceId,
      port: costLedger.port,
      adapter: costLedger.adapter,
      kind: costLedger.kind,
      route: costLedger.route,
      model: costLedger.model,
      attempt: costLedger.attempt,
      firstAt,
      calls: sql<string>`count(*)`,
      unknownCalls: sql<string>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL AND ${costLedger.unknownReason} <> 'no_response')`,
      knownMicros: sumOf(costLedger.costMicros),
      inputTokens: sumOf(costLedger.inputTokens),
      cachedTokens: sumOf(costLedger.cachedTokens),
      outputTokens: sumOf(costLedger.outputTokens),
      reasoningTokens: sumOf(costLedger.reasoningTokens),
    })
    .from(costLedger)
    .where(
      and(
        gte(costLedger.at, query.since),
        query.until ? lt(costLedger.at, query.until) : undefined,
        marketsWhere(costLedger.market, { market: query.market }),
        inArray(costLedger.population, [...query.populations])
      )
    )
    .groupBy(
      costLedger.traceId,
      costLedger.port,
      costLedger.adapter,
      costLedger.kind,
      costLedger.route,
      costLedger.model,
      costLedger.attempt
    )
    .orderBy(sql`min(${costLedger.at})`);
  const turns = new Map<string | null, TurnCalls[]>();
  for (const row of rows) {
    const calls = turns.get(row.traceId) ?? [];
    calls.push({
      port: row.port,
      adapter: row.adapter,
      kind: row.kind,
      route: row.route,
      model: row.model,
      attempt: row.attempt,
      firstAt: row.firstAt,
      calls: Number(row.calls),
      unknownCalls: Number(row.unknownCalls),
      knownMicros: Number(row.knownMicros),
      inputTokens: Number(row.inputTokens),
      cachedTokens: Number(row.cachedTokens),
      outputTokens: Number(row.outputTokens),
      reasoningTokens: Number(row.reasoningTokens),
    });
    turns.set(row.traceId, calls);
  }
  const traced = [...turns.entries()].flatMap(([traceId, calls]) =>
    traceId === null
      ? []
      : [{ traceId, firstAt: calls[0]?.firstAt ?? "", calls }]
  );
  const untraced = turns.get(null);
  return [
    ...traced.toSorted((left, right) =>
      left.firstAt.localeCompare(right.firstAt)
    ),
    ...(untraced === undefined
      ? []
      : [
          {
            traceId: null,
            firstAt: untraced[0]?.firstAt ?? "",
            calls: untraced,
          },
        ]),
  ];
}

/** A `cost_daily` column a split's rows are keyed by. */
export type FoldedColumn = keyof typeof dailyColumns;

/**
 * How many accounts stand behind each row of a split, as far as the nightly fold can say: the most
 * testers and public behind its key on any folded day the span holds whole, in a market that
 * serves them (TP-SMALL-CELLS; telemetry-privacy I5). It is never summed across days or keys, so it
 * can only be fewer than the truth. A row with no folded day inside the span has no count, and a
 * floor counts that as too few. Read from `cost_daily.accounts`, which `ops_reader` may read; who
 * they are never leaves the fold.
 */
export async function foldedAccountsBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly from: Date;
    readonly until: Date;
    readonly columns: readonly FoldedColumn[];
    readonly serving: readonly string[];
    readonly heldBack?: readonly string[] | undefined;
    readonly market?: string | undefined;
  }
): Promise<ReadonlyMap<string, number>> {
  const dayMs = 24 * 60 * 60 * 1000;
  const first = utcDayOf(Math.ceil(input.from.getTime() / dayMs) * dayMs);
  // The last day that has ended by `until`.
  const last = utcDayOf(
    Math.floor(input.until.getTime() / dayMs) * dayMs - dayMs
  );
  if (
    input.serving.length === 0 ||
    first > last ||
    input.columns.length === 0
  ) {
    return new Map();
  }
  const key = sql<string>`concat_ws('|', ${sql.join(
    input.columns.map((column) => sql`${dailyColumns[column]}`),
    sql`, `
  )})`;
  const rows = await database
    .select({
      key,
      accounts: sql<number>`max(${costDaily.accounts})::int`,
    })
    .from(costDaily)
    .where(
      and(
        gte(costDaily.day, first),
        lte(costDaily.day, last),
        isNotNull(costDaily.accounts),
        inArray(costDaily.population, [...protectedGroups]),
        inArray(costDaily.market, [...input.serving]),
        marketsWhere(costDaily.market, {
          market: input.market,
          heldBack: input.heldBack,
        })
      )
    )
    .groupBy(sql`1`);
  return new Map(rows.map((row) => [row.key, row.accounts]));
}

/**
 * A ref shown as an alias scoped to one sitting or one run of ctl, in order of spend: `person 1`
 * spent most. The same ref gets a different alias next time, so an alias names nobody (B7).
 */
export function aliasesFor(
  refs: readonly string[],
  noun: "person" | "identity"
) {
  const aliases = new Map<string, string>();
  for (const ref of refs) {
    if (!aliases.has(ref)) {
      aliases.set(ref, `${noun} ${String(aliases.size + 1)}`);
    }
  }
  return aliases;
}

/**
 * The cell's totals for one month by adapter, from `cost_daily` while it lasts and from
 * `cost_monthly` after: what the reconciliation compares with an invoice. An erasure never
 * changes these, because a person's share moves to the `erased` row (OV4).
 */
export async function monthTotalsByAdapter<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, month: string) {
  const [year = 1970, monthNumber = 1] = month.split("-").map(Number);
  const first = `${month}-01`;
  const next = new Date(Date.UTC(year, monthNumber, 1))
    .toISOString()
    .slice(0, 10);
  const daily = await database
    .select({
      adapter: costDaily.adapter,
      knownMicros: sumOf(costDaily.knownMicros),
      unknownCalls: sumOf(costDaily.unknownCalls),
      days: sql<string>`count(DISTINCT ${costDaily.day})`,
    })
    .from(costDaily)
    .where(and(gte(costDaily.day, first), lt(costDaily.day, next)))
    .groupBy(costDaily.adapter);
  const monthly = await database
    .select({
      adapter: costMonthly.adapter,
      knownMicros: sumOf(costMonthly.knownMicros),
      unknownCalls: sumOf(costMonthly.unknownCalls),
    })
    .from(costMonthly)
    .where(sql`${costMonthly.month} = ${month}`)
    .groupBy(costMonthly.adapter);
  // A folded month is whole; a month still inside `cost_daily` is read from there.
  const source = monthly.length > 0 ? "cost_monthly" : "cost_daily";
  const rows = (monthly.length > 0 ? monthly : daily).map((row) => ({
    adapter: row.adapter,
    knownMicros: Number(row.knownMicros),
    unknownCalls: Number(row.unknownCalls),
  }));
  return { source, rows } as const;
}
