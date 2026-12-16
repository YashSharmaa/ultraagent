/**
 * The cost ledger and what a ceiling reads. One row per billed try, and a cost nobody could
 * work out stays null beside its reason, so a total can always say how much of itself it
 * does not know. The window row and the day's sum are updated with the ledger row, in one
 * transaction, so `cost_daily` is exactly once by construction (decision OV4).
 */
import { and, eq, gte, lt, lte, sql } from "drizzle-orm";
import type { AnyPgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { artifactSetPattern } from "@core/control-plane/registry/types";
import { noResponseReason } from "@core/ports/common";
import { isPopulation } from "@core/telemetry/population";
import { modelCode } from "@core/telemetry/sanitize";
import type { Population } from "@core/telemetry/population";
import { countsAgainstCeiling, spendWindowStart } from "@core/telemetry/spend";
import type { SpendTotal } from "@core/telemetry/spend";
import { erasedWork, workFamilyOf, workOfCall } from "@core/telemetry/work";
import { usageIdentityRef } from "@shared/identity/usage-ref";
import { costLedger, costSpendWindows } from "../schema/audit";
import { costDaily, costMonthly } from "../schema/costs";
import { conversationMessages } from "../schema/messaging";
import { backgroundTasks } from "../schema/tasks";
import { usageAccounts } from "../schema/usage";
import type { AuditDatabase } from "./audit/ledger";

export interface CostRow {
  readonly at: number;
  readonly traceId?: string | undefined;
  readonly subjectRef?: string | undefined;
  readonly market: string;
  readonly port: string;
  readonly adapter: string;
  readonly kind: string;
  readonly model?: string | undefined;
  readonly route?: string | undefined;
  readonly attempt?: string | undefined;
  readonly inputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly audioSeconds?: number | undefined;
  readonly calls?: number | undefined;
  readonly costMicros?: number | undefined;
  readonly unknownReason?: string | undefined;
  readonly providerResponseId?: string | undefined;
  /** What the call served, from its trace. Checked against the closed list here. */
  readonly work?: string | undefined;
  /** Which group it came from, from its trace (OV26). */
  readonly population?: string | undefined;
  /** The person, under the usage purpose key, from its trace. Never on a span (OV27). */
  readonly personRef?: string | undefined;
  /** The prompt registry's version set the call used (design 7). Kept only as its closed code. */
  readonly artifactSet?: string | undefined;
  /** A machine's use, for a `compute` row (plan 6.4). */
  readonly cpuSeconds?: number | undefined;
  readonly memoryGbSeconds?: number | undefined;
  /** Epoch ms. The window this row counts towards, for whoever has a ceiling. */
  readonly windowStarts: readonly number[];
}

/** What the writer knows that a row may not carry. */
export interface CostRowContext {
  /**
   * The population of a subject in a market, for a row whose trace said none: the composition
   * knows INTERNAL_SUBJECTS and where each market stands, and this layer does not.
   */
  readonly populationOf?:
    | ((subjectRef: string, market: string) => Population | Promise<Population>)
    | undefined;
}

const none = "none";
const refPattern = /^[a-f0-9]{16,64}$/u;

/**
 * An identity's usage ref, or nothing where no subject key is set: then no usage row can have
 * been written for it either, and the cost row is written without a person rather than lost.
 */
function identityRefOrNothing(subjectRef: string) {
  try {
    return usageIdentityRef(subjectRef);
  } catch {
    return undefined;
  }
}

/** The UTC day of an instant, as `YYYY-MM-DD`. Money uses UTC days, as the spend windows do. */
export function utcDayOf(at: number) {
  return new Date(at).toISOString().slice(0, 10);
}

async function populationFor(
  row: CostRow,
  context: CostRowContext
): Promise<Population> {
  if (isPopulation(row.population)) return row.population;
  if (!row.subjectRef) return "none";
  // A dimension is never why a cost row was lost: unread, it is the group every view counts.
  const resolved = await Promise.resolve(
    context.populationOf?.(row.subjectRef, row.market)
  ).catch(() => undefined);
  return resolved ?? "tester";
}

/** One row of `cost_daily`'s sums, from one ledger row. */
function sumsOf(row: CostRow) {
  const unknown = row.costMicros === undefined;
  return {
    knownMicros: row.costMicros ?? 0,
    unknownCalls:
      unknown && countsAgainstCeiling(row.unknownReason ?? "unpriced") ? 1 : 0,
    noResponseCalls: unknown && row.unknownReason === noResponseReason ? 1 : 0,
    calls: 1,
    inputTokens: row.inputTokens ?? 0,
    cachedTokens: row.cachedTokens ?? 0,
    cacheWriteTokens: row.cacheWriteTokens ?? 0,
    outputTokens: row.outputTokens ?? 0,
    reasoningTokens: row.reasoningTokens ?? 0,
    audioSeconds: row.audioSeconds ?? 0,
    cpuSeconds: row.cpuSeconds ?? 0,
    memoryGbSeconds: row.memoryGbSeconds ?? 0,
  };
}

type Sums = ReturnType<typeof sumsOf>;

/** `cost_daily`'s columns added to, or taken from when `sign` is -1. */
function addSums(sums: Sums, sign: 1 | -1 = 1) {
  const plus = (column: AnyPgColumn, value: number) =>
    sql`${column} + ${sign * value}`;
  return {
    knownMicros: plus(costDaily.knownMicros, sums.knownMicros),
    unknownCalls: plus(costDaily.unknownCalls, sums.unknownCalls),
    noResponseCalls: plus(costDaily.noResponseCalls, sums.noResponseCalls),
    calls: plus(costDaily.calls, sums.calls),
    inputTokens: plus(costDaily.inputTokens, sums.inputTokens),
    cachedTokens: plus(costDaily.cachedTokens, sums.cachedTokens),
    cacheWriteTokens: plus(costDaily.cacheWriteTokens, sums.cacheWriteTokens),
    outputTokens: plus(costDaily.outputTokens, sums.outputTokens),
    reasoningTokens: plus(costDaily.reasoningTokens, sums.reasoningTokens),
    audioSeconds: plus(costDaily.audioSeconds, sums.audioSeconds),
    cpuSeconds: plus(costDaily.cpuSeconds, sums.cpuSeconds),
    memoryGbSeconds: plus(costDaily.memoryGbSeconds, sums.memoryGbSeconds),
  };
}

const dailyKey = [
  costDaily.day,
  costDaily.market,
  costDaily.population,
  costDaily.work,
  costDaily.port,
  costDaily.adapter,
  costDaily.kind,
  costDaily.model,
  costDaily.route,
  costDaily.attempt,
];

export async function recordCost<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  row: CostRow,
  context: CostRowContext = {}
) {
  const {
    at,
    windowStarts,
    costMicros,
    unknownReason,
    work: stamped,
    population: _population,
    personRef: carried,
    model: named,
    artifactSet: stampedSet,
    ...rest
  } = row;
  // A code or nothing: the column's own check refuses anything else, and a row is never lost to it.
  const artifactSet =
    stampedSet !== undefined && artifactSetPattern.test(stampedSet)
      ? stampedSet
      : null;
  // A model id is held as a code, a slash read as a colon, or the row is refused (decision BM6).
  const model = named === undefined ? undefined : modelCode(named);
  const work = workOfCall({
    stamped,
    route: row.route,
    kind: row.kind,
    hasSubject: row.subjectRef !== undefined,
  });
  const population = await populationFor(row, context);
  await database.transaction(async (transaction) => {
    // The person rides on the trace. Where it did not, the identity's own ref stands in, and its
    // usage row says which person that identity belongs to, if the counts have seen them (OV27).
    let personRef =
      carried !== undefined && refPattern.test(carried) ? carried : undefined;
    let fellBack = 0;
    const identityRef =
      personRef === undefined && row.subjectRef
        ? identityRefOrNothing(row.subjectRef)
        : undefined;
    if (identityRef !== undefined) {
      const [known] = await transaction
        .select({ personRef: usageAccounts.personRef })
        .from(usageAccounts)
        .where(eq(usageAccounts.identityRef, identityRef))
        .limit(1);
      personRef = known?.personRef ?? identityRef;
      fellBack = known ? 0 : 1;
    }
    await transaction.insert(costLedger).values({
      ...rest,
      model,
      at: new Date(at),
      costMicros: costMicros ?? null,
      unknownReason:
        costMicros === undefined ? (unknownReason ?? "unpriced") : null,
      work,
      population,
      personRef: personRef ?? null,
      artifactSet,
    });
    const sums = sumsOf(row);
    await transaction
      .insert(costDaily)
      .values({
        day: utcDayOf(at),
        market: row.market,
        population,
        work,
        port: row.port,
        adapter: row.adapter,
        kind: row.kind,
        model: model ?? none,
        route: row.route ?? none,
        attempt: row.attempt ?? none,
        ...sums,
        personFallbackCalls: fellBack,
      })
      .onConflictDoUpdate({
        target: dailyKey,
        set: {
          ...addSums(sums),
          personFallbackCalls: sql`${costDaily.personFallbackCalls} + ${fellBack}`,
        },
      });
    if (!row.subjectRef) return;
    const known = costMicros ?? 0;
    const unknown =
      costMicros === undefined && countsAgainstCeiling(unknownReason) ? 1 : 0;
    // On the 1st a day and its month start at the same instant: one row, counted once, or the
    // ceiling would read that day's spend twice. Each row is stamped with the call's own time and
    // the account's group, which is what the operator API's floor counts (TP-SMALL-CELLS).
    /* oxlint-disable eslint/no-await-in-loop -- At most a day and a month, on one connection. */
    for (const windowStart of new Set(windowStarts)) {
      await transaction
        .insert(costSpendWindows)
        .values({
          subjectRef: row.subjectRef,
          market: row.market,
          windowStart: new Date(windowStart),
          knownMicros: known,
          unknownCalls: unknown,
          population,
          updatedAt: new Date(at),
        })
        .onConflictDoUpdate({
          target: [
            costSpendWindows.subjectRef,
            costSpendWindows.market,
            costSpendWindows.windowStart,
          ],
          set: {
            knownMicros: sql`${costSpendWindows.knownMicros} + ${known}`,
            unknownCalls: sql`${costSpendWindows.unknownCalls} + ${unknown}`,
            population,
            updatedAt: sql`greatest(${costSpendWindows.updatedAt}, ${new Date(at).toISOString()}::timestamptz)`,
          },
        });
    }
    /* oxlint-enable eslint/no-await-in-loop */
  });
}

