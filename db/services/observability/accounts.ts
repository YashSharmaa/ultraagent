/**
 * The tester list and card (observability plan 3.8): one person's counts, codes,
 * days and durations, from `usage_accounts`, `usage_days` and the cost ledger, read as
 * `ops_person_reader`. A person is their account (`person_ref`), across every channel they have
 * linked. Nothing here holds a time finer than a day, since a sleep pattern is a fingerprint,
 * and nothing here holds a word anyone wrote. One function per number (OV31).
 */
import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { emptyHistogram, mergeAll, quantile } from "@core/telemetry/histogram";
import type { Histogram } from "@core/telemetry/histogram";
import type { Population } from "@core/telemetry/population";
import { costLedger } from "../../schema/audit";
import { betaInvites } from "../../schema/beta";
import { usageAccounts, usageDays } from "../../schema/usage";
import type { AuditDatabase } from "../audit/ledger";

const dayMs = 24 * 60 * 60_000;

/** `YYYY-MM-DD`, `days` before `day`. */
function dayBefore(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) - days * dayMs)
    .toISOString()
    .slice(0, 10);
}

/** Whole days from one day to another, or null when either is missing. */
function daysBetween(from: string | null, to: string | null) {
  if (from === null || to === null) return null;
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs
  );
}

/** A day, from an instant: never anything finer. */
function dayOf(at: Date | null) {
  return at === null ? null : at.toISOString().slice(0, 10);
}

/** People whose cards may be listed, by population and market, newest sign-up first. */
export async function accountList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly populations: readonly Population[];
    readonly market?: string | undefined;
  }
) {
  if (input.populations.length === 0) return [];
  return database
    .select({
      personRef: usageAccounts.personRef,
      market: sql<string>`min(${usageAccounts.market})`,
      population: sql<string>`min(${usageAccounts.population})`,
      channels: sql<number>`count(*)::int`,
      signupDay: sql<string>`min(${usageAccounts.signupDay})`,
      lastActiveDay: sql<string | null>`max(${usageAccounts.lastActiveDay})`,
      sessions: sql<number>`coalesce(sum(${usageAccounts.sessions}), 0)::int`,
      turns: sql<number>`coalesce(sum(${usageAccounts.turns}), 0)::int`,
    })
    .from(usageAccounts)
    .where(
      and(
        inArray(usageAccounts.population, [...input.populations]),
        input.market === undefined
          ? undefined
          : eq(usageAccounts.market, input.market)
      )
    )
    .groupBy(usageAccounts.personRef)
    .orderBy(desc(sql`min(${usageAccounts.signupDay})`));
}

/**
 * Whose chain a card's read goes on: the keyed subject hash of one of the person's own channel
 * identities, from the ledger's newest row for them. Undefined for someone with no row yet.
 */
export async function subjectOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, personRef: string) {
  const [row] = await database
    .select({ subject: costLedger.subjectRef })
    .from(costLedger)
    .where(
      and(eq(costLedger.personRef, personRef), isNotNull(costLedger.subjectRef))
    )
    .orderBy(desc(costLedger.at))
    .limit(1);
  const subject = row?.subject ?? undefined;
  return subject !== undefined && /^[a-f0-9]{16,64}$/u.test(subject)
    ? subject
    : undefined;
}

/**
 * The person who took up an invite, by the invite's own id and never its code (plan 3.8, F11):
 * the subject that accepted it, and that subject's person on the ledger. Undefined for an invite
 * nobody has taken up, or someone not yet on the ledger.
 */
export async function personOfInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, inviteId: string) {
  const [invite] = await database
    .select({ subject: betaInvites.acceptedBy })
    .from(betaInvites)
    .where(eq(betaInvites.id, inviteId))
    .limit(1);
  const subject = invite?.subject ?? undefined;
  if (subject === undefined || !/^[a-f0-9]{16,64}$/u.test(subject)) {
    return undefined;
  }
  const [row] = await database
    .select({ personRef: costLedger.personRef })
    .from(costLedger)
    .where(
      and(eq(costLedger.subjectRef, subject), isNotNull(costLedger.personRef))
    )
    .orderBy(desc(costLedger.at))
    .limit(1);
  const personRef = row?.personRef ?? undefined;
  return personRef === undefined ? undefined : { personRef, subject };
}

