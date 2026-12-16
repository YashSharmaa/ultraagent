/**
 * The nightly fold (observability plan 3.8, OV9): the person-level usage counts and the cost
 * ledger, folded into aggregates that name nobody, before the person-level rows age out.
 *
 * - `kpi_daily`: one market's local day per population, once the day has ended in every zone.
 * - `cohort_retention`: from each account's retention bits. A mark only ever goes up, so a
 *   deletion leaves a cohort as it was; weekly cohorts under 20 merge into their month, and
 *   months under 20 into the one `beta` cohort.
 * - `turn_cost_daily`: what each turn cost, by its kind and whether its model calls started cold.
 * - `cost_daily`'s accounts and people behind each key, from the ledger's two refs.
 * - Past 35 days a `kpi_daily` row under 5 accounts merges into its market's `rest`, and
 *   founders' and synthetic rows sit at cell level (OV20).
 *
 * No row read here is ever handed to a model, a vendor or anything that learns (OV25).
 */
import { and, eq, gte, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { histogramOf } from "@core/telemetry/histogram";
import type { Histogram } from "@core/telemetry/histogram";
import { retentionMarks } from "../schema/kpis";
import { cohortRetention, kpiDaily, turnCostDaily } from "../schema/kpis";
import type { OutcomeCounts, TaskCounts } from "../schema/kpis";
import { costLedger, telemetrySpans } from "../schema/audit";
import { costDaily } from "../schema/costs";
import { eqDayCounts, followUpDaily } from "../schema/eq";
import { offers } from "../schema/errands";
import { conversationMessages, conversations } from "../schema/messaging";
import { consentRecords } from "../schema/rights";
import { usageAccounts, usageDays } from "../schema/usage";
import type { AuditDatabase } from "./audit/ledger";
import { helpKeyPrefix, proactiveKeyPrefix } from "./proactive";

const dayMs = 24 * 60 * 60_000;
/** The zone furthest behind UTC that any market uses: a local day there ends this late. */
const latestZoneHours = 12;
/** A day is folded again for this long, for usage rows that arrive late. */
const refoldDays = 3;
/** A cohort mark's rate needs this many accounts (6.3), so smaller cohorts merge upward. */
const cohortFloor = 20;
/** A KPI row past 35 days needs this many accounts behind it, or it merges into `rest`. */
const cellFloor = 5;
const keptApart: ReadonlySet<string> = new Set(["founder", "synthetic"]);

export function dayString(ms: number) {
  return new Date(Math.floor(ms / dayMs) * dayMs).toISOString().slice(0, 10);
}

function dayMsOf(day: string) {
  return Date.parse(`${day}T00:00:00Z`);
}

function shiftDay(day: string, days: number) {
  return dayString(dayMsOf(day) + days * dayMs);
}

/** The newest local day that has ended in every zone of every market (1.5). */
export function lastFoldableDay(now: number) {
  return dayString(now - (24 + latestZoneHours) * 60 * 60_000);
}

function addCounts(
  into: Record<string, number>,
  from: Readonly<Record<string, number>>
) {
  for (const [key, value] of Object.entries(from)) {
    into[key] = (into[key] ?? 0) + value;
  }
}

function addOutcomes(
  into: Record<string, OutcomeCounts>,
  from: Readonly<Record<string, OutcomeCounts>>
) {
  for (const [key, value] of Object.entries(from)) {
    const before = into[key] ?? { ok: 0, failed: 0, denied: 0 };
    into[key] = {
      ok: before.ok + value.ok,
      failed: before.failed + value.failed,
      denied: before.denied + value.denied,
    };
  }
}

function addTasks(
  into: Record<string, TaskCounts>,
  from: Readonly<Record<string, TaskCounts>>
) {
  for (const [key, value] of Object.entries(from)) {
    const before = into[key] ?? { started: 0, done: 0 };
    into[key] = {
      started: before.started + value.started,
      done: before.done + value.done,
    };
  }
}

/** The three histograms a day's row keeps, each as its four columns. */
function dayHistograms(input: {
  readonly ttfv: readonly number[];
  readonly firstBubble: readonly number[];
  readonly firstAsk: readonly number[];
}) {
  const ttfv: Histogram = histogramOf(input.ttfv);
  const bubble: Histogram = histogramOf(input.firstBubble);
  const ask: Histogram = histogramOf(input.firstAsk);
  return {
    ttfvScale: ttfv.scale,
    ttfvZero: ttfv.zero,
    ttfvOffset: ttfv.offset,
    ttfvCounts: ttfv.counts,
    firstBubbleScale: bubble.scale,
    firstBubbleZero: bubble.zero,
    firstBubbleOffset: bubble.offset,
    firstBubbleCounts: bubble.counts,
    firstAskScale: ask.scale,
    firstAskZero: ask.zero,
    firstAskOffset: ask.offset,
    firstAskCounts: ask.counts,
  };
}

/** What a day's rows add up, one name at a time. */
const summed = [
  "sessions",
  "engagedSessions",
  "sessionMs",
  "activeMinutes",
  "agentMs",
  "turns",
  "failedTurns",
  "valueEvents",
  "approvalsAsked",
  "approvalsGranted",
  "approvalsDenied",
  "proactiveReceived",
  "proactiveAnswered",
  "browserMs",
] as const;

type UsageDay = typeof usageDays.$inferSelect;

/** Someone who came: a turn, a counted minute, or anything in at all (1.3). */
function wasActive(row: UsageDay) {
  return (
    row.turns > 0 ||
    row.activeMinutes > 0 ||
    Object.values(row.inboundByKind).some((count) => count > 0)
  );
}

const groupKey = (market: string, population: string) =>
  `${market}\n${population}`;

interface DayGroup {
  market: string;
  population: string;
  dau: Set<string>;
  dauPeople: Set<string>;
  wau: Set<string>;
  wauPeople: Set<string>;
  mau: Set<string>;
  mauPeople: Set<string>;
  doers: Set<string>;
  contributing: Set<string>;
  contributingPeople: Set<string>;
  sums: {
    sessions: number;
    engagedSessions: number;
    sessionMs: number;
    activeMinutes: number;
    agentMs: number;
    turns: number;
    failedTurns: number;
    valueEvents: number;
    approvalsAsked: number;
    approvalsGranted: number;
    approvalsDenied: number;
    proactiveReceived: number;
    proactiveAnswered: number;
    browserMs: number;
  };
  inboundByKind: Record<string, number>;
  toolCallsByFamily: Record<string, OutcomeCounts>;
  tasksByKind: Record<string, TaskCounts>;
  valueByFamily: Record<string, number>;
  signups: number;
  activations: number;
  ttfv: number[];
  firstBubble: number[];
  firstAsk: number[];
  costMicros: number;
  costUnknown: number;
}

/**
 * One local day's `kpi_daily` rows, recomputed whole and written over what was there. Distinct
 * counts come from the person-level rows while they last, so they are exact.
 */
export async function foldKpiDay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, day: string) {
  const from28 = shiftDay(day, -27);
  const from7 = shiftDay(day, -6);
  const [days, signups, spend] = await Promise.all([
    database
      .select()
      .from(usageDays)
      .where(and(gte(usageDays.day, from28), lte(usageDays.day, day))),
    database
      .select()
      .from(usageAccounts)
      .where(eq(usageAccounts.signupDay, day)),
    database
      .select({
        market: costLedger.market,
        population: sql<string>`coalesce(${costLedger.population}, 'none')`,
        micros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)`.mapWith(
          Number
        ),
        unknown: sql<number>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL)::int`,
      })
      .from(costLedger)
      .where(
        and(
          gte(costLedger.at, new Date(dayMsOf(day))),
          lt(costLedger.at, new Date(dayMsOf(day) + dayMs))
        )
      )
      .groupBy(costLedger.market, sql`2`),
  ]);
  const groups = new Map<string, DayGroup>();
  const groupOf = (market: string, population: string): DayGroup => {
    const key = groupKey(market, population);
    const known = groups.get(key);
    if (known) return known;
    const fresh: DayGroup = {
      market,
      population,
      dau: new Set<string>(),
      dauPeople: new Set<string>(),
      wau: new Set<string>(),
      wauPeople: new Set<string>(),
      mau: new Set<string>(),
      mauPeople: new Set<string>(),
      doers: new Set<string>(),
      contributing: new Set<string>(),
      contributingPeople: new Set<string>(),
      sums: {
        sessions: 0,
        engagedSessions: 0,
        sessionMs: 0,
        activeMinutes: 0,
        agentMs: 0,
        turns: 0,
        failedTurns: 0,
        valueEvents: 0,
        approvalsAsked: 0,
        approvalsGranted: 0,
        approvalsDenied: 0,
        proactiveReceived: 0,
        proactiveAnswered: 0,
        browserMs: 0,
      },
      inboundByKind: {},
      toolCallsByFamily: {},
      tasksByKind: {},
      valueByFamily: {},
      signups: 0,
      activations: 0,
      ttfv: [],
      firstBubble: [],
      firstAsk: [],
      costMicros: 0,
      costUnknown: 0,
    };
    groups.set(key, fresh);
    return fresh;
  };
  for (const row of days) {
    const group = groupOf(row.market, row.population);
    const active = wasActive(row);
    if (active) {
      group.mau.add(row.identityRef);
      group.mauPeople.add(row.personRef);
      if (row.day >= from7) {
        group.wau.add(row.identityRef);
        group.wauPeople.add(row.personRef);
      }
    }
    if (row.day >= from7 && row.valueEvents > 0)
      group.doers.add(row.identityRef);
    if (row.day !== day) continue;
    group.contributing.add(row.identityRef);
    group.contributingPeople.add(row.personRef);
    if (active) {
      group.dau.add(row.identityRef);
      group.dauPeople.add(row.personRef);
    }
    for (const key of summed) group.sums[key] += row[key];
    addCounts(group.inboundByKind, row.inboundByKind);
    addOutcomes(group.toolCallsByFamily, row.toolCallsByFamily);
    addTasks(group.tasksByKind, row.tasksByKind);
    addCounts(group.valueByFamily, row.valueByFamily);
  }
  for (const account of signups) {
    const group = groupOf(account.market, account.population);
    group.signups += 1;
    if (account.activatedAt) group.activations += 1;
    if (account.firstValueMs !== null)
      group.ttfv.push(account.firstValueMs / 1000);
    if (account.firstBubbleMs !== null)
      group.firstBubble.push(account.firstBubbleMs);
    if (account.firstAskMs !== null) group.firstAsk.push(account.firstAskMs);
  }
  for (const row of spend) {
    // Spend with no person behind it is reported apart, never spread over accounts (C0).
    if (!groups.has(groupKey(row.market, row.population))) continue;
    const group = groupOf(row.market, row.population);
    group.costMicros += row.micros;
    group.costUnknown += row.unknown;
  }
  const rows: (typeof kpiDaily.$inferInsert)[] = [];
  for (const group of groups.values()) {
    if (
      group.contributing.size === 0 &&
      group.signups === 0 &&
      group.mau.size === 0
    ) {
      continue;
    }
    rows.push({
      day,
      market: group.market,
      population: group.population,
      peopleDau: group.dauPeople.size,
      peopleWau: group.wauPeople.size,
      peopleMau28: group.mauPeople.size,
      accountsDau: group.dau.size,
      accountsWau: group.wau.size,
      accountsMau28: group.mau.size,
      signups: group.signups,
      activations: group.activations,
      ...group.sums,
      inboundByKind: group.inboundByKind,
      toolCallsByFamily: group.toolCallsByFamily,
      tasksByKind: group.tasksByKind,
      valueByFamily: group.valueByFamily,
      weeklyActiveDoers: group.doers.size,
      costMicros: Math.round(group.costMicros),
      costUnknownCalls: group.costUnknown,
      costPeople: group.dauPeople.size,
      peopleContributing: group.contributingPeople.size,
      accountsContributing: group.contributing.size,
      ...dayHistograms(group),
      merged: false,
      updatedAt: new Date(),
    });
  }
  await database.transaction(async (transaction) => {
    await transaction
      .delete(kpiDaily)
      .where(and(eq(kpiDaily.day, day), eq(kpiDaily.merged, false)));
    if (rows.length > 0) await transaction.insert(kpiDaily).values(rows);
  });
  return rows.length;
}

