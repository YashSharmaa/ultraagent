/**
 * The company's numbers, read (decisions OV9, OV10, OV31): one function per number, for
 * `pnpm ctl kpis` and any page or endpoint after it. It reads `kpi_daily` and
 * `cohort_retention`, which name nobody, and the sign-up and invite funnels, which need no row
 * about a person. Small cells are suppressed here, on the server, before anything is shown:
 * a value behind fewer than 5 accounts is `null` with `small: true`, and a rate needs 20 behind
 * its denominator (plan 3.9).
 *
 * Nothing here imports a model port, and nothing it reads goes to one (OV25).
 */
import { and, gte, inArray, lte, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Population } from "@core/telemetry/population";
import { betaInvites } from "../../schema/beta";
import { cohortRetention, kpiDaily } from "../../schema/kpis";
import { usageAccounts, usageDays } from "../../schema/usage";
import type { AuditDatabase } from "../audit/ledger";
import { lastFoldableDay } from "../kpi-fold";

/** Under this many accounts a cell is one person's number inside the cell (plan 3.9). */
const smallCell = 5;
/** A rate needs this many behind its denominator. */
const rateFloor = 20;

/** A count shown only when enough people stand behind it. */
function shownCount(value: number, behind: number) {
  return behind < smallCell
    ? { value: null, small: true as const }
    : { value, small: false as const };
}

/** A share shown only over a denominator of 20. */
function shownRate(numerator: number, denominator: number) {
  return denominator < rateFloor
    ? { value: null, small: true as const }
    : { value: numerator / denominator, small: false as const };
}

function sumOf(column: AnyPgColumn) {
  return sql<string>`sum(${column})`;
}

function total(column: SQL.Aliased) {
  return sql<string>`sum(${column})`;
}

export interface KpiQuery {
  /** The first and last local day, `YYYY-MM-DD`, both included. */
  readonly from: string;
  readonly to: string;
  readonly market?: string | undefined;
  readonly populations: readonly Population[];
  /**
   * Markets nobody but the founders and their closed-beta testers reach (standing below `beta`),
   * where nobody needs hiding from the founders (OV10): their days show whatever their size, as
   * the rest of the dashboard shows them. Every other market keeps the floor (TP-SMALL-CELLS, DY5).
   */
  readonly exemptMarkets?: readonly string[] | undefined;
}

/**
 * The newest day the hourly fold covers, from the clock alone: a day folds once it has ended in
 * every zone (`lastFoldableDay`). Which days hold rows would say when a market's few were active
 * (DY5), so the dashboard says this and never the newest row.
 */
export function foldedThrough(now: number) {
  return lastFoldableDay(now);
}

/** Whether a market is one of these, in SQL; never true for an empty list. */
function oneOf(column: SQL.Aliased | AnyPgColumn, markets: readonly string[]) {
  return markets.length === 0
    ? sql<boolean>`false`
    : sql<boolean>`${column} in (${sql.join(
        markets.map((market) => sql`${market}`),
        sql`, `
      )})`;
}

/** A count shown whatever its size: a day only the founders and their testers stand behind. */
function exemptCount(value: number) {
  return { value, small: false as const };
}

/** A share shown whatever its denominator, where there is one at all. */
function exemptRate(numerator: number, denominator: number) {
  return denominator === 0
    ? { value: null, small: true as const }
    : { value: numerator / denominator, small: false as const };
}

/**
 * Each day's headline numbers in a window: people and accounts active, sign-ups and activations,
 * sessions and the engaged share, value events and weekly active doers, and cost per active
 * person. Distinct counts are the fold's own, never summed across days. Across the whole cell, a
 * market's day with 1 to 4 people is left out of the sum, or the cell's day less the other
 * markets' would give it back (TP-SMALL-CELLS).
 */