type OutcomeCounts = Readonly<
  Record<string, { ok: number; failed: number; denied: number }>
>;

function mergeOutcomes(maps: readonly OutcomeCounts[]) {
  const merged: Record<string, { ok: number; failed: number; denied: number }> =
    {};
  for (const map of maps) {
    for (const [family, counts] of Object.entries(map)) {
      const was = merged[family] ?? { ok: 0, failed: 0, denied: 0 };
      merged[family] = {
        ok: was.ok + counts.ok,
        failed: was.failed + counts.failed,
        denied: was.denied + counts.denied,
      };
    }
  }
  return merged;
}

function mergeCounts(maps: readonly Readonly<Record<string, number>>[]) {
  const merged: Record<string, number> = {};
  for (const map of maps) {
    for (const [key, count] of Object.entries(map)) {
      merged[key] = (merged[key] ?? 0) + count;
    }
  }
  return merged;
}

function mergeTasks(
  maps: readonly Readonly<Record<string, { started: number; done: number }>>[]
) {
  const merged: Record<string, { started: number; done: number }> = {};
  for (const map of maps) {
    for (const [kind, counts] of Object.entries(map)) {
      const was = merged[kind] ?? { started: 0, done: 0 };
      merged[kind] = {
        started: was.started + counts.started,
        done: was.done + counts.done,
      };
    }
  }
  return merged;
}

/** Calls by family, with how many failed or were refused: the error rate a card shows. */
function byFamily(map: OutcomeCounts) {
  return Object.entries(map)
    .map(([family, counts]) => {
      const calls = counts.ok + counts.failed + counts.denied;
      return {
        family,
        calls,
        failed: counts.failed,
        denied: counts.denied,
        errorRate: calls === 0 ? null : counts.failed / calls,
      };
    })
    .toSorted((a, b) => b.calls - a.calls || a.family.localeCompare(b.family));
}

const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0);

function medianOf(values: readonly number[]) {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? null)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * One person's card, or undefined for nobody. `today` is the cell's day, as `YYYY-MM-DD`: the
 * 7- and 28-day windows end on it. Every figure is a count, a code, a day or a duration.
 */