export async function readSpendWindow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly subjectRef: string;
    readonly market: string;
    readonly windowStart: number;
  }
): Promise<SpendTotal> {
  const [row] = await database
    .select({
      knownMicros: costSpendWindows.knownMicros,
      unknownCalls: costSpendWindows.unknownCalls,
    })
    .from(costSpendWindows)
    .where(
      and(
        eq(costSpendWindows.subjectRef, input.subjectRef),
        eq(costSpendWindows.market, input.market),
        eq(costSpendWindows.windowStart, new Date(input.windowStart))
      )
    )
    .limit(1);
  return row ?? { knownMicros: 0, unknownCalls: 0 };
}

/** How long `cost_daily` keeps a day: the source for money inside this window. */
const costDailyKeptDays = 35;

/**
 * Someone asked for everything to go. Their ledger rows hold nothing but a hash and sums, and go.
 * Their share of each day's sums inside `cost_daily`'s window moves, in the same transaction, to
 * a coarse row for that day, adapter and kind whose market, population, work, model, route and
 * attempt all say `erased`: totals by cell, adapter and kind stay whole for reconciliation, and
 * nothing singles them out (OV4).
 *
 * With `until`, the second pass's reach (A2S2): only a ledger row whose work was at or before that
 * instant, and a spend window that had started by then. A row carries its work's own time however
 * late a replica lands it, so a pass that runs days late still finds every late row and leaves
 * what a person who came back has spent since.
 *
 * With `cameBackAfter`, the deletion's own closing time (SXS4-3): a row of a turn a message of
 * theirs began after it, or of a job started after it, is theirs since they came back, and stays,
 * however soon after the deletion it came. Only that message's or that job's row proves it, by the
 * trace it carries: a row with no trace, or whose message or job is gone or came before, goes as
 * before. Each spend window the pass took is then counted again from the ledger rows still under
 * their hash, so their ceiling sees what they spend. A reset twenty-five minutes before an
 * acceptance run had taken every chat turn of the run, the reply route's included, from the
 * ledger.
 */
