/**
 * `pnpm ctl kpis` and `pnpm ctl kpis export` (decision OV9): the company's numbers, from the same
 * functions any page reads, suppressed on the server. A value behind fewer than 5 accounts prints
 * as "<5" and a rate under a denominator of 20 as "too few". The founders are left out of the
 * default once any market stands at `beta`. An export is one ended month's three counts of
 * distinct people, each withheld under 20 and the rest rounded to 5, on the ledger as
 * `kpi.exported` before it is written (plan 3.14; TP-MONTHLY-EXPORT). There are no daily rows:
 * 28 overlapping days a run, every day, gave a third of single changes back by subtraction (OP6).
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { MarketStatus } from "@core/control-plane/types";
import {
  foundersOnlyMarkets,
  isPopulation,
  viewPopulations,
} from "@core/telemetry/population";
import { usageDaysKeptDays } from "@core/telemetry/usage";
import {
  cohortCurves,
  exportedCount,
  inviteFunnel,
  kpiDays,
  monthPeople,
} from "@db/services/observability/kpis";
import { lastFoldableDay } from "@db/services/kpi-fold";
import { portalFunnel } from "@db/services/portal-funnel";
import { refusedIfUnreachable, UsageError } from "./errors";
import {
  readOnTheLedger,
  requireDatabase,
  sinceFrom,
  writeOnTheLedger,
} from "./ledger";
import type { LedgerContext } from "./ledger";

type MarketStandings = Readonly<
  Record<string, { readonly status: MarketStatus }>
>;

/**
 * The markets `ctl kpis` shows whatever their size (OV10): those the running plane puts at
 * `internal`, as the dashboard and the API read them, and the file as well. The database can move a
 * market the file has at `internal` to `beta`, and then its testers keep the floor (DY5); with no
 * running plane read, nothing is exempt (decision OPH25).
 */
export function kpiExemptMarkets(
  file: MarketStandings,
  running: MarketStandings | undefined
): readonly string[] {
  if (running === undefined) return [];
  const inFile = new Set(foundersOnlyMarkets(file));
  return foundersOnlyMarkets(running).filter((market) => inFile.has(market));
}

export interface KpiOptions {
  readonly json: boolean;
  /** The running plane's markets (file, env and database), where ctl could read them. */
  readonly running?: MarketStandings | undefined;
  readonly market?: string | undefined;
  readonly since?: string | undefined;
  readonly population?: string | undefined;
  /** `YYYY-MM`, for an export: the one month it says. */
  readonly month?: string | undefined;
}

interface Shown {
  readonly value: number | null;
  readonly small: boolean;
}

function count(shown: Shown) {
  return shown.value === null ? "<5" : String(Math.round(shown.value));
}

function rate(shown: Shown) {
  return shown.value === null
    ? "too few"
    : `${(shown.value * 100).toFixed(0)}%`;
}

function dollars(shown: Shown) {
  return shown.value === null
    ? "<5"
    : `$${(shown.value / 1_000_000).toFixed(2)}`;
}

async function readKpis<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: KpiOptions) {
  const database = requireDatabase(context);
  if (options.population !== undefined && !isPopulation(options.population)) {
    throw new UsageError(
      "--population takes founder, tester, public, synthetic or none."
    );
  }
  const populations = options.population
    ? [options.population]
    : viewPopulations(context.file.markets, options.market);
  const since = sinceFrom(options.since, "28d", context.now());
  const from = since.toISOString().slice(0, 10);
  const to = new Date(context.now()).toISOString().slice(0, 10);
  const [days, cohorts, invites, signup] = await refusedIfUnreachable(
    Promise.all([
      kpiDays(database, {
        from,
        to,
        market: options.market,
        populations,
        // As the dashboard and `/ops/api/v1/kpis` read them, from the running plane (OV10, OV31).
        exemptMarkets: kpiExemptMarkets(context.file.markets, options.running),
      }),
      cohortCurves(database, { market: options.market, populations }),
      inviteFunnel(database, { since, market: options.market }),
      portalFunnel(database, { since, market: options.market }),
    ])
  );
  return { from, to, populations, days, cohorts, invites, signup };
}