export async function accountCard<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly personRef: string; readonly today: string }
) {
  const accounts = await database
    .select()
    .from(usageAccounts)
    .where(eq(usageAccounts.personRef, input.personRef));
  if (accounts.length === 0) return undefined;
  const since28 = dayBefore(input.today, 27);
  const since7 = dayBefore(input.today, 6);
  const [days, spend] = await Promise.all([
    database
      .select()
      .from(usageDays)
      .where(
        and(
          eq(usageDays.personRef, input.personRef),
          gte(usageDays.day, since28)
        )
      ),
    database
      .select({
        // A bigint can come back as a string, as Postgres's driver gives one.
        knownMicros: sql<
          string | number
        >`coalesce(sum(${costLedger.costMicros}), 0)::bigint`,
        unknownCalls: sql<number>`count(*) filter (where ${costLedger.costMicros} is null)::int`,
        last28Micros: sql<
          string | number
        >`coalesce(sum(${costLedger.costMicros}) filter (where ${costLedger.at} >= ${new Date(Date.parse(`${since28}T00:00:00Z`))}), 0)::bigint`,
      })
      .from(costLedger)
      .where(eq(costLedger.personRef, input.personRef)),
  ]);
  const signupDay =
    accounts.map((account) => account.signupDay).toSorted()[0] ?? null;
  const lastActiveDay =
    accounts
      .flatMap((account) =>
        account.lastActiveDay === null ? [] : [account.lastActiveDay]
      )
      .toSorted()
      .at(-1) ?? null;
  const activated = accounts
    .flatMap((account) =>
      account.activatedAt === null ? [] : [account.activatedAt]
    )
    .toSorted((a, b) => a.getTime() - b.getTime())[0];
  const firstValue = accounts
    .flatMap((account) =>
      account.firstValueMs === null
        ? []
        : [{ ms: account.firstValueMs, kind: account.firstValueKind }]
    )
    .toSorted((a, b) => a.ms - b.ms)[0];
  const activeDays28 = new Set(days.map((day) => day.day));
  const activeDays7 = new Set(
    days.filter((day) => day.day >= since7).map((day) => day.day)
  );
  const sessionLengths = days
    .filter((day) => day.sessions > 0)
    .map((day) => day.sessionMs / day.sessions);
  const delivered: Histogram = mergeAll([
    emptyHistogram(),
    ...days.map((day) => ({
      scale: day.deliveredScale,
      zero: day.deliveredZero,
      offset: day.deliveredOffset,
      counts: day.deliveredCounts,
    })),
  ]);
  const [cost] = spend;
  return {
    market: accounts.map((account) => account.market).toSorted()[0] ?? null,
    population:
      accounts.map((account) => account.population).toSorted()[0] ?? null,
    channels: accounts.map((account) => account.channel).toSorted(),
    joined: signupDay,
    tenureDays: daysBetween(signupDay, lastActiveDay),
    activatedDay: dayOf(activated ?? null),
    firstValueMs: firstValue?.ms ?? null,
    firstValueKind: firstValue?.kind ?? null,
    lastActiveDay,
    // Days with any activity: the windows from the days kept, and for life the busiest channel's
    // count, a floor where two channels were used on one day.
    daysActive: {
      last7: activeDays7.size,
      last28: activeDays28.size,
      sinceJoining: Math.max(
        0,
        ...accounts.map((account) => account.activeDays)
      ),
    },
    sessions: {
      life: sum(accounts.map((account) => account.sessions)),
      last28: sum(days.map((day) => day.sessions)),
      engagedLife: sum(accounts.map((account) => account.engagedSessions)),
      // The median of each active day's mean session, over the last 28 days.
      medianMs: medianOf(sessionLengths),
    },
    activeMinutes: {
      life: sum(accounts.map((account) => account.activeMinutes)),
      last28: sum(days.map((day) => day.activeMinutes)),
    },
    turns: {
      life: sum(accounts.map((account) => account.turns)),
      failed: sum(accounts.map((account) => account.failedTurns)),
    },
    messagesByKind: mergeCounts(
      accounts.map((account) => account.inboundByKind)
    ),
    toolCalls: {
      last28: byFamily(mergeOutcomes(days.map((day) => day.toolCallsByFamily))),
      life: byFamily(
        mergeOutcomes(accounts.map((account) => account.toolCallsByFamily))
      ),
    },
    jobs: mergeTasks(accounts.map((account) => account.tasksByKind)),
    valueEvents: sum(accounts.map((account) => account.valueEvents)),
    approvals: {
      asked: sum(accounts.map((account) => account.approvalsAsked)),
      granted: sum(accounts.map((account) => account.approvalsGranted)),
      denied: sum(accounts.map((account) => account.approvalsDenied)),
    },
    proactive: {
      received: sum(accounts.map((account) => account.proactiveReceived)),
      answered: sum(accounts.map((account) => account.proactiveAnswered)),
    },
    // What they saw, over the last 28 days: how long our replies took to arrive.
    speed: {
      replies: delivered.counts.reduce(
        (total, count) => total + count,
        delivered.zero
      ),
      p50Ms: quantile(delivered, 0.5) ?? null,
      p90Ms: quantile(delivered, 0.9) ?? null,
    },
    // Across every channel of theirs, as the ledger has it; a floor where a call had no price.
    spend: {
      lifeMicros: Number(cost?.knownMicros ?? 0),
      last28Micros: Number(cost?.last28Micros ?? 0),
      unpricedCalls: cost?.unknownCalls ?? 0,
    },
    stoppedDay: dayOf(
      accounts
        .flatMap((account) =>
          account.stoppedAt === null ? [] : [account.stoppedAt]
        )
        .toSorted((a, b) => a.getTime() - b.getTime())[0] ?? null
    ),
  };
}
export type AccountCard = NonNullable<Awaited<ReturnType<typeof accountCard>>>;
