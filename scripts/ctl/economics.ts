/**
 * `pnpm ctl economics`: the margin model of plan §4 from what people really cost (4.4). It
 * prints what `/economics` serves, from the same function: each candidate plan's net price, the
 * live margin over this month's active people with their fixed share, the modelled margin from
 * the cost assumptions beside it, and dollars per finished job. `n` is always shown, a
 * total with unpriced calls says it is a floor, and the founders are apart unless asked for.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { costs } from "@config/costs";
import {
  dailyAgainstCeiling,
  toCents,
  toPercent,
} from "@core/telemetry/economics";
import type { MeanInterval } from "@core/telemetry/economics";
import { isPopulation, viewPopulations } from "@core/telemetry/population";
import { economicsReport } from "@db/services/observability/economics";
import { personDaySpend } from "@db/services/spend-days";
import { refusedIfUnreachable, UsageError } from "./errors";
import { readOnTheLedger, requireDatabase } from "./ledger";
import type { LedgerContext } from "./ledger";

export interface EconomicsOptions {
  readonly json: boolean;
  readonly month?: string | undefined;
  readonly market?: string | undefined;
  readonly plan?: string | undefined;
  readonly population?: string | undefined;
}

function dollars(micros: number | undefined) {
  return micros === undefined ? "-" : `$${(micros / 1_000_000).toFixed(2)}`;
}

function percent(share: number | undefined) {
  return share === undefined ? "too few" : `${String(toPercent(share))}%`;
}

/** A margin with its 95% interval, from `livePlan` (decision SS5), or none where nothing bounds it. */
function marginWith(
  interval:
    | {
        readonly lower: number | undefined;
        readonly upper: number | undefined;
        readonly method: MeanInterval["method"];
      }
    | undefined
) {
  return interval?.lower === undefined || interval.upper === undefined
    ? ""
    : ` (95%: ${percent(interval.lower)} to ${percent(interval.upper)}, ${interval.method})`;
}

/** "3 of 34 (exact 95%: 1.9% to 23.7%)". */
function countedShare(
  share:
    | {
        readonly hits: number;
        readonly total: number;
        readonly lower: number;
        readonly upper: number;
      }
    | undefined
) {
  return share === undefined
    ? "none"
    : `${String(share.hits)} of ${String(share.total)} (exact 95%: ${(share.lower * 100).toFixed(1)}% to ${(share.upper * 100).toFixed(1)}%)`;
}

