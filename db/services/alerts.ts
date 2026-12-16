/**
 * The operators' alerts in the cell's own Postgres (decision OV13): each rule's state, what
 * changed, who was told, and the readings each rule is judged on. The readings are counts, sums
 * and codes from rows that hold no words; where one needs to tell accounts apart (three days near
 * a ceiling), it counts them and returns the count, never who. It takes its database handle, as
 * every operator service does, so the job and `pnpm ctl alerts` read the same rows. It also keeps
 * the operators' acknowledgements (decision SQ7), each given and lifted only after its ledger row.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  sql,
} from "drizzle-orm";
import type { AnyColumn } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { AlertRuleId } from "@core/control-plane/alerts";
import type { AccountAlarmClaims } from "@core/proactive/account-alarm";
import type {
  AlertAck,
  AlertEvent,
  AlertState,
  TurnWindow,
} from "@core/telemetry/alerts";
import type { MinuteCount } from "@core/telemetry/cusum";
import {
  opsAlertAcks,
  opsAlertEvents,
  opsAlertRuns,
  opsAlertStates,
} from "../schema/alerts";
import type { alertVerdicts } from "../schema/alerts";
import {
  costLedger,
  costSpendWindows,
  telemetryPoints,
  telemetrySpans,
} from "../schema/audit";
import { backgroundTasks } from "../schema/tasks";
import { rollupWatermarks, serviceInstances } from "../schema/telemetry";
import type { AuditDatabase } from "./audit/ledger";
import { openVendorAccountIncidents } from "./compliance";
import { readStopDays, readWeekAccounts, stopChartWindow } from "./eq-counts";
import { ingestSources } from "./rollups";
import {
  foundersCounts,
  notSyntheticTrace,
  pointNotSynthetic,
  spanNotSynthetic,
} from "./founders";

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

/**
 * This minute's evaluation, for whichever replica asks first. Undefined means another one has it,
 * or had it less than `everyMs` ago.
 */
export async function claimAlertRun<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly everyMs: number }
) {
  const at = new Date(input.now);
  await database
    .insert(opsAlertRuns)
    .values({ job: "alerts", ranAt: new Date(0) })
    .onConflictDoNothing();
  const [claimed] = await database
    .update(opsAlertRuns)
    .set({ ranAt: at })
    .where(
      and(
        eq(opsAlertRuns.job, "alerts"),
        lt(opsAlertRuns.ranAt, new Date(input.now - input.everyMs))
      )
    )
    .returning({ purgedAt: opsAlertRuns.purgedAt });
  return claimed;
}

/** A vendor's "out" or "back" claim's row (RAP4). */
function accountJob(mail: "out" | "back", vendor: string) {
  return `account-${mail}:${vendor}`;
}

/** When a vendor's last "out" and "back" were claimed: the epoch where none ever was. */
async function accountClaimTimes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, vendor: string) {
  const out = accountJob("out", vendor);
  const back = accountJob("back", vendor);
  const rows = await database
    .select({ job: opsAlertRuns.job, ranAt: opsAlertRuns.ranAt })
    .from(opsAlertRuns)
    .where(inArray(opsAlertRuns.job, [out, back]));
  const at = (job: string) =>
    rows.find((row) => row.job === job)?.ranAt.getTime() ?? 0;
  return { outAt: at(out), backAt: at(back) };
}

/** Moves one claim's row from `from` to `to`, only if no other process moved it first. */
async function moveAccountClaim<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  job: string,
  from: number,
  to: number
) {
  const [row] = await database
    .update(opsAlertRuns)
    .set({ ranAt: new Date(to) })
    .where(
      and(eq(opsAlertRuns.job, job), eq(opsAlertRuns.ranAt, new Date(from)))
    )
    .returning({ job: opsAlertRuns.job });
  return row !== undefined;
}

/**
 * The vendor account alarm's claims (decision RAP4), in the alert job's own run table, as its
 * minute is claimed (`claimAlertRun`): an "out" is taken once for every process within the bound,
 * and only while no "out" waits for its "back"; a "back" once, after an "out", for a call sent after
 * it. Each move is one statement that changes the row only from the time it read.
 */
export function accountAlarmClaims<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>): AccountAlarmClaims {
  return {
    claimOut: async (vendor, at, quietMs) => {
      await database
        .insert(opsAlertRuns)
        .values([
          { job: accountJob("out", vendor), ranAt: new Date(0) },
          { job: accountJob("back", vendor), ranAt: new Date(0) },
        ])
        .onConflictDoNothing();
      const { outAt, backAt } = await accountClaimTimes(database, vendor);
      const outstanding = backAt < outAt;
      if (outstanding || outAt >= at - quietMs) {
        return { taken: false, outstanding, outAt };
      }
      if (
        await moveAccountClaim(database, accountJob("out", vendor), outAt, at)
      ) {
        return { taken: true, before: outAt, outAt: at };
      }
      const now = await accountClaimTimes(database, vendor);
      return {
        taken: false,
        outstanding: now.backAt < now.outAt,
        outAt: now.outAt,
      };
    },
    claimBack: async (vendor, at, sentAt) => {
      const { outAt, backAt } = await accountClaimTimes(database, vendor);
      const outstanding = backAt < outAt;
      if (!outstanding || sentAt <= outAt || at < outAt) {
        return { taken: false, outstanding, outAt };
      }
      if (
        await moveAccountClaim(database, accountJob("back", vendor), backAt, at)
      ) {
        return { taken: true, before: backAt, outAt };
      }
      // Another process took it between the read and the move.
      return { taken: false, outstanding: false, outAt };
    },
    release: async (vendor, mail, at, before) => {
      await moveAccountClaim(database, accountJob(mail, vendor), at, before);
    },
  };
}

