/**
 * The usage counts, written (decision OV8). One identity's events are applied in order under its
 * own row's lock, so two replicas can never both start a session for one message; what each event
 * adds goes to the lifetime totals and to the local day it lands on, in one transaction.
 *
 * An identity's row is made by its first message in, which is when it signed up as far as the
 * counts can tell. A stopped identity's rows take nothing more, and age out. Every write is a
 * count, a code, a day or a duration.
 */
import { and, eq, inArray, lt, lte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { emptyHistogram, record } from "@core/telemetry/histogram";
import type { Histogram } from "@core/telemetry/histogram";
import type { Population } from "@core/telemetry/population";
import { addDeltas, emptyDelta, stepUsage } from "@core/telemetry/usage";
import type {
  AccountState,
  UsageDelta,
  UsageEvent,
} from "@core/telemetry/usage";
import { usageAccounts, usageDays } from "../schema/usage";
import type { AuditDatabase } from "./audit/ledger";

/** One event for one identity, as the meter hands it over: refs and codes, never a person. */
export interface UsageRow {
  readonly identityRef: string;
  /** Known at the door, which is the only place an account's row is made. */
  readonly personRef?: string | undefined;
  readonly market: string;
  readonly channel?: string | undefined;
  readonly population?: Population | undefined;
  readonly event: UsageEvent;
}

type AccountRow = typeof usageAccounts.$inferSelect;

function stateOf(row: AccountRow): AccountState {
  return {
    signedUpAt: row.signedUpAt.getTime(),
    signupDay: row.signupDay,
    lastActiveAt: row.lastActiveAt?.getTime(),
    lastActiveDay: row.lastActiveDay ?? undefined,
    lastMomentAt: row.lastMomentAt?.getTime(),
    sessionStartedAt: row.sessionStartedAt?.getTime(),
    sessionEvents: row.sessionEvents,
    sessionEngaged: row.sessionEngaged,
    lastCountedMinute: row.lastCountedMinute ?? undefined,
    activatedAt: row.activatedAt?.getTime(),
    firstValueKind: row.firstValueKind ?? undefined,
    firstValueMs: row.firstValueMs ?? undefined,
    firstBubbleMs: row.firstBubbleMs ?? undefined,
    firstAskMs: row.firstAskMs ?? undefined,
    activeDayBits: row.activeDayBits,
    activeWeekBits: row.activeWeekBits,
    activeMonthBits: row.activeMonthBits,
  };
}

const date = (at: number | undefined) =>
  at === undefined ? null : new Date(at);

/** A count map plus a delta's, as the row's new value. */
function plusMap(
  current: Readonly<Record<string, number>>,
  added: Readonly<Record<string, number>>
) {
  const keys = new Set([...Object.keys(current), ...Object.keys(added)]);
  return Object.fromEntries(
    [...keys].map((key) => [key, (current[key] ?? 0) + (added[key] ?? 0)])
  );
}

function plusOutcomes(
  current: Readonly<
    Record<string, { ok: number; failed: number; denied: number }>
  >,
  added: UsageDelta["toolCallsByFamily"]
) {
  const next = { ...current };
  for (const [key, value] of Object.entries(added)) {
    const was = next[key] ?? { ok: 0, failed: 0, denied: 0 };
    next[key] = {
      ok: was.ok + value.ok,
      failed: was.failed + value.failed,
      denied: was.denied + value.denied,
    };
  }
  return next;
}

function plusTasks(
  current: Readonly<Record<string, { started: number; done: number }>>,
  added: UsageDelta["tasksByKind"]
) {
  const next = { ...current };
  for (const [key, value] of Object.entries(added)) {
    const was = next[key] ?? { started: 0, done: 0 };
    next[key] = {
      started: was.started + value.started,
      done: was.done + value.done,
    };
  }
  return next;
}

/** Every count column, as a row holds it, plus a delta. */
function countsAfter(
  row: Pick<
    AccountRow,
    | "sessions"
    | "engagedSessions"
    | "sessionMs"
    | "activeMinutes"
    | "agentMs"
    | "turns"
    | "failedTurns"
    | "bubblesOut"
    | "valueEvents"
    | "approvalsAsked"
    | "approvalsGranted"
    | "approvalsDenied"
    | "proactiveReceived"
    | "proactiveAnswered"
    | "browserMs"
    | "inboundByKind"
    | "toolCallsByFamily"
    | "tasksByKind"
    | "valueByFamily"
  >,
  delta: UsageDelta
) {
  return {
    sessions: row.sessions + delta.sessions,
    engagedSessions: row.engagedSessions + delta.engagedSessions,
    sessionMs: row.sessionMs + delta.sessionMs,
    activeMinutes: row.activeMinutes + delta.activeMinutes,
    agentMs: row.agentMs + delta.agentMs,
    turns: row.turns + delta.turns,
    failedTurns: row.failedTurns + delta.failedTurns,
    bubblesOut: row.bubblesOut + delta.bubblesOut,
    valueEvents: row.valueEvents + delta.valueEvents,
    approvalsAsked: row.approvalsAsked + delta.approvalsAsked,
    approvalsGranted: row.approvalsGranted + delta.approvalsGranted,
    approvalsDenied: row.approvalsDenied + delta.approvalsDenied,
    proactiveReceived: row.proactiveReceived + delta.proactiveReceived,
    proactiveAnswered: row.proactiveAnswered + delta.proactiveAnswered,
    browserMs: row.browserMs + delta.browserMs,
    inboundByKind: plusMap(row.inboundByKind, delta.inboundByKind),
    toolCallsByFamily: plusOutcomes(
      row.toolCallsByFamily,
      delta.toolCallsByFamily
    ),
    tasksByKind: plusTasks(row.tasksByKind, delta.tasksByKind),
    valueByFamily: plusMap(row.valueByFamily, delta.valueByFamily),
  };
}

/** Apply one identity's events in order, inside the caller's transaction. */
async function applyIdentity<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: AuditDatabase<TQuery, TSchema>,
  identityRef: string,
  rows: readonly UsageRow[]
) {
  let [account] = await transaction
    .select()
    .from(usageAccounts)
    .where(eq(usageAccounts.identityRef, identityRef))
    .for("update");
  if (!account) {
    // Only a message in makes the row: before it, there is nobody to count.
    const first = rows.find(
      (row) =>
        row.event.type === "inbound" &&
        row.personRef !== undefined &&
        row.channel !== undefined
    );
    if (first?.event.type !== "inbound") return 0;
    [account] = await transaction
      .insert(usageAccounts)
      .values({
        identityRef,
        personRef: first.personRef ?? "",
        market: first.market,
        channel: first.channel ?? "unknown",
        population: first.population ?? "none",
        signedUpAt: new Date(first.event.at),
        signupDay: first.event.day,
      })
      .onConflictDoNothing()
      .returning();
    if (!account) return 0;
  }
  if (account.stoppedAt) return 0;
  let state = stateOf(account);
  let lifetime = emptyDelta();
  const days = new Map<string, { delta: UsageDelta; delivered: number[] }>();
  for (const row of rows) {
    const stepped = stepUsage(state, row.event);
    state = stepped.state;
    lifetime = addDeltas(lifetime, stepped.delta);
    const day = days.get(stepped.day) ?? { delta: emptyDelta(), delivered: [] };
    day.delta = addDeltas(day.delta, stepped.delta);
    if (stepped.deliveredMs !== undefined)
      day.delivered.push(stepped.deliveredMs);
    days.set(stepped.day, day);
  }
  // The door says who they are now: after a link, the home account's person (OV27).
  const person = rows.find((row) => row.personRef !== undefined)?.personRef;
  await transaction
    .update(usageAccounts)
    .set({
      ...countsAfter(account, lifetime),
      activeDays: account.activeDays + lifetime.activeDays,
      personRef: person ?? account.personRef,
      lastActiveAt: date(state.lastActiveAt),
      lastActiveDay: state.lastActiveDay ?? null,
      lastMomentAt: date(state.lastMomentAt),
      sessionStartedAt: date(state.sessionStartedAt),
      sessionEvents: state.sessionEvents,
      sessionEngaged: state.sessionEngaged,
      lastCountedMinute: state.lastCountedMinute ?? null,
      activatedAt: date(state.activatedAt),
      firstValueKind: state.firstValueKind ?? null,
      firstValueMs: state.firstValueMs ?? null,
      firstBubbleMs: state.firstBubbleMs ?? null,
      firstAskMs: state.firstAskMs ?? null,
      activeDayBits: state.activeDayBits,
      activeWeekBits: state.activeWeekBits,
      activeMonthBits: state.activeMonthBits,
      updatedAt: sql`now()`,
    })
    .where(eq(usageAccounts.identityRef, identityRef));
  /* oxlint-disable eslint/no-await-in-loop -- One identity's few days, in one transaction. */
  for (const [day, { delta, delivered }] of days) {
    const [existing] = await transaction
      .select()
      .from(usageDays)
      .where(
        and(eq(usageDays.identityRef, identityRef), eq(usageDays.day, day))
      )
      .for("update");
    let histogram: Histogram = existing
      ? {
          scale: existing.deliveredScale,
          zero: existing.deliveredZero,
          offset: existing.deliveredOffset,
          counts: existing.deliveredCounts,
        }
      : emptyHistogram();
    for (const ms of delivered) histogram = record(histogram, ms);
    const shown = {
      deliveredScale: histogram.scale,
      deliveredZero: histogram.zero,
      deliveredOffset: histogram.offset,
      deliveredCounts: histogram.counts,
    };
    if (existing) {
      await transaction
        .update(usageDays)
        .set({
          ...countsAfter(existing, delta),
          ...shown,
          personRef: person ?? existing.personRef,
          updatedAt: sql`now()`,
        })
        .where(
          and(eq(usageDays.identityRef, identityRef), eq(usageDays.day, day))
        );
    } else {
      const zero = countsAfter(
        {
          ...emptyDelta(),
          sessionMs: 0,
          agentMs: 0,
          browserMs: 0,
        },
        delta
      );
      await transaction.insert(usageDays).values({
        identityRef,
        day,
        personRef: person ?? account.personRef,
        market: account.market,
        channel: account.channel,
        population: account.population,
        ...zero,
        ...shown,
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return rows.length;
}

/**
 * Apply a batch, one identity at a time, each in its own transaction, so one identity's failure
 * puts back only its own events. Returns how many events were counted.
 */
export async function applyUsage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, rows: readonly UsageRow[]) {
  const byIdentity = new Map<string, UsageRow[]>();
  for (const row of rows) {
    const list = byIdentity.get(row.identityRef) ?? [];
    list.push(row);
    byIdentity.set(row.identityRef, list);
  }
  let counted = 0;
  /* oxlint-disable eslint/no-await-in-loop -- Each identity in its own transaction, in order. */
  for (const [identityRef, events] of byIdentity) {
    counted += await database.transaction((transaction) =>
      applyIdentity(transaction, identityRef, events)
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return counted;
}

/**
 * They stopped us, or withdrew AI processing: nothing more is counted, and what is there freezes
 * and ages out with its days (D14).
 */
export async function freezeUsage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly identityRefs: readonly string[]; readonly at: Date }
) {
  if (input.identityRefs.length === 0) return 0;
  const frozen = await database
    .update(usageAccounts)
    .set({ stoppedAt: input.at })
    .where(inArray(usageAccounts.identityRef, [...input.identityRefs]))
    .returning({ id: usageAccounts.identityRef });
  return frozen.length;
}

/**
 * The latest calendar day any zone is on at an instant (UTC+14), as `YYYY-MM-DD`. A usage day is
 * written in its person's own zone, which a deletion's second pass no longer knows.
 */
function latestDayAt(at: number) {
  return new Date(at + 14 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * "Delete everything", and an age pause: every usage row of these identities and this person
 * goes. Run again ten minutes later, for a row a replica still held (D13).
 *
 * With `until`, the second pass's reach (A2S2): only a usage day up to the latest day any zone
 * was on at that instant, and an account not active since. A pass that runs days late then
 * takes what one on time would have taken, and what a person who came back did after is theirs.
 */
export async function eraseUsage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly identityRefs: readonly string[];
    readonly personRef?: string | undefined;
    readonly until?: Date | undefined;
  }
) {
  const identities = [...input.identityRefs];
  const lastDay =
    input.until === undefined ? undefined : latestDayAt(input.until.getTime());
  const ofThem = (
    identity: typeof usageAccounts.identityRef | typeof usageDays.identityRef,
    person: typeof usageAccounts.personRef | typeof usageDays.personRef
  ) =>
    input.personRef === undefined
      ? identities.length === 0
        ? sql`false`
        : inArray(identity, identities)
      : identities.length === 0
        ? eq(person, input.personRef)
        : sql`(${inArray(identity, identities)} OR ${eq(person, input.personRef)})`;
  const days = await database
    .delete(usageDays)
    .where(
      and(
        ofThem(usageDays.identityRef, usageDays.personRef),
        lastDay === undefined ? undefined : lte(usageDays.day, lastDay)
      )
    )
    .returning({ id: usageDays.identityRef });
  const accounts = await database
    .delete(usageAccounts)
    .where(
      and(
        ofThem(usageAccounts.identityRef, usageAccounts.personRef),
        lastDay === undefined
          ? undefined
          : sql`(${usageAccounts.lastActiveDay} IS NULL OR ${usageAccounts.lastActiveDay} <= ${lastDay})`
      )
    )
    .returning({ id: usageAccounts.identityRef });
  return days.length + accounts.length;
}

/** Days past their 35 go; an account stays while it is open. */
export async function purgeUsageDays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly before: string }
) {
  const gone = await database
    .delete(usageDays)
    .where(lt(usageDays.day, input.before))
    .returning({ id: usageDays.identityRef });
  return gone.length;
}

/** Everything the counts hold on one person, for their export: counts, codes and days only. */
export async function usageOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly identityRefs: readonly string[];
    readonly personRef?: string | undefined;
  }
) {
  const identities = [...input.identityRefs];
  if (identities.length === 0 && input.personRef === undefined) {
    return { accounts: [], days: [] };
  }
  const accountWhere =
    input.personRef === undefined
      ? inArray(usageAccounts.identityRef, identities)
      : identities.length === 0
        ? eq(usageAccounts.personRef, input.personRef)
        : sql`(${inArray(usageAccounts.identityRef, identities)} OR ${eq(usageAccounts.personRef, input.personRef)})`;
  const accounts = await database
    .select({
      channel: usageAccounts.channel,
      market: usageAccounts.market,
      signupDay: usageAccounts.signupDay,
      lastActiveDay: usageAccounts.lastActiveDay,
      activeDays: usageAccounts.activeDays,
      sessions: usageAccounts.sessions,
      sessionMs: usageAccounts.sessionMs,
      turns: usageAccounts.turns,
      inboundByKind: usageAccounts.inboundByKind,
      toolCallsByFamily: usageAccounts.toolCallsByFamily,
      tasksByKind: usageAccounts.tasksByKind,
      valueEvents: usageAccounts.valueEvents,
    })
    .from(usageAccounts)
    .where(accountWhere);
  const dayWhere =
    input.personRef === undefined
      ? inArray(usageDays.identityRef, identities)
      : identities.length === 0
        ? eq(usageDays.personRef, input.personRef)
        : sql`(${inArray(usageDays.identityRef, identities)} OR ${eq(usageDays.personRef, input.personRef)})`;
  const days = await database
    .select({
      day: usageDays.day,
      channel: usageDays.channel,
      sessions: usageDays.sessions,
      turns: usageDays.turns,
      inboundByKind: usageDays.inboundByKind,
      toolCallsByFamily: usageDays.toolCallsByFamily,
      valueEvents: usageDays.valueEvents,
    })
    .from(usageDays)
    .where(dayWhere)
    .orderBy(usageDays.day);
  return { accounts, days };
}
