/**
 * Everything the dashboard shows, read through the operator API's own answers (decision OV31), so
 * the page, `/ops/api/v1` and `pnpm ctl` can never disagree: the same floors (OV10, OV61,
 * TP-SMALL-CELLS), the same closed lists (OV19), the same login roles (OV21). Aggregates read as
 * `ops_reader`; what each person cost is read as `ops_person_reader`, and only counts and sums of
 * it come back. Counts and codes only, never anyone's words.
 */
import { readRunningPlane } from "@app/_lib/running-plane";
import { costs } from "@config/costs";
import { foundersOnlyMarkets } from "@core/telemetry/population";
import type { Population } from "@core/telemetry/population";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { countApiCanary } from "@db/services/observability/canary";
import { economicsReport } from "@db/services/observability/economics";
import {
  cohortCurves,
  inviteFunnel,
  foldedThrough,
  kpiDays,
} from "@db/services/observability/kpis";
import { portalFunnel } from "@db/services/portal-funnel";
import { readAs } from "@app/ops/_lib/pool";
import { CodeTally } from "@app/ops/api/v1/answers/codes";
import {
  alertsAnswer,
  countersAnswer,
  groupsFor,
  modelsAnswer,
  overviewView,
  resourcesAnswer,
  sloAnswer,
  standingOf,
  toolsAnswer,
} from "@app/ops/api/v1/answers/views";
import type { ViewContext } from "@app/ops/api/v1/answers/views";

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

/** The windows the dashboard offers, and each one's length. */
export const dashboardWindowNames = ["1h", "24h", "7d"] as const;
export type DashboardWindow = (typeof dashboardWindowNames)[number];
const dashboardWindows = {
  "1h": hourMs,
  "24h": dayMs,
  "7d": 7 * dayMs,
} as const satisfies Readonly<Record<DashboardWindow, number>>;

/** Where the founders alone are, nobody needs hiding from them (OV10). */
function exemptMarket(context: ViewContext, market: string) {
  const standing = standingOf(context.world, market);
  return standing !== "beta" && standing !== "live";
}

/** The markets a founder can pick: every one anyone is served in. */
function servedMarkets(context: ViewContext) {
  return Object.keys(context.plane.markets)
    .filter((market) => {
      const standing = standingOf(context.world, market);
      return (
        standing === "internal" || standing === "beta" || standing === "live"
      );
    })
    .toSorted();
}

/** Every panel's answer, or nothing for a market nobody is served in. */
export async function readDashboard(
  now: number,
  input: {
    readonly window: DashboardWindow;
    readonly market: string | undefined;
  }
) {
  const running = await readRunningPlane(now);
  const tally = new CodeTally();
  const context: ViewContext = {
    now,
    plane: running.plane,
    world: { plane: running.plane, now, signoffs: running.signoffs },
    tally,
  };
  const markets = servedMarkets(context);
  if (input.market !== undefined && !markets.includes(input.market)) {
    return undefined;
  }
  const since = new Date(now - dashboardWindows[input.window]);
  const populations: readonly Population[] = groupsFor(
    running.plane,
    input.market,
    undefined
  );
  const scoped = { since, market: input.market, populations };
  const month = new Date(now).toISOString().slice(0, 7);
  const today = new Date(now).toISOString().slice(0, 10);
  const weekBack = new Date(now - 7 * dayMs).toISOString().slice(0, 10);
  const monthBack = new Date(now - 30 * dayMs);
  const read = await readAs("aggregate", async (database) => {
    const [overview, slo, models, tools, counters, resources, alerts] =
      await Promise.all([
        overviewView(database, context, { ...scoped, window: input.window }),
        sloAnswer(database, context, scoped),
        modelsAnswer(database, context, scoped),
        toolsAnswer(database, context, scoped),
        countersAnswer(database, context, scoped),
        resourcesAnswer(database, context, { since }),
        alertsAnswer(database, context, { since: monthBack }),
      ]);
    const [days, cohorts, invites, signup] = await Promise.all([
      kpiDays(database, {
        from: weekBack,
        to: today,
        market: input.market,
        populations,
        // Only the founders and their testers there: nobody to hide from them (OV10).
        exemptMarkets: foundersOnlyMarkets(running.plane.markets),
      }),
      cohortCurves(database, { market: input.market, populations }),
      inviteFunnel(database, { since: monthBack, market: input.market }),
      portalFunnel(database, { since: monthBack, market: input.market }),
    ]);
    return {
      overview,
      slo,
      models,
      tools,
      counters,
      resources,
      alerts,
      // The days the hourly fold covers, from the clock alone: which days hold rows would say
      // when a market's few were active (DY5).
      kpis: { days, folded: foldedThrough(now), cohorts, invites, signup },
    };
  });
  // What each person cost this month, by market: read as the person reader, as `/economics` is.
  const moneyMarkets = (
    input.market === undefined ? Object.keys(costs.markets) : [input.market]
  ).filter(
    (market) =>
      Object.hasOwn(costs.markets, market) &&
      Object.hasOwn(running.plane.markets, market)
  );
  const economics = await readAs("person", (database) =>
    Promise.all(
      moneyMarkets.map(async (market) => ({
        market,
        exempt: exemptMarket(context, market),
        report: await economicsReport(database, {
          month,
          market,
          populations: groupsFor(running.plane, market, undefined),
          money: costs.markets[market],
          plans: costs.plans,
          assumptions: costs.assumptions,
          unknownCallMicros: costs.unknownCallMicros,
        }),
      }))
    )
  );
  if (tally.canary > 0) {
    await countApiCanary(db, { count: tally.canary, at: now }).catch(
      (cause: unknown) => {
        console.error(
          `[ops dashboard] canary not counted: ${errorTagOf(cause)}`
        );
      }
    );
  }
  return {
    ...read,
    economics,
    month,
    markets,
  };
}

export type Dashboard = NonNullable<Awaited<ReturnType<typeof readDashboard>>>;