/** Every rule's state that is not quiet. */
async function readAlertStates<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>): Promise<AlertState[]> {
  const rows = await database.select().from(opsAlertStates);
  return rows.map((row) => ({
    // SAFETY: the column's own check holds it to AL1 to AL21.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Checked by the database.
    rule: row.rule as AlertRuleId,
    scope: row.scope,
    firing: row.firing ?? undefined,
    since: row.since?.getTime(),
    pageHeldSince: row.pageHeldSince?.getTime(),
    ticketHeldSince: row.ticketHeldSince?.getTime(),
    clearSince: row.clearSince?.getTime(),
    lastPagedAt: row.lastPagedAt?.getTime(),
    value: row.value ?? undefined,
    evaluatedAt: row.evaluatedAt.getTime(),
  }));
}

function dateOf(at: number | undefined) {
  return at === undefined ? null : new Date(at);
}

/** The minute's states and events, in one transaction: states replaced, events added. */
export async function saveAlertMinute<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly states: readonly AlertState[];
    readonly events: readonly AlertEvent[];
  }
) {
  return database.transaction(async (transaction) => {
    await transaction.delete(opsAlertStates);
    if (input.states.length > 0) {
      await transaction.insert(opsAlertStates).values(
        input.states.map((state) => ({
          rule: state.rule,
          scope: state.scope,
          firing: state.firing ?? null,
          since: dateOf(state.since),
          pageHeldSince: dateOf(state.pageHeldSince),
          ticketHeldSince: dateOf(state.ticketHeldSince),
          clearSince: dateOf(state.clearSince),
          lastPagedAt: dateOf(state.lastPagedAt),
          value: state.value ?? null,
          evaluatedAt: new Date(state.evaluatedAt),
        }))
      );
    }
    if (input.events.length === 0) return [];
    return transaction
      .insert(opsAlertEvents)
      .values(
        input.events.map((event) => ({
          rule: event.rule,
          scope: event.scope,
          kind: event.kind,
          severity: event.severity,
          at: new Date(event.at),
          value: event.value ?? null,
          quoted: event.quoted ?? null,
          traces: [...event.traces],
          inhibited: event.inhibited,
        }))
      )
      .returning({ id: opsAlertEvents.id });
  });
}

/** What is firing now, pages first, for the API, the banner, the digest and `ctl alerts`. */
export async function firingAlerts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return database
    .select({
      rule: opsAlertStates.rule,
      scope: opsAlertStates.scope,
      firing: opsAlertStates.firing,
      since: opsAlertStates.since,
      value: opsAlertStates.value,
      evaluatedAt: opsAlertStates.evaluatedAt,
    })
    .from(opsAlertStates)
    .where(sql`${opsAlertStates.firing} IS NOT NULL`)
    .orderBy(
      sql`${opsAlertStates.firing} = 'ticket'`,
      asc(opsAlertStates.since),
      asc(opsAlertStates.rule)
    );
}

/** What changed, newest first. */
export async function alertHistory<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly since: Date; readonly limit: number }
) {
  return database
    .select({
      id: opsAlertEvents.id,
      rule: opsAlertEvents.rule,
      scope: opsAlertEvents.scope,
      kind: opsAlertEvents.kind,
      severity: opsAlertEvents.severity,
      at: opsAlertEvents.at,
      value: opsAlertEvents.value,
      inhibited: opsAlertEvents.inhibited,
      // A founder's verdict on it, if one was given (TP-VERDICT-COLUMN, B2X8).
      verdict: opsAlertEvents.verdict,
    })
    .from(opsAlertEvents)
    .where(gte(opsAlertEvents.at, input.since))
    .orderBy(desc(opsAlertEvents.at))
    .limit(input.limit);
}

/**
 * How many alert events there have been since then, counted in the database: the console's figure,
 * which had been the length of the capped history (200, when 30 days held 256; 2026-11-30).
 */
export async function alertEventCount<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, input: { readonly since: Date }) {
  const [row] = await database
    .select({ events: sql<number>`count(*)::int` })
    .from(opsAlertEvents)
    .where(gte(opsAlertEvents.at, input.since));
  return row?.events ?? 0;
}