export async function runEconomics<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: EconomicsOptions) {
  const database = requireDatabase(context);
  const month =
    options.month ?? new Date(context.now()).toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(month)) {
    throw new UsageError("--month takes a month, such as 2026-11.");
  }
  const market = options.market;
  if (market === undefined || !Object.hasOwn(costs.markets, market)) {
    throw new UsageError(
      `--market takes one with a money row in config/costs.ts: ${Object.keys(costs.markets).join(", ")}.`
    );
  }
  if (options.plan !== undefined && !Object.hasOwn(costs.plans, options.plan)) {
    throw new UsageError(
      `--plan takes one of ${Object.keys(costs.plans).join(", ")}.`
    );
  }
  if (options.population !== undefined && !isPopulation(options.population)) {
    throw new UsageError(
      "--population takes founder, tester, public, synthetic or none."
    );
  }
  const populations = options.population
    ? [options.population]
    : viewPopulations(context.file.markets, market);
  await readOnTheLedger(context, "economics");
  const report = await refusedIfUnreachable(
    economicsReport(database, {
      month,
      market,
      populations,
      money: costs.markets[market],
      plans: costs.plans,
      plan: options.plan,
      assumptions: costs.assumptions,
      unknownCallMicros: costs.unknownCallMicros,
    })
  );
  // A day per active person against the market's own daily ceiling (B3, N11; decision SS5).
  const spend = context.file.markets[market]?.spend;
  const start = new Date(`${month}-01T00:00:00.000Z`);
  const day = spend
    ? dailyAgainstCeiling({
        ceilingMicros: spend.ceilingMicros,
        degradeAt: spend.degradeAt,
        people: await refusedIfUnreachable(
          personDaySpend(database, {
            market,
            since: start,
            until: new Date(
              Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)
            ),
            populations,
            unknownCallMicros: spend.unknownCallMicros,
          })
        ),
      })
    : undefined;
  if (options.json) {
    context.print(
      JSON.stringify({ ...report, dailyAgainstCeiling: day }, null, 2)
    );
    return;
  }
  context.print(
    `${month} in ${market}, counting ${populations.join(", ")}: n=${String(report.n)} active ${report.n === 1 ? "person" : "people"}`
  );
  context.print(
    `variable: ${dollars(report.variable.totalMicros)} (model ${dollars(report.variable.byPart.model)}, search ${dollars(report.variable.byPart.search)}, voice ${dollars(report.variable.byPart.voice)}, browser ${dollars(report.variable.byPart.browser)}, compute ${dollars(report.variable.byPart.compute)}, other ${dollars(report.variable.byPart.other)})${report.floor ? `, with ${String(report.unknownCalls)} unpriced calls at the planning figure: a floor` : ""}`
  );
  context.print(
    `fixed: ${dollars(report.fixed.totalMicros)} this month; ${dollars(report.fixed.spreadMicros)} carried here; ${dollars(report.fixed.notPerPersonMicros)} never per person (development, metered elsewhere)${report.fixed.unspreadMicros > 0 ? `; ${dollars(report.fixed.unspreadMicros)} with nobody to spread over` : ""}`
  );
  for (const plan of report.plans) {
    const live = plan.live;
    context.print(
      `${plan.plan}: ${String(plan.price)} ${plan.currency ?? ""} nets $${plan.netUsd === undefined ? "-" : toCents(plan.netUsd).toFixed(2)}; ceiling ${dollars(plan.monthlyCeilingMicros)}`
    );
    context.print(
      `  live: margin ${percent(live?.margin)}${marginWith(live?.marginInterval)}, mean cost ${dollars(live?.meanCostMicros)}, p50 ${dollars(live?.p50)}, p90 ${dollars(live?.p90)}, p99 ${dollars(live?.p99)}, above net ${percent(live?.shareAboveNet)}, n=${String(live?.n ?? 0)}`
    );
    if (plan.modelled) {
      context.print(
        `  modelled (assumptions of ${costs.assumptions.readOn}): today's ceilings ${percent(plan.modelled.todaysCeilings.margin)} at ${dollars(plan.modelled.todaysCeilings.costMicros)}, with the plan's ceiling ${percent(plan.modelled.withPlanCeiling.margin)} at ${dollars(plan.modelled.withPlanCeiling.costMicros)}`
      );
    }
    if (plan.ceilingToPrice) {
      context.print(
        `  ceiling to price: daily ${plan.ceilingToPrice.daily?.toFixed(2) ?? "-"}, plan ${plan.ceilingToPrice.plan?.toFixed(2) ?? "-"} (above 1 allows a loss)`
      );
    }
  }
  for (const job of report.jobs) {
    context.print(
      `job ${job.kind}: ${String(job.finished)} finished of ${String(job.ended)}, ${dollars(job.spentMicros)} spent, ${dollars(job.perFinishedMicros)} per finished job`
    );
  }
  context.print(
    `model spend that started cold: ${report.coldShare === undefined ? "-" : `${String(toPercent(report.coldShare))}%`}`
  );
  if (day) {
    const mean = day.meanMicros;
    context.print(
      `a day per active person against ${market}'s ceiling of ${dollars(day.ceilingMicros)} (degrading at ${dollars(day.degradeLineMicros)}): ${String(day.people)} ${day.people === 1 ? "person" : "people"}, ${String(day.days)} person-days; mean ${dollars(mean?.point)}${mean ? ` (95%: ${dollars(mean.lower)} to ${dollars(mean.upper)}, over people)` : ""}; at the degrade line ${countedShare(day.atDegrade)}; at the ceiling ${countedShare(day.atCeiling)}`
    );
  }
}

export const economicsUsage = `  economics --market <id> [--month <yyyy-mm>] [--plan <id>] [--population <p>] [--json]
                                    Margins from what people really cost, beside the model`;