export async function kpiDays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, query: KpiQuery) {
  const exempt = query.exemptMarkets ?? [];
  const marketDays = database
    .select({
      day: kpiDaily.day,
      market: kpiDaily.market,
      peopleDau: sumOf(kpiDaily.peopleDau).as("people_dau"),
      peopleWau: sumOf(kpiDaily.peopleWau).as("people_wau"),
      peopleMau28: sumOf(kpiDaily.peopleMau28).as("people_mau28"),
      accountsDau: sumOf(kpiDaily.accountsDau).as("accounts_dau"),
      signups: sumOf(kpiDaily.signups).as("signups"),
      activations: sumOf(kpiDaily.activations).as("activations"),
      sessions: sumOf(kpiDaily.sessions).as("sessions"),
      engagedSessions: sumOf(kpiDaily.engagedSessions).as("engaged_sessions"),
      turns: sumOf(kpiDaily.turns).as("turns"),
      failedTurns: sumOf(kpiDaily.failedTurns).as("failed_turns"),
      valueEvents: sumOf(kpiDaily.valueEvents).as("value_events"),
      weeklyActiveDoers: sumOf(kpiDaily.weeklyActiveDoers).as(
        "weekly_active_doers"
      ),
      costMicros: sumOf(kpiDaily.costMicros).as("cost_micros"),
      costUnknownCalls: sumOf(kpiDaily.costUnknownCalls).as(
        "cost_unknown_calls"
      ),
      costPeople: sumOf(kpiDaily.costPeople).as("cost_people"),
    })
    .from(kpiDaily)
    .where(
      and(
        gte(kpiDaily.day, query.from),
        lte(kpiDaily.day, query.to),
        query.market ? sql`${kpiDaily.market} = ${query.market}` : undefined,
        inArray(kpiDaily.population, [...query.populations])
      )
    )
    .groupBy(kpiDaily.day, kpiDaily.market)
    .as("market_days");
  const rows = await database
    .select({
      day: marketDays.day,
      peopleDau: total(marketDays.peopleDau),
      peopleWau: total(marketDays.peopleWau),
      peopleMau28: total(marketDays.peopleMau28),
      accountsDau: total(marketDays.accountsDau),
      signups: total(marketDays.signups),
      activations: total(marketDays.activations),
      sessions: total(marketDays.sessions),
      engagedSessions: total(marketDays.engagedSessions),
      turns: total(marketDays.turns),
      failedTurns: total(marketDays.failedTurns),
      valueEvents: total(marketDays.valueEvents),
      weeklyActiveDoers: total(marketDays.weeklyActiveDoers),
      costMicros: total(marketDays.costMicros),
      costUnknownCalls: total(marketDays.costUnknownCalls),
      costPeople: total(marketDays.costPeople),
      // Every market behind the day is one only the founders and their testers reach (OV10).
      exempt: sql<boolean>`bool_and(${oneOf(marketDays.market, exempt)})`,
    })
    .from(marketDays)
    // A market's day with 1 to 4 people stays out: across the cell, or the cell's day less the
    // other markets' would give it back (TP-SMALL-CELLS); and asked for alone, since a day that
    // shows at all says those few were active on it (decision DY5). A market only the founders
    // and their testers reach hides nobody from them, so its days stay in (OV10).
    .where(
      sql`(NOT (${marketDays.peopleDau} > 0 AND ${marketDays.peopleDau} < ${smallCell}) OR ${oneOf(marketDays.market, exempt)})`
    )
    .groupBy(marketDays.day)
    .orderBy(marketDays.day);
  const n = Number;
  return rows.map((row) => {
    if (row.exempt) return exemptDay(row);
    const behind = n(row.peopleDau);
    return {
      day: row.day,
      peopleDau: shownCount(n(row.peopleDau), behind),
      peopleWau: shownCount(n(row.peopleWau), n(row.peopleWau)),
      peopleMau28: shownCount(n(row.peopleMau28), n(row.peopleMau28)),
      accountsDau: shownCount(n(row.accountsDau), n(row.accountsDau)),
      signups: shownCount(n(row.signups), n(row.signups)),
      activationRate: shownRate(n(row.activations), n(row.signups)),
      sessions: shownCount(n(row.sessions), behind),
      engagedShare: shownRate(n(row.engagedSessions), n(row.sessions)),
      failedTurnShare: shownRate(n(row.failedTurns), n(row.turns)),
      valueEvents: shownCount(n(row.valueEvents), behind),
      weeklyActiveDoers: shownCount(
        n(row.weeklyActiveDoers),
        n(row.weeklyActiveDoers)
      ),
      // Money for a market-day with one active account is that person's spend (plan 3.9).
      costPerActiveMicros: shownCount(
        n(row.costPeople) === 0 ? 0 : n(row.costMicros) / n(row.costPeople),
        n(row.costPeople)
      ),
      floor: n(row.costUnknownCalls) > 0,
    };
  });
}