/** Pages not yet sent on that channel, oldest first. Older than `since` is history, never sent late. */
export async function pagesOwed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly since: Date; readonly channel: "chat" | "mail" }
) {
  return database
    .select({
      id: opsAlertEvents.id,
      rule: opsAlertEvents.rule,
      scope: opsAlertEvents.scope,
      kind: opsAlertEvents.kind,
      at: opsAlertEvents.at,
      value: opsAlertEvents.value,
      // Which percentile it is, for AL7 (OPS3-6).
      quoted: opsAlertEvents.quoted,
      traces: opsAlertEvents.traces,
    })
    .from(opsAlertEvents)
    .where(
      and(
        eq(opsAlertEvents.severity, "page"),
        inArray(opsAlertEvents.kind, ["fired", "escalated", "repeated"]),
        eq(opsAlertEvents.inhibited, false),
        gte(opsAlertEvents.at, input.since),
        input.channel === "chat"
          ? isNull(opsAlertEvents.chatSentAt)
          : isNull(opsAlertEvents.mailSentAt)
      )
    )
    .orderBy(asc(opsAlertEvents.at))
    .limit(50);
}

/** One page's mail, for whichever replica claims it first. */
async function claimPageMail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, at: number) {
  const [row] = await database
    .update(opsAlertEvents)
    .set({ mailSentAt: new Date(at) })
    .where(and(eq(opsAlertEvents.id, id), isNull(opsAlertEvents.mailSentAt)))
    .returning({ id: opsAlertEvents.id });
  return row !== undefined;
}

/** A mail that did not go is owed again. */
async function releasePageMail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  await database
    .update(opsAlertEvents)
    .set({ mailSentAt: null })
    .where(eq(opsAlertEvents.id, id));
}

/** One event as a verdict is given on it: its rule and kind, or nothing if there is no such id. */
export async function alertEvent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select({
      id: opsAlertEvents.id,
      rule: opsAlertEvents.rule,
      scope: opsAlertEvents.scope,
      kind: opsAlertEvents.kind,
      severity: opsAlertEvents.severity,
      at: opsAlertEvents.at,
      verdict: opsAlertEvents.verdict,
    })
    .from(opsAlertEvents)
    .where(eq(opsAlertEvents.id, id));
  return row;
}

/**
 * A founder's verdict on one event (TP-VERDICT-COLUMN). The caller has put it on the ledger
 * first; a later verdict on the same event replaces this one, and the ledger keeps both.
 */
export async function setAlertVerdict<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly verdict: (typeof alertVerdicts)[number];
  }
) {
  const [row] = await database
    .update(opsAlertEvents)
    .set({ verdict: input.verdict })
    .where(eq(opsAlertEvents.id, input.id))
    .returning({ id: opsAlertEvents.id });
  return row !== undefined;
}

/** Each rule's verdicts so far, counted by verdict, over every event still kept. */
export async function alertVerdictCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const rows = await database
    .select({
      rule: opsAlertEvents.rule,
      real: sql<number>`count(*) FILTER (WHERE ${opsAlertEvents.verdict} = 'real')::int`,
      falseAlarm: sql<number>`count(*) FILTER (WHERE ${opsAlertEvents.verdict} = 'false')::int`,
      unsure: sql<number>`count(*) FILTER (WHERE ${opsAlertEvents.verdict} = 'unsure')::int`,
    })
    .from(opsAlertEvents)
    .where(sql`${opsAlertEvents.verdict} IS NOT NULL`)
    .groupBy(opsAlertEvents.rule)
    .orderBy(asc(opsAlertEvents.rule));
  return rows;
}

/** Events past 13 months go, once an hour at most. */
async function purgeAlertEvents<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const gone = await database
    .delete(opsAlertEvents)
    .where(lt(opsAlertEvents.at, new Date(now - 396 * dayMs)))
    .returning({ id: opsAlertEvents.id });
  await database
    .delete(opsAlertAcks)
    .where(lt(opsAlertAcks.until, new Date(now - 396 * dayMs)));
  await database
    .update(opsAlertRuns)
    .set({ purgedAt: new Date(now) })
    .where(eq(opsAlertRuns.job, "alerts"));
  return gone.length;
}

// An operator's acknowledgement (decision SQ7) ----------------------------------------------

/** One rule's state in one scope, as `pnpm ctl alerts ack` checks it before anything is written. */
export async function alertState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, rule: string, scope: string) {
  const [row] = await database
    .select({
      firing: opsAlertStates.firing,
      since: opsAlertStates.since,
    })
    .from(opsAlertStates)
    .where(and(eq(opsAlertStates.rule, rule), eq(opsAlertStates.scope, scope)));
  return row;
}

/** An acknowledgement, kept once its ledger row is written. */
export async function giveAlertAck<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly rule: string;
    readonly scope: string;
    readonly firingSince: Date;
    readonly reason: string;
    readonly at: Date;
    readonly until: Date;
  }
) {
  const [row] = await database
    .insert(opsAlertAcks)
    .values(input)
    .returning({ id: opsAlertAcks.id });
  return row?.id;
}