/** The higher of what a cohort's mark was and what is counted now: a mark never goes down. */
function higher(
  now: Readonly<Record<string, number>>,
  was: Readonly<Record<string, number>> | undefined
) {
  const out = { ...was };
  for (const [mark, value] of Object.entries(now)) {
    out[mark] = Math.max(value, was?.[mark] ?? 0);
  }
  return out;
}

/** Monday of the week a day falls in, and the first of its month. */
function weekOf(day: string) {
  const ms = dayMsOf(day);
  const weekday = (new Date(ms).getUTCDay() + 6) % 7;
  return dayString(ms - weekday * dayMs);
}

function monthOf(day: string) {
  return `${day.slice(0, 7)}-01`;
}

function bitSet(bits: bigint, index: number) {
  return ((bits >> BigInt(index)) & 1n) === 1n;
}

function anyBitFrom(bits: bigint, index: number) {
  return bits >> BigInt(index) !== 0n;
}

/** Which marks an account has reached, exactly and "on or after" (R1, R2). */
export function marksOf(account: {
  readonly activeDayBits: bigint;
  readonly activeWeekBits: bigint;
  readonly activeMonthBits: bigint;
}) {
  const on: Record<string, number> = {};
  const onOrAfter: Record<string, number> = {};
  for (const mark of retentionMarks) {
    const index = Number(mark.slice(1));
    const bits = mark.startsWith("d")
      ? account.activeDayBits
      : mark.startsWith("w")
        ? account.activeWeekBits
        : account.activeMonthBits;
    on[mark] = bitSet(bits, index) ? 1 : 0;
    onOrAfter[mark] = anyBitFrom(bits, index) ? 1 : 0;
  }
  return { on, onOrAfter };
}