/** A day only the founders and their testers stand behind, every figure shown (OV10). */
function exemptDay(row: {
  readonly day: string;
  readonly peopleDau: string;
  readonly peopleWau: string;
  readonly peopleMau28: string;
  readonly accountsDau: string;
  readonly signups: string;
  readonly activations: string;
  readonly sessions: string;
  readonly engagedSessions: string;
  readonly turns: string;
  readonly failedTurns: string;
  readonly valueEvents: string;
  readonly weeklyActiveDoers: string;
  readonly costMicros: string;
  readonly costUnknownCalls: string;
  readonly costPeople: string;
}) {
  const n = Number;
  return {
    day: row.day,
    peopleDau: exemptCount(n(row.peopleDau)),
    peopleWau: exemptCount(n(row.peopleWau)),
    peopleMau28: exemptCount(n(row.peopleMau28)),
    accountsDau: exemptCount(n(row.accountsDau)),
    signups: exemptCount(n(row.signups)),
    activationRate: exemptRate(n(row.activations), n(row.signups)),
    sessions: exemptCount(n(row.sessions)),
    engagedShare: exemptRate(n(row.engagedSessions), n(row.sessions)),
    failedTurnShare: exemptRate(n(row.failedTurns), n(row.turns)),
    valueEvents: exemptCount(n(row.valueEvents)),
    weeklyActiveDoers: exemptCount(n(row.weeklyActiveDoers)),
    costPerActiveMicros: exemptCount(
      n(row.costPeople) === 0 ? 0 : n(row.costMicros) / n(row.costPeople)
    ),
    floor: n(row.costUnknownCalls) > 0,
  };
}

/** Retention by cohort: D1, D7, D30 and the weekly and monthly marks, as shares of the cohort. */
export async function cohortCurves<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  query: {
    readonly market?: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const rows = await database
    .select({
      cohortKind: cohortRetention.cohortKind,
      cohort: cohortRetention.cohort,
      // A cohort's rows are split by market and group, so each says which it is.
      market: cohortRetention.market,
      population: cohortRetention.population,
      size: cohortRetention.size,
      onMarks: cohortRetention.onMarks,
      onOrAfterMarks: cohortRetention.onOrAfterMarks,
    })
    .from(cohortRetention)
    .where(
      and(
        query.market
          ? sql`${cohortRetention.market} = ${query.market}`
          : undefined,
        inArray(cohortRetention.population, [...query.populations])
      )
    )
    .orderBy(
      cohortRetention.cohort,
      cohortRetention.cohortKind,
      cohortRetention.market,
      cohortRetention.population
    );
  return rows.map((row) => ({
    cohortKind: row.cohortKind,
    cohort: row.cohort,
    market: row.market,
    population: row.population,
    size: shownCount(row.size, row.size),
    on: Object.fromEntries(
      Object.entries(row.onMarks).map(([mark, count]) => [
        mark,
        shownRate(count, row.size),
      ])
    ),
    onOrAfter: Object.fromEntries(
      Object.entries(row.onOrAfterMarks).map(([mark, count]) => [
        mark,
        shownRate(count, row.size),
      ])
    ),
  }));
}

/**
 * The invite funnel, from the invites themselves: issued, opened, accepted within
 * 48 hours, expired and revoked, by who issued them, the team or a tester. No row about a person.
 */