/** Every acknowledgement of this rule in this scope that still holds, ended now. */
export async function liftAlertAcks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly rule: string; readonly scope: string; readonly at: Date }
) {
  const rows = await database
    .update(opsAlertAcks)
    .set({ liftedAt: input.at })
    .where(
      and(
        eq(opsAlertAcks.rule, input.rule),
        eq(opsAlertAcks.scope, input.scope),
        isNull(opsAlertAcks.liftedAt),
        gt(opsAlertAcks.until, input.at)
      )
    )
    .returning({ id: opsAlertAcks.id });
  return rows.length;
}

/** The acknowledgements that hold at this moment, as the evaluator takes them. */
export async function activeAlertAcks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number): Promise<AlertAck[]> {
  const rows = await database
    .select({
      rule: opsAlertAcks.rule,
      scope: opsAlertAcks.scope,
      since: opsAlertAcks.firingSince,
      until: opsAlertAcks.until,
    })
    .from(opsAlertAcks)
    .where(
      and(isNull(opsAlertAcks.liftedAt), gt(opsAlertAcks.until, new Date(now)))
    )
    .orderBy(asc(opsAlertAcks.until));
  return rows.map((row) => ({
    // SAFETY: the column's own check holds it to AL1 to AL21.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Checked by the database.
    rule: row.rule as AlertRuleId,
    scope: row.scope,
    since: row.since.getTime(),
    until: row.until.getTime(),
  }));
}

/** The acknowledgements given since then, newest first, for `pnpm ctl alerts`. */
export async function alertAcks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: Date) {
  return database
    .select({
      rule: opsAlertAcks.rule,
      scope: opsAlertAcks.scope,
      reason: opsAlertAcks.reason,
      at: opsAlertAcks.at,
      until: opsAlertAcks.until,
      liftedAt: opsAlertAcks.liftedAt,
    })
    .from(opsAlertAcks)
    .where(gte(opsAlertAcks.until, since))
    .orderBy(desc(opsAlertAcks.at))
    .limit(50);
}

// What each rule is judged on -------------------------------------------------------------

/** Turns good and in all over each window, from the `turn` spans the status page reads too. */
export async function turnWindows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly now: number;
    readonly minutes: readonly number[];
    readonly bad: readonly string[];
  }
): Promise<TurnWindow[]> {
  const longest = Math.max(...input.minutes);
  const isBad = sql`${telemetrySpans.outcome} IN (${sql.join(
    input.bad.map((outcome) => sql`${outcome}`),
    sql`, `
  )})`;
  const columns = Object.fromEntries(
    input.minutes.flatMap((minutes) => {
      const since = new Date(input.now - minutes * minuteMs);
      return [
        [
          `total${String(minutes)}`,
          sql<number>`count(*) FILTER (WHERE ${telemetrySpans.startedAt} >= ${since})::int`,
        ],
        [
          `bad${String(minutes)}`,
          sql<number>`count(*) FILTER (WHERE ${telemetrySpans.startedAt} >= ${since} AND ${isBad})::int`,
        ],
      ];
    })
  );
  const [row] = await database
    .select(columns)
    .from(telemetrySpans)
    .where(
      and(
        eq(telemetrySpans.name, "turn"),
        gte(telemetrySpans.startedAt, new Date(input.now - longest * minuteMs)),
        lt(telemetrySpans.startedAt, new Date(input.now)),
        // A synthetic run's turns, its deliberate failures among them, burn nobody's budget (DOP4).
        spanNotSynthetic
      )
    );
  return input.minutes.map((minutes) => {
    const total = row?.[`total${String(minutes)}`] ?? 0;
    const bad = row?.[`bad${String(minutes)}`] ?? 0;
    return { minutes, good: total - bad, total };
  });
}