export async function eraseSubjectCost<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  subjectRef: string,
  input: {
    readonly personRef?: string | undefined;
    readonly now?: Date;
    readonly until?: Date | undefined;
    readonly cameBackAfter?: Date | undefined;
  } = {}
) {
  const windows = await database
    .delete(costSpendWindows)
    .where(
      and(
        eq(costSpendWindows.subjectRef, subjectRef),
        input.until === undefined
          ? undefined
          : lte(costSpendWindows.windowStart, input.until)
      )
    )
    .returning({
      market: costSpendWindows.market,
      windowStart: costSpendWindows.windowStart,
    });
  const theirs = and(
    input.personRef
      ? sql`(${costLedger.subjectRef} = ${subjectRef} OR ${costLedger.personRef} = ${input.personRef})`
      : eq(costLedger.subjectRef, subjectRef),
    input.until === undefined ? undefined : lte(costLedger.at, input.until),
    input.cameBackAfter === undefined
      ? undefined
      : sql`NOT (${begunAfter(input.cameBackAfter)})`
  );
  const since = utcDayOf(
    (input.now?.getTime() ?? Date.now()) - costDailyKeptDays * 86_400_000
  );
  const moving = await database
    .select({
      day: sql<string>`to_char(${costLedger.at} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
      market: costLedger.market,
      population: costLedger.population,
      work: costLedger.work,
      port: costLedger.port,
      adapter: costLedger.adapter,
      kind: costLedger.kind,
      model: costLedger.model,
      route: costLedger.route,
      attempt: costLedger.attempt,
      costMicros: costLedger.costMicros,
      unknownReason: costLedger.unknownReason,
      inputTokens: costLedger.inputTokens,
      cachedTokens: costLedger.cachedTokens,
      cacheWriteTokens: costLedger.cacheWriteTokens,
      outputTokens: costLedger.outputTokens,
      reasoningTokens: costLedger.reasoningTokens,
      audioSeconds: costLedger.audioSeconds,
      cpuSeconds: costLedger.cpuSeconds,
      memoryGbSeconds: costLedger.memoryGbSeconds,
    })
    .from(costLedger)
    .where(
      and(
        theirs,
        sql`to_char(${costLedger.at} AT TIME ZONE 'UTC', 'YYYY-MM-DD') >= ${since}`
      )
    );
  /* oxlint-disable eslint/no-await-in-loop -- One transaction, each in order. */
  for (const row of moving) {
    const sums = sumsOf({
      at: 0,
      market: row.market,
      port: row.port,
      adapter: row.adapter,
      kind: row.kind,
      costMicros: row.costMicros ?? undefined,
      unknownReason: row.unknownReason ?? undefined,
      inputTokens: row.inputTokens ?? undefined,
      cachedTokens: row.cachedTokens ?? undefined,
      cacheWriteTokens: row.cacheWriteTokens ?? undefined,
      outputTokens: row.outputTokens ?? undefined,
      reasoningTokens: row.reasoningTokens ?? undefined,
      audioSeconds: row.audioSeconds ?? undefined,
      cpuSeconds: row.cpuSeconds ?? undefined,
      memoryGbSeconds: row.memoryGbSeconds ?? undefined,
      windowStarts: [],
    });
    // A row written before these columns had none: it was summed under the same fallbacks.
    const fine = and(
      eq(costDaily.day, row.day),
      eq(costDaily.market, row.market),
      eq(costDaily.population, row.population ?? "none"),
      eq(costDaily.work, row.work ?? "unattributed"),
      eq(costDaily.port, row.port),
      eq(costDaily.adapter, row.adapter),
      eq(costDaily.kind, row.kind),
      eq(costDaily.model, row.model ?? none),
      eq(costDaily.route, row.route ?? none),
      eq(costDaily.attempt, row.attempt ?? none)
    );
    const taken = await database
      .update(costDaily)
      .set(addSums(sums, -1))
      .where(fine)
      .returning({ day: costDaily.day });
    if (taken.length === 0) continue;
    await database
      .insert(costDaily)
      .values({
        day: row.day,
        market: erasedWork,
        population: erasedWork,
        work: erasedWork,
        port: row.port,
        adapter: row.adapter,
        kind: row.kind,
        model: erasedWork,
        route: erasedWork,
        attempt: erasedWork,
        ...sums,
      })
      .onConflictDoUpdate({ target: dailyKey, set: addSums(sums) });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // A fine row with nothing left in it says nothing, and is gone.
  await database
    .delete(costDaily)
    .where(
      and(eq(costDaily.calls, 0), sql`${costDaily.work} <> ${erasedWork}`)
    );
  const rows = await database
    .delete(costLedger)
    .where(theirs)
    .returning({ id: costLedger.id });
  // What stayed of theirs counts again in each window this pass took (SXS4-3).
  const restored =
    input.cameBackAfter === undefined || windows.length === 0
      ? 0
      : await restoreSpendWindows(database, subjectRef, windows);
  return windows.length - restored + rows.length;
}

/**
 * A ledger row whose trace began after this instant: a turn whose message came after it (a turn's
 * trace is its last message's), or a job started after it (a job has a trace of its own, which its
 * workers, its judge and its hand-back carry). Each trace is minted for one inbound message or one
 * job and kept on its row, and a deletion takes those rows with the conversation, so nothing from
 * before it carries one that stands; a row whose message or job is gone proves nothing, and goes.
 * Each table is read once, not once a ledger row.
 */
function begunAfter(instant: Date) {
  const after = sql`${instant.toISOString()}::timestamptz`;
  return sql`${costLedger.traceId} IS NOT NULL AND (${costLedger.traceId} IN (SELECT ${conversationMessages.traceId} FROM ${conversationMessages} WHERE ${conversationMessages.direction} = 'in' AND ${conversationMessages.traceId} IS NOT NULL AND ${conversationMessages.createdAt} > ${after}) OR ${costLedger.traceId} IN (SELECT ${backgroundTasks.traceId} FROM ${backgroundTasks} WHERE ${backgroundTasks.createdAt} > ${after}))`;
}

/** One spend window of one market, as a key. */
function windowKeyOf(market: string, windowStart: number) {
  return `${market}\n${String(windowStart)}`;
}

/**
 * Each spend window a second pass took, counted again from the ledger rows still under the hash, as
 * `recordCost` counted each row into its day's and its month's: a row of a turn begun since they
 * came back, and one past the pass's reach. Returns how many windows it wrote back.
 */
async function restoreSpendWindows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  subjectRef: string,
  taken: readonly { readonly market: string; readonly windowStart: Date }[]
) {
  const takenKeys = new Set(
    taken.map(({ market, windowStart }) =>
      windowKeyOf(market, windowStart.getTime())
    )
  );
  const left = await database
    .select({
      at: costLedger.at,
      market: costLedger.market,
      costMicros: costLedger.costMicros,
      unknownReason: costLedger.unknownReason,
      population: costLedger.population,
    })
    .from(costLedger)
    .where(eq(costLedger.subjectRef, subjectRef));
  const counted = new Map<
    string,
    {
      readonly market: string;
      readonly windowStart: number;
      knownMicros: number;
      unknownCalls: number;
      population: string | null;
      updatedAt: number;
    }
  >();
  for (const row of left) {
    const at = row.at.getTime();
    const unknown =
      row.costMicros === null &&
      countsAgainstCeiling(row.unknownReason ?? undefined)
        ? 1
        : 0;
    for (const windowStart of new Set([
      spendWindowStart(at, "day"),
      spendWindowStart(at, "month"),
    ])) {
      const key = windowKeyOf(row.market, windowStart);
      if (!takenKeys.has(key)) continue;
      const entry = counted.get(key) ?? {
        market: row.market,
        windowStart,
        knownMicros: 0,
        unknownCalls: 0,
        population: row.population,
        updatedAt: at,
      };
      entry.knownMicros += row.costMicros ?? 0;
      entry.unknownCalls += unknown;
      // The window's account's group, as its newest row says (TP-SMALL-CELLS).
      if (at >= entry.updatedAt) {
        entry.updatedAt = at;
        entry.population = row.population;
      }
      counted.set(key, entry);
    }
  }
  const values = [...counted.values()].map((entry) => ({
    subjectRef,
    market: entry.market,
    windowStart: new Date(entry.windowStart),
    knownMicros: entry.knownMicros,
    unknownCalls: entry.unknownCalls,
    population: entry.population,
    updatedAt: new Date(entry.updatedAt),
  }));
  if (values.length > 0) {
    await database.insert(costSpendWindows).values(values);
  }
  return values.length;
}

/** Drop `cost_daily` days past its window. `cost_monthly` carries them on. */
export async function purgeCostDaily<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const before = utcDayOf(now.getTime() - costDailyKeptDays * 86_400_000);
  const gone = await database
    .delete(costDaily)
    .where(lt(costDaily.day, before))
    .returning({ day: costDaily.day });
  return gone.length;
}

/** The merge-up floor for anything kept past 35 days (OV20). */
const keptRowFloor = 5;

function zeroSums(): Sums {
  return {
    knownMicros: 0,
    unknownCalls: 0,
    noResponseCalls: 0,
    calls: 0,
    inputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    audioSeconds: 0,
    cpuSeconds: 0,
    memoryGbSeconds: 0,
  };
}

function plusSums(a: Sums, b: Sums): Sums {
  return {
    knownMicros: a.knownMicros + b.knownMicros,
    unknownCalls: a.unknownCalls + b.unknownCalls,
    noResponseCalls: a.noResponseCalls + b.noResponseCalls,
    calls: a.calls + b.calls,
    inputTokens: a.inputTokens + b.inputTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    audioSeconds: a.audioSeconds + b.audioSeconds,
    cpuSeconds: a.cpuSeconds + b.cpuSeconds,
    memoryGbSeconds: a.memoryGbSeconds + b.memoryGbSeconds,
  };
}

/** Populations that stay apart at cell level past 35 days, never merged into anyone else's. */
const keptApart: ReadonlySet<string> = new Set([
  "founder",
  "synthetic",
  "none",
  erasedWork,
]);

/**
 * Fold one closed UTC month of `cost_daily` into `cost_monthly`, kept 25 months (OV4, OV20). A
 * model keeps its name only where at least 5 people are behind it in that month, market and
 * population, or it becomes its adapter; a market keeps its name only where at least 5 people
 * are behind it that month, or it becomes `rest`. Founders, synthetic runs and the deployment's
 * own work stay apart, at cell level. The people behind each row are counted from the ledger,
 * by distinct person, in the same transaction. Running it again replaces the month.
 */
export async function foldCostMonth<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, month: string) {
  const first = `${month}-01`;
  const [year = 1970, monthNumber = 1] = month.split("-").map(Number);
  const next = new Date(Date.UTC(year, monthNumber, 1))
    .toISOString()
    .slice(0, 10);
  const from = new Date(`${first}T00:00:00Z`);
  const until = new Date(`${next}T00:00:00Z`);
  return database.transaction(async (transaction) => {
    const days = await transaction
      .select()
      .from(costDaily)
      .where(and(gte(costDaily.day, first), lt(costDaily.day, next)));
    const inMonth = and(gte(costLedger.at, from), lt(costLedger.at, until));
    const people = await transaction
      .select({
        market: costLedger.market,
        population: costLedger.population,
        adapter: costLedger.adapter,
        model: costLedger.model,
        people: sql<string>`count(DISTINCT ${costLedger.personRef})`,
      })
      .from(costLedger)
      .where(inMonth)
      .groupBy(
        costLedger.market,
        costLedger.population,
        costLedger.adapter,
        costLedger.model
      );
    const marketPeople = await transaction
      .select({
        market: costLedger.market,
        people: sql<string>`count(DISTINCT ${costLedger.personRef})`,
      })
      .from(costLedger)
      .where(inMonth)
      .groupBy(costLedger.market);
    const behindModel = new Map(
      people.map((row) => [
        [
          row.market,
          row.population ?? "none",
          row.adapter,
          row.model ?? none,
        ].join("\n"),
        Number(row.people),
      ])
    );
    const behindMarket = new Map(
      marketPeople.map((row) => [row.market, Number(row.people)])
    );
    const folded = new Map<
      string,
      {
        readonly key: {
          readonly market: string;
          readonly population: string;
          readonly workFamily: string;
          readonly adapter: string;
          readonly model: string;
        };
        sums: Sums;
        accounts: number;
      }
    >();
    for (const day of days) {
      const atCell = keptApart.has(day.population);
      const market = atCell
        ? "cell"
        : (behindMarket.get(day.market) ?? 0) >= keptRowFloor
          ? day.market
          : "rest";
      const accounts =
        behindModel.get(
          [day.market, day.population, day.adapter, day.model].join("\n")
        ) ?? 0;
      const model =
        day.model !== none &&
        day.model !== erasedWork &&
        accounts >= keptRowFloor
          ? day.model
          : day.adapter;
      const key = {
        market,
        population: day.population,
        workFamily: workFamilyOf(day.work),
        adapter: day.adapter,
        model,
      };
      const id = Object.values(key).join("\n");
      const entry = folded.get(id) ?? { key, sums: zeroSums(), accounts: 0 };
      entry.sums = plusSums(entry.sums, day);
      entry.accounts = Math.max(entry.accounts, accounts);
      folded.set(id, entry);
    }
    await transaction.delete(costMonthly).where(eq(costMonthly.month, month));
    const values = [...folded.values()].map(({ key, sums, accounts }) =>
      Object.assign({ month, accounts }, key, sums)
    );
    if (values.length > 0) await transaction.insert(costMonthly).values(values);
    return values.length;
  });
}