export async function inviteFunnel<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly since: Date; readonly market?: string | undefined }
) {
  const rows = await database
    .select({
      issuer: sql<string>`CASE WHEN ${betaInvites.issuedBy} LIKE 'founder:%' OR ${betaInvites.issuedBy} NOT LIKE '%:%' THEN 'team' ELSE 'tester' END`,
      issued: sql<string>`count(*)`,
      opened: sql<string>`count(*) FILTER (WHERE ${betaInvites.heldAt} IS NOT NULL)`,
      accepted: sql<string>`count(*) FILTER (WHERE ${betaInvites.acceptedAt} IS NOT NULL)`,
      acceptedIn48h: sql<string>`count(*) FILTER (WHERE ${betaInvites.acceptedAt} <= ${betaInvites.issuedAt} + interval '48 hours')`,
      revoked: sql<string>`count(*) FILTER (WHERE ${betaInvites.revokedAt} IS NOT NULL)`,
      expired: sql<string>`count(*) FILTER (WHERE ${betaInvites.acceptedAt} IS NULL AND ${betaInvites.revokedAt} IS NULL AND ${betaInvites.expiresAt} < now())`,
    })
    .from(betaInvites)
    .where(
      and(
        gte(betaInvites.issuedAt, input.since),
        input.market ? sql`${betaInvites.market} = ${input.market}` : undefined
      )
    )
    .groupBy(sql`1`);
  return rows.map((row) => ({
    issuer: row.issuer,
    issued: Number(row.issued),
    opened: Number(row.opened),
    accepted: Number(row.accepted),
    acceptedIn48h: shownRate(Number(row.acceptedIn48h), Number(row.issued)),
    revoked: Number(row.revoked),
    expired: Number(row.expired),
  }));
}

/** What leaves the cell is published: under 20 it is withheld (`smallCell.published`, OV10). */
const publishedFloor = 20;

/**
 * What a monthly export may say (TP-MONTHLY-EXPORT; plan 3.14): a count under 20 is withheld,
 * and the rest rounded to 5. Each count is of distinct people, so one person moves it by at most
 * one, and with one release a month there is no second release to subtract it from.
 */
export function exportedCount(value: number | null) {
  if (value === null || value < publishedFloor) return null;
  return Math.round(value / 5) * 5;
}

/**
 * One month's three counts of distinct people (TP-MONTHLY-EXPORT; telemetry-privacy I7): the
 * people active in it, the people who first signed up in it, and the people with a value event in
 * it, by their own local days. Each person counts at most once in each, so one person moves at most
 * 3 printed numbers (Δ₁ = 3), where the daily export moved up to 169, and with value events summed
 * per event, without bound. Counted from the person-level usage rows, which name nobody here and
 * leave as three numbers; the caller holds the month to having ended and still being whole.
 */
export async function monthPeople<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  query: {
    /** `YYYY-MM`. */
    readonly month: string;
    readonly market?: string | undefined;
    readonly populations: readonly Population[];
  }
) {
  const first = `${query.month}-01`;
  const [year = 1970, monthNumber = 1] = query.month.split("-").map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0))
    .toISOString()
    .slice(0, 10);
  // Someone who came: a turn, a counted minute, or anything in at all (the fold's own reading).
  const came = sql`(${usageDays.turns} > 0 OR ${usageDays.activeMinutes} > 0 OR jsonb_path_exists(${usageDays.inboundByKind}, '$.* ? (@ > 0)'))`;
  const inMonth = and(
    gte(usageDays.day, first),
    lte(usageDays.day, last),
    query.market ? sql`${usageDays.market} = ${query.market}` : undefined,
    inArray(usageDays.population, [...query.populations])
  );
  const [active] = await database
    .select({
      people: sql<number>`count(DISTINCT ${usageDays.personRef}) FILTER (WHERE ${came})::int`,
      valuePeople: sql<number>`count(DISTINCT ${usageDays.personRef}) FILTER (WHERE ${usageDays.valueEvents} > 0)::int`,
    })
    .from(usageDays)
    .where(inMonth);
  // A person who joins on a second channel later signed up once, on their first.
  const firstSignups = database
    .select({
      personRef: usageAccounts.personRef,
      day: sql<string>`min(${usageAccounts.signupDay})`.as("day"),
    })
    .from(usageAccounts)
    .where(
      and(
        query.market
          ? sql`${usageAccounts.market} = ${query.market}`
          : undefined,
        inArray(usageAccounts.population, [...query.populations])
      )
    )
    .groupBy(usageAccounts.personRef)
    .as("first_signups");
  const [joined] = await database
    .select({ signups: sql<number>`count(*)::int` })
    .from(firstSignups)
    .where(and(gte(firstSignups.day, first), lte(firstSignups.day, last)));
  return {
    first,
    last,
    people: active?.people ?? 0,
    signups: joined?.signups ?? 0,
    valuePeople: active?.valuePeople ?? 0,
  };
}