/** Billed tries in the window, by adapter, and how many nobody could price. */
async function callsByAdapter<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: Date) {
  const rows = await database
    .select({
      adapter: costLedger.adapter,
      calls: sql<number>`count(*)::int`,
      unpriced: sql<number>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL)::int`,
    })
    .from(costLedger)
    .where(gte(costLedger.at, since))
    .groupBy(costLedger.adapter);
  return rows;
}

/**
 * Jobs that finished since then, done or failed, read the way the founders' own count reads the
 * failed ones (`foundersCounts`), so AL18's share has its denominator from the same rows. A
 * cancelled job neither worked nor failed, so it is in neither.
 */
async function jobsFinished<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: Date) {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(backgroundTasks)
    .where(
      and(
        inArray(backgroundTasks.status, ["done", "failed"]),
        gte(backgroundTasks.updatedAt, since),
        notSyntheticTrace(backgroundTasks.traceId)
      )
    );
  return row?.count ?? 0;
}

/** Known spend in the window, per market. */
async function spendByMarket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: Date) {
  const rows = await database
    .select({
      market: costLedger.market,
      micros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
    })
    .from(costLedger)
    .where(gte(costLedger.at, since))
    .groupBy(costLedger.market);
  return new Map(rows.map((row) => [row.market, row.micros]));
}

/**
 * Known spend per market in each of the last `hours` whole hours before `now`, newest first:
 * [now − 1 h, now) is the first. AL1's pace reads them (TP-AL1-EWMA). Each hour ends at `now`, not
 * on the clock, so the pace moves a minute at a time, as the alert job does.
 */
async function spendByMarketHours<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly hours: number }
) {
  const now = new Date(input.now);
  const since = new Date(input.now - input.hours * 60 * minuteMs);
  const rows = await database
    .select({
      market: costLedger.market,
      hour: sql<number>`floor(extract(epoch from (${now}::timestamptz - ${costLedger.at})) / 3600)::int`,
      micros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
    })
    .from(costLedger)
    .where(and(gte(costLedger.at, since), lt(costLedger.at, now)))
    .groupBy(costLedger.market, sql`2`);
  const byMarket = new Map<string, number[]>();
  for (const row of rows) {
    if (row.hour < 0 || row.hour >= input.hours) continue;
    const hours =
      byMarket.get(row.market) ?? Array.from({ length: input.hours }, () => 0);
    hours[row.hour] = (hours[row.hour] ?? 0) + row.micros;
    byMarket.set(row.market, hours);
  }
  return byMarket;
}

/**
 * Known spend per market in each minute of [since, until), as AL1's replay reads the ledger
 * (`pnpm ctl alerts replay AL1`): for each market, the minute's index from `since` and its sum.
 * Read only, and only sums: no row, no account.
 */
export async function spendByMarketMinutes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly since: Date; readonly until: Date }
) {
  const rows = await database
    .select({
      market: costLedger.market,
      minute: sql<number>`floor(extract(epoch from (${costLedger.at} - ${input.since}::timestamptz)) / 60)::int`,
      micros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
    })
    .from(costLedger)
    .where(and(gte(costLedger.at, input.since), lt(costLedger.at, input.until)))
    .groupBy(costLedger.market, sql`2`);
  const byMarket = new Map<string, Map<number, number>>();
  for (const row of rows) {
    const minutes = byMarket.get(row.market) ?? new Map<number, number>();
    minutes.set(row.minute, (minutes.get(row.minute) ?? 0) + row.micros);
    byMarket.set(row.market, minutes);
  }
  return byMarket;
}

/**
 * Accounts whose counted spend in the window starting `day` is past their market's line, per
 * market (AL21): known spend and each call nobody could price at the market's stand-in, exactly as
 * the ceiling counts it (`decideSpend`). Counted in the database; only how many comes back.
 */
async function accountsOverCeiling<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly day: Date;
    readonly lineByMarket: ReadonlyMap<
      string,
      { readonly lineMicros: number; readonly unknownCallMicros: number }
    >;
  }
) {
  const counts = new Map<string, number>();
  for (const [market, line] of input.lineByMarket) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of markets, one count each.
    const [row] = await database
      .select({ accounts: sql<number>`count(*)::int` })
      .from(costSpendWindows)
      .where(
        and(
          eq(costSpendWindows.market, market),
          eq(costSpendWindows.windowStart, input.day),
          sql`${costSpendWindows.knownMicros} + ${costSpendWindows.unknownCalls} * ${line.unknownCallMicros} > ${line.lineMicros}`
        )
      );
    counts.set(market, row?.accounts ?? 0);
  }
  return counts;
}

/**
 * A metric's sum over a window, per combination of these labels' values ("none" where a point has
 * no such label), for AL19's shares: the route by market and by reading, and the like.
 */
async function pointSumsBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly name: string;
    readonly since: Date;
    readonly until: Date;
    readonly labels: readonly string[];
  }
) {
  const columns = input.labels.map(
    (label) =>
      sql<string>`coalesce(${telemetryPoints.labels} ->> ${label}, 'none')`
  );
  const rows = await database
    .select({
      key: sql<string>`concat_ws('|', ${sql.join(columns, sql`, `)})`,
      sum: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
    })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, input.name),
        gte(telemetryPoints.at, input.since),
        lt(telemetryPoints.at, input.until)
      )
    )
    .groupBy(sql`1`);
  return rows.map((row) => ({
    labels: Object.fromEntries(
      input.labels.map((label, index) => [
        label,
        row.key.split("|")[index] ?? "none",
      ])
    ),
    sum: row.sum,
  }));
}

/** When the newest agent replica started: a deploy, or a restart, which AL19 anchors on. */
async function latestAgentStart<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const [row] = await database
    .select({ at: sql<Date | null>`max(${serviceInstances.startedAt})` })
    .from(serviceInstances)
    .where(eq(serviceInstances.serviceClass, "agent"));
  return row?.at ? new Date(row.at).getTime() : undefined;
}

/**
 * A metric's sum per label value over the window, from `since` up to `until` (left open, now by
 * default). A window a week back has to stop a week back: left open, it took in the minutes it was
 * compared with, so AL5's baseline was never under its own count and AL5 could not page once a
 * cell had 28 days of history (telemetry-privacy I1, decision GA5).
 */
export async function pointSums<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly names: readonly string[];
    readonly since: Date;
    readonly until?: Date | undefined;
    readonly label: string | undefined;
    readonly where?: Readonly<Record<string, readonly string[]>> | undefined;
  }
) {
  if (input.names.length === 0) return new Map<string, number>();
  const key =
    input.label === undefined
      ? sql<string>`${telemetryPoints.name}`
      : sql<string>`coalesce(${telemetryPoints.labels} ->> ${input.label}, 'none')`;
  const rows = await database
    .select({
      key,
      sum: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
    })
    .from(telemetryPoints)
    .where(
      and(
        inArray(telemetryPoints.name, [...input.names]),
        gte(telemetryPoints.at, input.since),
        ...(input.until === undefined
          ? []
          : [lt(telemetryPoints.at, input.until)]),
        ...Object.entries(input.where ?? {}).map(([label, values]) =>
          inArray(sql<string>`${telemetryPoints.labels} ->> ${label}`, [
            ...values,
          ])
        )
      )
    )
    // By position: the same expression with bound values is a different one to Postgres.
    .groupBy(sql`1`);
  return new Map(rows.map((row) => [row.key, row.sum]));
}

/** Each label value's newest point of one metric since then, keyed as `a|b`. */
export async function latestPoints<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly name: string;
    readonly since: Date;
    readonly labels: readonly string[];
  }
) {
  const rows = await database
    .select({ labels: telemetryPoints.labels, value: telemetryPoints.value })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, input.name),
        gte(telemetryPoints.at, input.since)
      )
    )
    .orderBy(desc(telemetryPoints.at))
    .limit(5000);
  const newest = new Map<string, number>();
  for (const row of rows) {
    const key =
      input.labels.length === 0
        ? "all"
        : input.labels.map((label) => row.labels[label] ?? "none").join("|");
    if (!newest.has(key)) newest.set(key, row.value);
  }
  return newest;
}

/** Each place's failures in each of the last so many whole minutes, oldest first. */
export async function failuresByMinute<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly minutes: number }
) {
  const end = Math.floor(input.now / minuteMs) * minuteMs;
  const start = end - input.minutes * minuteMs;
  const rows = await database
    .select({
      place: sql<string>`coalesce(${telemetryPoints.labels} ->> 'type', 'other')`,
      minute: sql<number>`floor(extract(epoch from ${telemetryPoints.at}) / 60)::float8`,
      count: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
    })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, "ops.failure"),
        gte(telemetryPoints.at, new Date(start)),
        lt(telemetryPoints.at, new Date(end)),
        pointNotSynthetic
      )
    )
    .groupBy(sql`1`, sql`2`);
  const byPlace = new Map<string, number[]>();
  for (const row of rows) {
    const index = row.minute - start / minuteMs;
    if (index < 0 || index >= input.minutes) continue;
    const counts =
      byPlace.get(row.place) ?? Array.from({ length: input.minutes }, () => 0);
    counts[index] = (counts[index] ?? 0) + row.count;
    byPlace.set(row.place, counts);
  }
  return byPlace;
}

/** Which whole minute since the epoch a column's instant falls in. */
function minuteOf(at: AnyColumn) {
  return sql<number>`floor(extract(epoch from ${at}) / 60)::float8`;
}

/**
 * Each adapter's vendor errors and billed tries in each of the last so many whole minutes, oldest
 * first, for AL5's CUSUM (decision DOP3): errors from `vendor.errors` (one point per failed call,
 * however many times it was retried), tries from the cost ledger. A minute's tries are never fewer
 * than its errors, as the share arm reads them, since a try that failed is not always billed. The
 * adapters with an error in the span come back, and any `adapters` named, so a history is read for
 * an adapter whose errors are all in the window.
 */
export async function vendorMinutes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly now: number;
    readonly minutes: number;
    readonly adapters?: readonly string[] | undefined;
  }
) {
  const end = Math.floor(input.now / minuteMs) * minuteMs;
  const start = end - input.minutes * minuteMs;
  const errors = await database
    .select({
      adapter: sql<string>`coalesce(${telemetryPoints.labels} ->> 'adapter', 'none')`,
      minute: minuteOf(telemetryPoints.at),
      count: sql<number>`coalesce(sum(${telemetryPoints.value}), 0)::float8`,
    })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, "vendor.errors"),
        gte(telemetryPoints.at, new Date(start)),
        lt(telemetryPoints.at, new Date(end))
      )
    )
    .groupBy(sql`1`, sql`2`);
  const adapters = [
    ...new Set([
      ...errors.map((row) => row.adapter),
      ...(input.adapters ?? []),
    ]),
  ];
  if (adapters.length === 0) return new Map<string, MinuteCount[]>();
  const tries = await database
    .select({
      adapter: costLedger.adapter,
      minute: minuteOf(costLedger.at),
      count: sql<number>`count(*)::float8`,
    })
    .from(costLedger)
    .where(
      and(
        inArray(costLedger.adapter, adapters),
        gte(costLedger.at, new Date(start)),
        lt(costLedger.at, new Date(end))
      )
    )
    .groupBy(sql`1`, sql`2`);
  const byAdapter = new Map(
    adapters.map((adapter) => [
      adapter,
      Array.from({ length: input.minutes }, () => ({ errors: 0, tries: 0 })),
    ])
  );
  const place = (
    rows: readonly {
      readonly adapter: string;
      readonly minute: number;
      readonly count: number;
    }[],
    field: "errors" | "tries"
  ) => {
    for (const row of rows) {
      const slot = byAdapter.get(row.adapter)?.[row.minute - start / minuteMs];
      if (slot) slot[field] += row.count;
    }
  };
  place(errors, "errors");
  place(tries, "tries");
  return new Map(
    [...byAdapter].map(([adapter, minutes]) => [
      adapter,
      minutes.map(({ errors: events, tries: trials }): MinuteCount => ({
        trials: Math.max(trials, events),
        events,
      })),
    ])
  );
}

/**
 * When each market's last turn started, and whether it had any in the recent days: a person's
 * own turns only. A reach we started (`trigger: proactive`) carries its market on its root too, and
 * is not someone messaging, so it never makes a market look awake.
 */
async function lastTurnByMarket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: Date) {
  const rows = await database
    .select({
      market: sql<string>`coalesce(${telemetrySpans.attributes} ->> 'market', 'none')`,
      last: sql<Date>`max(${telemetrySpans.startedAt})`,
    })
    .from(telemetrySpans)
    .where(
      and(
        eq(telemetrySpans.name, "turn"),
        gte(telemetrySpans.startedAt, since),
        sql`${telemetrySpans.attributes} ->> 'trigger' is null`
      )
    )
    .groupBy(sql`1`);
  return new Map(rows.map((row) => [row.market, new Date(row.last).getTime()]));
}

/**
 * How many accounts in each market had a billed call since then (AL11): the spend windows' own
 * rows, one an account a day, counted inside the database. Only how many comes back, never whose.
 */
async function activeAccountsByMarket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: Date) {
  const rows = await database
    .select({
      market: costSpendWindows.market,
      accounts: sql<number>`count(distinct ${costSpendWindows.subjectRef})::int`,
    })
    .from(costSpendWindows)
    .where(gte(costSpendWindows.windowStart, since))
    .groupBy(costSpendWindows.market);
  return new Map(rows.map((row) => [row.market, row.accounts]));
}

/** The oldest telemetry this cell holds, for whether a rule has the history it compares with. */
async function firstPointAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const [row] = await database
    .select({ at: sql<Date | null>`min(${telemetryPoints.at})` })
    .from(telemetryPoints);
  return row?.at ? new Date(row.at).getTime() : undefined;
}

/**
 * Accounts at or past a share of their market's daily ceiling, per market, today. A spend window
 * is one account's day, so this counts rows; it never reads whose.
 */
export async function accountsNearCeiling<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly day: Date;
    readonly thresholdByMarket: ReadonlyMap<string, number>;
  }
) {
  const rows = await database
    .select({
      market: costSpendWindows.market,
      known: costSpendWindows.knownMicros,
    })
    .from(costSpendWindows)
    .where(eq(costSpendWindows.windowStart, input.day));
  const active = new Map<string, number>();
  const near = new Map<string, number>();
  for (const row of rows) {
    active.set(row.market, (active.get(row.market) ?? 0) + 1);
    const threshold = input.thresholdByMarket.get(row.market);
    if (threshold !== undefined && row.known >= threshold) {
      near.set(row.market, (near.get(row.market) ?? 0) + 1);
    }
  }
  return { active, near };
}

/**
 * Accounts at or past the share on every one of these days, per market (AL12). The rows are
 * matched to each other inside the database, and only how many there are comes back.
 */
export async function accountsNearCeilingDaysRunning<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly days: readonly Date[];
    readonly thresholdByMarket: ReadonlyMap<string, number>;
  }
) {
  const counts = new Map<string, number>();
  for (const [market, threshold] of input.thresholdByMarket) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of markets, one count each.
    const [row] = await database
      .select({
        accounts: sql<number>`count(*)::int`,
      })
      .from(
        database
          .select({ subject: costSpendWindows.subjectRef })
          .from(costSpendWindows)
          .where(
            and(
              eq(costSpendWindows.market, market),
              inArray(costSpendWindows.windowStart, [...input.days]),
              gte(costSpendWindows.knownMicros, threshold)
            )
          )
          .groupBy(costSpendWindows.subjectRef)
          .having(sql`count(*) = ${input.days.length}`)
          .as("running")
      );
    if ((row?.accounts ?? 0) > 0) counts.set(market, row?.accounts ?? 0);
  }
  return counts;
}

/**
 * How far behind each rollup of what arrives is, in minutes, at the most: the points' and the
 * spans' own watermarks. The same table holds the purge horizons, about 35 days back by design;
 * read with them, the lag was always some 50,000 minutes and AL13 fired from 11-12 on with every
 * rollup fresh (2026-11-30).
 */
async function rollupLagMinutes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const rows = await database
    .select({ watermark: rollupWatermarks.watermark })
    .from(rollupWatermarks)
    .where(inArray(rollupWatermarks.source, Object.values(ingestSources)));
  if (rows.length === 0) return undefined;
  return Math.max(
    ...rows.map((row) => (now - row.watermark.getTime()) / minuteMs)
  );
}

/** Latency samples of one metric with these labels over the window: p50, p95 and how many. */
export async function latencyOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly name: string;
    readonly labels: Readonly<Record<string, string | undefined>>;
    readonly since: Date;
  }
) {
  const [row] = await database
    .select({
      samples: sql<number>`count(*)::int`,
      p50: sql<
        number | null
      >`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${telemetryPoints.value})`,
      p95: sql<
        number | null
      >`percentile_cont(0.95) WITHIN GROUP (ORDER BY ${telemetryPoints.value})`,
    })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, input.name),
        gte(telemetryPoints.at, input.since),
        ...Object.entries(input.labels).flatMap(([label, value]) =>
          value === undefined
            ? []
            : [sql`${telemetryPoints.labels} ->> ${label} = ${value}`]
        )
      )
    );
  return {
    samples: row?.samples ?? 0,
    p50: row?.p50 ?? undefined,
    p95: row?.p95 ?? undefined,
  };
}

/** Every query the alert job runs, bound to one database, for the composition root. */
export function alertQueries<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return {
    claimRun: (input: Parameters<typeof claimAlertRun>[1]) =>
      claimAlertRun(database, input),
    readStates: () => readAlertStates(database),
    saveMinute: (input: Parameters<typeof saveAlertMinute>[1]) =>
      saveAlertMinute(database, input),
    pagesOwed: (input: Parameters<typeof pagesOwed>[1]) =>
      pagesOwed(database, input),
    claimPageMail: (id: string, at: number) => claimPageMail(database, id, at),
    releasePageMail: (id: string) => releasePageMail(database, id),
    purge: (now: number) => purgeAlertEvents(database, now),
    turnWindows: (input: Parameters<typeof turnWindows>[1]) =>
      turnWindows(database, input),
    callsByAdapter: (since: Date) => callsByAdapter(database, since),
    jobsFinished: (since: Date) => jobsFinished(database, since),
    spendByMarket: (since: Date) => spendByMarket(database, since),
    pointSums: (input: Parameters<typeof pointSums>[1]) =>
      pointSums(database, input),
    latestPoints: (input: Parameters<typeof latestPoints>[1]) =>
      latestPoints(database, input),
    failuresByMinute: (input: Parameters<typeof failuresByMinute>[1]) =>
      failuresByMinute(database, input),
    vendorMinutes: (input: Parameters<typeof vendorMinutes>[1]) =>
      vendorMinutes(database, input),
    lastTurnByMarket: (since: Date) => lastTurnByMarket(database, since),
    activeAccountsByMarket: (since: Date) =>
      activeAccountsByMarket(database, since),
    firstPointAt: () => firstPointAt(database),
    accountsNearCeiling: (input: Parameters<typeof accountsNearCeiling>[1]) =>
      accountsNearCeiling(database, input),
    accountsNearCeilingDaysRunning: (
      input: Parameters<typeof accountsNearCeilingDaysRunning>[1]
    ) => accountsNearCeilingDaysRunning(database, input),
    rollupLagMinutes: (now: number) => rollupLagMinutes(database, now),
    latencyOf: (input: Parameters<typeof latencyOf>[1]) =>
      latencyOf(database, input),
    openAccountIncidents: () => openVendorAccountIncidents(database),
    foundersCounts: (input: Parameters<typeof foundersCounts>[1]) =>
      foundersCounts(database, input),
    spendByMarketHours: (input: Parameters<typeof spendByMarketHours>[1]) =>
      spendByMarketHours(database, input),
    accountsOverCeiling: (input: Parameters<typeof accountsOverCeiling>[1]) =>
      accountsOverCeiling(database, input),
    pointSumsBy: (input: Parameters<typeof pointSumsBy>[1]) =>
      pointSumsBy(database, input),
    latestAgentStart: () => latestAgentStart(database),
    /** E12's stop chart's days for each market, ending this UTC day. */
    stopDays: (to: string) => readStopDays(database, stopChartWindow(to)),
    weekAccounts: (day: string) => readWeekAccounts(database, day),
    activeAcks: (now: number) => activeAlertAcks(database, now),
  };
}
export type AlertQueries = ReturnType<typeof alertQueries>;