/**
 * Every cohort's size and marks, from the accounts that are still here, written as the higher of
 * what was there and what is counted now: a mark is counted the first time an account reaches it
 * and never taken back, so "delete everything" leaves history as it was (R1 to R3).
 */
export async function foldCohorts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const accounts = await database
    .select({
      market: usageAccounts.market,
      population: usageAccounts.population,
      signupDay: usageAccounts.signupDay,
      activeDayBits: usageAccounts.activeDayBits,
      activeWeekBits: usageAccounts.activeWeekBits,
      activeMonthBits: usageAccounts.activeMonthBits,
    })
    .from(usageAccounts);
  const byPlace = Map.groupBy(accounts, (account) =>
    groupKey(account.market, account.population)
  );
  const cohorts: {
    cohortKind: "week" | "month" | "beta";
    cohort: string;
    market: string;
    population: string;
    size: number;
    onMarks: Record<string, number>;
    onOrAfterMarks: Record<string, number>;
  }[] = [];
  const total = (members: readonly (typeof accounts)[number][]) => {
    const on: Record<string, number> = {};
    const onOrAfter: Record<string, number> = {};
    for (const member of members) {
      const marks = marksOf(member);
      addCounts(on, marks.on);
      addCounts(onOrAfter, marks.onOrAfter);
    }
    return { on, onOrAfter };
  };
  for (const members of byPlace.values()) {
    const [first] = members;
    if (!first) continue;
    const place = { market: first.market, population: first.population };
    const weeks = Map.groupBy(members, (member) => weekOf(member.signupDay));
    const leftFromWeeks: (typeof accounts)[number][] = [];
    for (const [week, inWeek] of weeks) {
      if (inWeek.length < cohortFloor) {
        leftFromWeeks.push(...inWeek);
        continue;
      }
      const marks = total(inWeek);
      cohorts.push({
        cohortKind: "week",
        cohort: week,
        ...place,
        size: inWeek.length,
        onMarks: marks.on,
        onOrAfterMarks: marks.onOrAfter,
      });
    }
    const months = Map.groupBy(leftFromWeeks, (member) =>
      monthOf(member.signupDay)
    );
    const leftFromMonths: (typeof accounts)[number][] = [];
    for (const [month, inMonth] of months) {
      if (inMonth.length < cohortFloor) {
        leftFromMonths.push(...inMonth);
        continue;
      }
      const marks = total(inMonth);
      cohorts.push({
        cohortKind: "month",
        cohort: month,
        ...place,
        size: inMonth.length,
        onMarks: marks.on,
        onOrAfterMarks: marks.onOrAfter,
      });
    }
    if (leftFromMonths.length > 0) {
      const marks = total(leftFromMonths);
      const start = leftFromMonths
        .map((member) => member.signupDay)
        .toSorted()[0];
      cohorts.push({
        cohortKind: "beta",
        // One beta cohort per market and population, named for nothing but its kind.
        cohort: start ? monthOf(start) : "2026-01-01",
        ...place,
        size: leftFromMonths.length,
        onMarks: marks.on,
        onOrAfterMarks: marks.onOrAfter,
      });
    }
  }
  if (cohorts.length === 0) return 0;
  const existing = await database.select().from(cohortRetention);
  const before = new Map(
    existing.map((row) => [
      `${row.cohortKind}\n${row.cohort}\n${row.market}\n${row.population}`,
      row,
    ])
  );
  await database.transaction(async (transaction) => {
    for (const cohort of cohorts) {
      const key = `${cohort.cohortKind}\n${cohort.cohort}\n${cohort.market}\n${cohort.population}`;
      const was = before.get(key);
      const row = {
        ...cohort,
        size: Math.max(cohort.size, was?.size ?? 0),
        onMarks: higher(cohort.onMarks, was?.onMarks),
        onOrAfterMarks: higher(cohort.onOrAfterMarks, was?.onOrAfterMarks),
        updatedAt: new Date(),
      };
      // oxlint-disable-next-line eslint/no-await-in-loop -- One small upsert per cohort, in one transaction.
      await transaction
        .insert(cohortRetention)
        .values(row)
        .onConflictDoUpdate({
          target: [
            cohortRetention.cohortKind,
            cohortRetention.cohort,
            cohortRetention.market,
            cohortRetention.population,
          ],
          set: {
            size: row.size,
            onMarks: row.onMarks,
            onOrAfterMarks: row.onOrAfterMarks,
            updatedAt: row.updatedAt,
          },
        });
    }
  });
  return cohorts.length;
}