export async function runKpis<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: KpiOptions) {
  await readOnTheLedger(context, "kpis");
  const read = await readKpis(context, options);
  if (options.json) {
    context.print(JSON.stringify(read, null, 2));
    return;
  }
  context.print(
    `${read.from} to ${read.to}${options.market ? `, market ${options.market}` : ""}, counting ${read.populations.join(", ")}`
  );
  for (const day of read.days) {
    context.print(
      `${day.day}: people ${count(day.peopleDau)} (WAU ${count(day.peopleWau)}, MAU28 ${count(day.peopleMau28)}), sign-ups ${count(day.signups)}, activated ${rate(day.activationRate)}, sessions ${count(day.sessions)} (engaged ${rate(day.engagedShare)}), failed turns ${rate(day.failedTurnShare)}, value events ${count(day.valueEvents)}, WAD ${count(day.weeklyActiveDoers)}, cost per active person ${dollars(day.costPerActiveMicros)}${day.floor ? " (a floor)" : ""}`
    );
  }
  if (read.days.length === 0) context.print("(no folded days in this window)");
  for (const cohort of read.cohorts) {
    const marks = ["d1", "d7", "d30", "w1", "m1"]
      .map((mark) => {
        const value = cohort.on[mark];
        return `${mark} ${value ? rate(value) : "-"}`;
      })
      .join(", ");
    context.print(
      `cohort ${cohort.cohortKind} ${cohort.cohort}, market ${cohort.market}, ${cohort.population}: ${count(cohort.size)} signed up; ${marks}`
    );
  }
  for (const funnel of read.invites) {
    context.print(
      `invites by the ${funnel.issuer}: ${String(funnel.issued)} issued, ${String(funnel.opened)} opened, ${String(funnel.accepted)} accepted (${rate(funnel.acceptedIn48h)} within 48 h), ${String(funnel.expired)} ran out, ${String(funnel.revoked)} taken back`
    );
  }
  context.print(`the sign-up page: ${JSON.stringify(read.signup)}`);
}

const dayMs = 24 * 60 * 60 * 1000;

/**
 * Whether a month may be exported now: it has ended in every zone (so a second export of it says
 * the same), and its first day is still inside what the person-level counts keep (so it is whole).
 */
export function exportableMonth(month: string, now: number) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(month)) {
    return { ok: false as const, why: "--month takes YYYY-MM." };
  }
  const [year = 1970, monthNumber = 1] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0))
    .toISOString()
    .slice(0, 10);
  if (lastFoldableDay(now) < last) {
    return {
      ok: false as const,
      why: `${month} has not ended in every zone yet. An export says a whole month, once.`,
    };
  }
  const oldestKept = new Date(now - usageDaysKeptDays * dayMs)
    .toISOString()
    .slice(0, 10);
  if (`${month}-01` < oldestKept) {
    return {
      ok: false as const,
      why: `${month} is no longer whole: each person's days are kept ${String(usageDaysKeptDays)} days, so a month is exported in the first days of the next.`,
    };
  }
  return { ok: true as const };
}

/**
 * `pnpm ctl kpis export --month YYYY-MM`: one month, three counts of distinct people, each
 * withheld under 20 and rounded to 5, the only way counts leave the cell (plan 3.14;
 * TP-MONTHLY-EXPORT). The ledger row goes first; no row, no export.
 */
export async function runKpisExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: KpiOptions) {
  if (options.month === undefined) {
    throw new UsageError(
      "kpis export takes --month YYYY-MM: one ended month, never days."
    );
  }
  const exportable = exportableMonth(options.month, context.now());
  if (!exportable.ok) throw new UsageError(exportable.why);
  if (options.population !== undefined && !isPopulation(options.population)) {
    throw new UsageError(
      "--population takes founder, tester, public, synthetic or none."
    );
  }
  const database = requireDatabase(context);
  await writeOnTheLedger(context, {
    type: "kpi.exported",
    market: options.market,
    reasonCode: "kpis",
  });
  const populations = options.population
    ? [options.population]
    : viewPopulations(context.file.markets, options.market);
  const counted = await refusedIfUnreachable(
    monthPeople(database, {
      month: options.month,
      market: options.market,
      populations,
    })
  );
  context.print(
    JSON.stringify(
      {
        month: options.month,
        market: options.market ?? "cell",
        counting: populations,
        people: exportedCount(counted.people),
        signups: exportedCount(counted.signups),
        peopleWithValue: exportedCount(counted.valuePeople),
      },
      null,
      2
    )
  );
}

export const kpisUsage = `  kpis [--since 28d] [--market <id>] [--population <p>] [--json]
                                    The company's numbers, suppressed under 5 accounts
  kpis export --month <YYYY-MM> [--market <id>]
                                    One ended month: people active, sign-ups, people with a value
                                    event. Under 20 withheld, the rest rounded to 5`;