/** A turn's kind, as `turnKindOf` reads it: tool calls, and whether a voice note started it. */
function turnKind(tools: number, voice: boolean) {
  if (voice && tools === 0) return "voice";
  if (tools === 0) return "tool_free";
  return tools === 1 ? "one_tool" : "tools";
}

/**
 * What each turn of a UTC day cost, by its kind and its cache state (C6, F15): the ledger joined
 * to the turn's root span by trace, inside the 35 days both are kept. A turn is warm when any of
 * its model calls read cached tokens, cold when none did, and `none` with no model call at all.
 */
export async function foldTurnCosts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, day: string) {
  const from = new Date(dayMsOf(day));
  const to = new Date(dayMsOf(day) + dayMs);
  const turns = await database
    .select({
      traceId: telemetrySpans.traceId,
      market: sql<string>`coalesce(${telemetrySpans.attributes} ->> 'market', 'none')`,
      population: sql<string>`coalesce(${telemetrySpans.attributes} ->> 'population', 'none')`,
    })
    .from(telemetrySpans)
    .where(
      and(
        eq(telemetrySpans.name, "turn"),
        gte(telemetrySpans.startedAt, from),
        lt(telemetrySpans.startedAt, to)
      )
    );
  const groups = new Map<
    string,
    {
      market: string;
      population: string;
      turnKind: string;
      cache: string;
      turns: number;
      costMicros: number;
      unknownCalls: number;
    }
  >();
  for (let start = 0; start < turns.length; start += 500) {
    const part = turns.slice(start, start + 500);
    const traces = part.map((turn) => turn.traceId);
    // oxlint-disable-next-line eslint/no-await-in-loop -- One bounded batch of traces at a time.
    const [traceFacts, money] = await Promise.all([
      database
        .select({
          traceId: telemetrySpans.traceId,
          tools: sql<number>`count(*) FILTER (WHERE ${telemetrySpans.name} = 'tool.execute')::int`,
          voice: sql<boolean>`bool_or(${telemetrySpans.name} = 'voice.transcribe')`,
          modelled: sql<boolean>`bool_or(${telemetrySpans.name} = 'model.call')`,
          warm: sql<boolean>`coalesce(bool_or(${telemetrySpans.name} = 'model.call' AND coalesce((${telemetrySpans.attributes} ->> 'cached_tokens')::numeric, 0) > 0), false)`,
        })
        .from(telemetrySpans)
        .where(inArray(telemetrySpans.traceId, traces))
        .groupBy(telemetrySpans.traceId),
      database
        .select({
          traceId: costLedger.traceId,
          micros:
            sql<number>`coalesce(sum(${costLedger.costMicros}), 0)`.mapWith(
              Number
            ),
          unknown: sql<number>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL)::int`,
        })
        .from(costLedger)
        .where(
          and(
            isNotNull(costLedger.traceId),
            inArray(costLedger.traceId, traces)
          )
        )
        .groupBy(costLedger.traceId),
    ]);
    const factsOf = new Map(traceFacts.map((facts) => [facts.traceId, facts]));
    const moneyOf = new Map(money.map((row) => [row.traceId, row]));
    for (const turn of part) {
      const facts = factsOf.get(turn.traceId);
      const kind = turnKind(facts?.tools ?? 0, facts?.voice ?? false);
      const cache = facts?.modelled ? (facts.warm ? "warm" : "cold") : "none";
      const key = `${turn.market}\n${turn.population}\n${kind}\n${cache}`;
      const before = groups.get(key) ?? {
        market: turn.market,
        population: turn.population,
        turnKind: kind,
        cache,
        turns: 0,
        costMicros: 0,
        unknownCalls: 0,
      };
      const paid = moneyOf.get(turn.traceId);
      groups.set(key, {
        ...before,
        turns: before.turns + 1,
        costMicros: before.costMicros + (paid?.micros ?? 0),
        unknownCalls: before.unknownCalls + (paid?.unknown ?? 0),
      });
    }
  }
  const rows: (typeof turnCostDaily.$inferInsert)[] = [];
  for (const group of groups.values()) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(group.market)) continue;
    rows.push({
      day,
      ...group,
      costMicros: Math.round(group.costMicros),
      updatedAt: new Date(),
    });
  }
  await database.transaction(async (transaction) => {
    await transaction.delete(turnCostDaily).where(eq(turnCostDaily.day, day));
    if (rows.length > 0) await transaction.insert(turnCostDaily).values(rows);
  });
  return rows.length;
}

/**
 * How many accounts and people stand behind each `cost_daily` key of a UTC day (3.3.2), from the
 * ledger's `subject_ref` and `person_ref`. Counted, never stored as who.
 */
export async function foldCostContributors<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, day: string) {
  const none = "none";
  const rows = await database
    .select({
      market: costLedger.market,
      population: sql<string>`coalesce(${costLedger.population}, ${none})`,
      work: sql<string>`coalesce(${costLedger.work}, 'unattributed')`,
      port: costLedger.port,
      adapter: costLedger.adapter,
      kind: costLedger.kind,
      model: sql<string>`coalesce(${costLedger.model}, ${none})`,
      route: sql<string>`coalesce(${costLedger.route}, ${none})`,
      attempt: sql<string>`coalesce(${costLedger.attempt}, ${none})`,
      accounts: sql<number>`count(DISTINCT ${costLedger.subjectRef})::int`,
      people: sql<number>`count(DISTINCT ${costLedger.personRef})::int`,
    })
    .from(costLedger)
    .where(
      and(
        gte(costLedger.at, new Date(dayMsOf(day))),
        lt(costLedger.at, new Date(dayMsOf(day) + dayMs))
      )
    )
    .groupBy(
      sql`1`,
      sql`2`,
      sql`3`,
      sql`4`,
      sql`5`,
      sql`6`,
      sql`7`,
      sql`8`,
      sql`9`
    );
  let updated = 0;
  await database.transaction(async (transaction) => {
    for (const row of rows) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One key at a time, in one transaction.
      const done = await transaction
        .update(costDaily)
        .set({ accounts: row.accounts, people: row.people })
        .where(
          and(
            eq(costDaily.day, day),
            eq(costDaily.market, row.market),
            eq(costDaily.population, row.population),
            eq(costDaily.work, row.work),
            eq(costDaily.port, row.port),
            eq(costDaily.adapter, row.adapter),
            eq(costDaily.kind, row.kind),
            eq(costDaily.model, row.model),
            eq(costDaily.route, row.route),
            eq(costDaily.attempt, row.attempt)
          )
        )
        .returning({ day: costDaily.day });
      updated += done.length;
    }
  });
  return updated;
}

/**
 * Past 35 days a `kpi_daily` row with fewer than 5 accounts behind it joins its market's `rest`,
 * and founders' and synthetic rows sit at cell level (OV20). Distinct counts add up honestly here
 * because an account belongs to one market.
 */
export async function mergeUpKpis<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const line = dayString(now - 35 * dayMs);
  const rows = await database
    .select()
    .from(kpiDaily)
    .where(and(lt(kpiDaily.day, line), eq(kpiDaily.merged, false)));
  if (rows.length === 0) return 0;
  const merged = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const market = keptApart.has(row.population)
      ? "cell"
      : row.accountsDau >= cellFloor || row.accountsMau28 >= cellFloor
        ? row.market
        : "rest";
    const key = `${row.day}\n${market}\n${row.population}`;
    const before = merged.get(key);
    if (!before) {
      merged.set(key, { ...row, market, merged: true });
      continue;
    }
    const sum = (name: keyof typeof row) =>
      Number(before[name]) + Number(row[name]);
    const inbound = { ...before.inboundByKind };
    addCounts(inbound, row.inboundByKind);
    const tools = { ...before.toolCallsByFamily };
    addOutcomes(tools, row.toolCallsByFamily);
    const tasks = { ...before.tasksByKind };
    addTasks(tasks, row.tasksByKind);
    const value = { ...before.valueByFamily };
    addCounts(value, row.valueByFamily);
    merged.set(key, {
      ...before,
      peopleDau: sum("peopleDau"),
      peopleWau: sum("peopleWau"),
      peopleMau28: sum("peopleMau28"),
      accountsDau: sum("accountsDau"),
      accountsWau: sum("accountsWau"),
      accountsMau28: sum("accountsMau28"),
      signups: sum("signups"),
      activations: sum("activations"),
      sessions: sum("sessions"),
      engagedSessions: sum("engagedSessions"),
      sessionMs: sum("sessionMs"),
      activeMinutes: sum("activeMinutes"),
      agentMs: sum("agentMs"),
      turns: sum("turns"),
      failedTurns: sum("failedTurns"),
      valueEvents: sum("valueEvents"),
      weeklyActiveDoers: sum("weeklyActiveDoers"),
      approvalsAsked: sum("approvalsAsked"),
      approvalsGranted: sum("approvalsGranted"),
      approvalsDenied: sum("approvalsDenied"),
      proactiveReceived: sum("proactiveReceived"),
      proactiveAnswered: sum("proactiveAnswered"),
      browserMs: sum("browserMs"),
      costMicros: sum("costMicros"),
      costUnknownCalls: sum("costUnknownCalls"),
      costPeople: sum("costPeople"),
      peopleContributing: sum("peopleContributing"),
      accountsContributing: sum("accountsContributing"),
      inboundByKind: inbound,
      toolCallsByFamily: tools,
      tasksByKind: tasks,
      valueByFamily: value,
      // The histograms of a merged row are its largest part's, said plainly: the counts above are
      // whole, and a percentile of a rest-of-market cell is not shown past 35 days anyway.
    });
  }
  const daysTouched = [...new Set(rows.map((row) => row.day))];
  await database.transaction(async (transaction) => {
    await transaction
      .delete(kpiDaily)
      .where(
        and(inArray(kpiDaily.day, daysTouched), eq(kpiDaily.merged, false))
      );
    const at = new Date();
    for (const row of merged.values()) row.updatedAt = at;
    await transaction.insert(kpiDaily).values([...merged.values()]);
  });
  return merged.size;
}

/** The key a follow-up after a moment goes under: help of kind `moment` (C, EQ5). */
const momentKeyPrefix = `${helpKeyPrefix}moment:`;

/** `LIKE` taken literally: a key never holds these, and if one did it would not match too much. */
function likePrefix(prefix: string) {
  return `${prefix.replaceAll(/[\\%_]/gu, (match) => `\\${match}`)}%`;
}

/**
 * One UTC day of lines we started, per market, for E11 version 2 and E12 (plan 7.4, decision
 * EQ63): follow-ups after a moment and every other line apart, each with how many had a message
 * back from them within a day; the follow-ups' offers and the ones taken; reactions on them (a day
 * count); and check-ins withdrawn that day, which every stop of them and every objection does
 * (EQ7). It reads the transcript only while it lasts and keeps counts, written over whole.
 */
export async function foldFollowUps<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, day: string) {
  const start = new Date(dayMsOf(day));
  const end = new Date(dayMsOf(day) + dayMs);
  const sentAt = sql`coalesce(${conversationMessages.dispatchedAt}, ${conversationMessages.createdAt})`;
  const care = sql`${conversationMessages.idempotencyKey} LIKE ${likePrefix(momentKeyPrefix)}`;
  const answered = sql`EXISTS (
    SELECT 1 FROM ${conversationMessages} AS back
    WHERE back.conversation_id = ${conversationMessages.conversationId}
      AND back.direction = 'in'
      AND back.created_at > ${sentAt}
      AND back.created_at <= ${sentAt} + interval '1 day'
  )`;
  const offered = sql`EXISTS (
    SELECT 1 FROM ${offers}
    WHERE ${offers.conversationId} = ${conversationMessages.conversationId}
      AND ${offers.messageKey} = ${conversationMessages.idempotencyKey}
  )`;
  const taken = sql`EXISTS (
    SELECT 1 FROM ${offers}
    WHERE ${offers.conversationId} = ${conversationMessages.conversationId}
      AND ${offers.messageKey} = ${conversationMessages.idempotencyKey}
      AND ${offers.state} = 'taken'
  )`;
  const [lines, reactions, stops] = await Promise.all([
    database
      .select({
        market: conversations.market,
        careSent: sql<number>`count(*) FILTER (WHERE ${care})::int`,
        careAnswered: sql<number>`count(*) FILTER (WHERE ${care} AND ${answered})::int`,
        careOffered: sql<number>`count(*) FILTER (WHERE ${care} AND ${offered})::int`,
        careTaken: sql<number>`count(*) FILTER (WHERE ${care} AND ${taken})::int`,
        logisticsSent: sql<number>`count(*) FILTER (WHERE NOT (${care}))::int`,
        logisticsAnswered: sql<number>`count(*) FILTER (WHERE NOT (${care}) AND ${answered})::int`,
      })
      .from(conversationMessages)
      .innerJoin(
        conversations,
        eq(conversations.id, conversationMessages.conversationId)
      )
      .where(
        and(
          eq(conversationMessages.direction, "out"),
          eq(conversationMessages.status, "sent"),
          sql`${conversationMessages.idempotencyKey} LIKE ${likePrefix(proactiveKeyPrefix)}`,
          sql`${sentAt} >= ${start}`,
          sql`${sentAt} < ${end}`
        )
      )
      .groupBy(conversations.market),
    database
      .select({ market: eqDayCounts.market, count: eqDayCounts.count })
      .from(eqDayCounts)
      .where(
        and(
          eq(eqDayCounts.day, day),
          eq(eqDayCounts.name, "eq.followup"),
          eq(eqDayCounts.code, "reacted")
        )
      ),
    // Every stop of check-ins withdraws the `checkins` scope, and so does an objection (EQ7).
    database
      .select({
        market: sql<string>`coalesce(${consentRecords.market}, 'none')`,
        count: sql<number>`count(*)::int`,
      })
      .from(consentRecords)
      .where(
        and(
          eq(consentRecords.scope, "checkins"),
          eq(consentRecords.action, "withdrawn"),
          gte(consentRecords.at, start),
          lt(consentRecords.at, end)
        )
      )
      .groupBy(sql`1`),
  ]);
  const rows = new Map<string, typeof followUpDaily.$inferInsert>();
  const rowOf = (market: string) => {
    const known = rows.get(market);
    if (known) return known;
    const fresh: typeof followUpDaily.$inferInsert = {
      day,
      market,
      updatedAt: new Date(),
    };
    rows.set(market, fresh);
    return fresh;
  };
  for (const line of lines) {
    Object.assign(rowOf(line.market), {
      careSent: line.careSent,
      careAnswered: line.careAnswered,
      careOffered: line.careOffered,
      careTaken: line.careTaken,
      logisticsSent: line.logisticsSent,
      logisticsAnswered: line.logisticsAnswered,
    });
  }
  for (const reaction of reactions) {
    rowOf(reaction.market).careReacted = reaction.count;
  }
  for (const stop of stops) {
    rowOf(stop.market).checkinsStopped = stop.count;
  }
  await database.transaction(async (transaction) => {
    await transaction.delete(followUpDaily).where(eq(followUpDaily.day, day));
    if (rows.size > 0) {
      await transaction.insert(followUpDaily).values([...rows.values()]);
    }
  });
  return rows.size;
}

export interface FoldReport {
  readonly days: readonly string[];
  readonly kpiRows: number;
  /** Market days of lines we started, care and logistics apart (E11 v2, E12). */
  readonly followUpRows: number;
  readonly cohortRows: number;
  readonly turnCostRows: number;
  readonly costKeys: number;
  readonly mergedRows: number;
}

/**
 * The nightly fold: every local day that has ended everywhere and is still fresh enough to
 * change, then the cohorts, the turn costs, the cost keys' contributors, and the merge past 35
 * days. Run again, it comes out the same.
 */
export async function runKpiFold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number): Promise<FoldReport> {
  const last = lastFoldableDay(now);
  const days = Array.from({ length: refoldDays }, (_, i) =>
    shiftDay(last, -i)
  ).toReversed();
  let kpiRows = 0;
  let followUpRows = 0;
  let turnCostRows = 0;
  let costKeys = 0;
  for (const day of days) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One day at a time, in order.
    kpiRows += await foldKpiDay(database, day);
    // oxlint-disable-next-line eslint/no-await-in-loop -- One day at a time, in order.
    followUpRows += await foldFollowUps(database, day);
    // oxlint-disable-next-line eslint/no-await-in-loop -- One day at a time, in order.
    turnCostRows += await foldTurnCosts(database, day);
    // oxlint-disable-next-line eslint/no-await-in-loop -- One day at a time, in order.
    costKeys += await foldCostContributors(database, day);
  }
  const cohortRows = await foldCohorts(database);
  const mergedRows = await mergeUpKpis(database, now);
  return {
    days,
    kpiRows,
    followUpRows,
    cohortRows,
    turnCostRows,
    costKeys,
    mergedRows,
  };
}

/**
 * What stands behind a market's or a model's day, for the rollups' merge past 35 days (OV20):
 * active accounts from `kpi_daily` (testers and the public; founders and synthetic sit apart
 * anyway), and accounts behind one model's calls from the ledger.
 */
export async function mergeUpLookups<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly from: number; readonly to: number }
) {
  const fromDay = dayString(input.from);
  const toDay = dayString(input.to);
  const [markets, models] = await Promise.all([
    database
      .select({
        day: kpiDaily.day,
        market: kpiDaily.market,
        accounts: sql<number>`sum(${kpiDaily.accountsDau})::int`,
      })
      .from(kpiDaily)
      .where(and(gte(kpiDaily.day, fromDay), lte(kpiDaily.day, toDay)))
      .groupBy(kpiDaily.day, kpiDaily.market),
    database
      .select({
        day: sql<string>`to_char(${costLedger.at} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
        market: costLedger.market,
        adapter: costLedger.adapter,
        model: costLedger.model,
        accounts: sql<number>`count(DISTINCT ${costLedger.subjectRef})::int`,
      })
      .from(costLedger)
      .where(
        and(
          gte(costLedger.at, new Date(dayMsOf(fromDay))),
          lt(costLedger.at, new Date(dayMsOf(toDay) + dayMs)),
          isNotNull(costLedger.model)
        )
      )
      .groupBy(sql`1`, costLedger.market, costLedger.adapter, costLedger.model),
  ]);
  const byMarket = new Map(
    markets.map((row) => [`${row.day}\n${row.market}`, row.accounts])
  );
  const byModel = new Map(
    models.map((row) => [
      `${row.day}\n${row.market}\n${row.adapter}\n${row.model ?? ""}`,
      row.accounts,
    ])
  );
  return {
    accountsOn: (day: string, market: string) =>
      byMarket.get(`${day}\n${market}`),
    accountsForModel: (
      day: string,
      market: string,
      adapter: string,
      model: string
    ) => byModel.get(`${day}\n${market}\n${adapter}\n${model}`),
  };
}
