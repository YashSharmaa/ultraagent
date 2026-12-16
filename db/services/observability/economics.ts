/**
 * `/economics` and `pnpm ctl economics` (plan 4.4, decision OV31): what each active person really
 * cost in a month, split into model, search, voice, browser and compute; that cost cut at each
 * candidate plan's ceiling; the month's fixed bills spread over them; and the margin left. One
 * function, so the page, ctl and the API print the same numbers.
 *
 * It reads counts, codes and sums only. From `background_tasks` it reads a job's kind, status,
 * market, spend and when it finished, and never its label, request or assignment, which are a
 * person's words. People are refs inside this function and counts outside it.
 */
import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type {
  CandidatePlan,
  CostAssumptions,
  MarketMoney,
} from "@core/control-plane/costs";
import {
  ceilingToPrice,
  livePlan,
  modelledPlan,
  monthOfDailyCeiling,
  netPriceUsd,
  spreadFixedCosts,
  variablePartOf,
  variableParts,
} from "@core/telemetry/economics";
import type { VariablePart } from "@core/telemetry/economics";
import type { Population } from "@core/telemetry/population";
import { costLedger } from "../../schema/audit";
import { backgroundTasks } from "../../schema/tasks";
import { usageAccounts, usageDays } from "../../schema/usage";
import type { AuditDatabase } from "../audit/ledger";
import { fixedCostsOf } from "../fixed-costs";

export interface EconomicsQuery {
  readonly month: string;
  readonly market: string;
  readonly populations: readonly Population[];
  readonly money: MarketMoney | undefined;
  readonly plans: Readonly<Record<string, CandidatePlan>>;
  /** One plan, or every plan for the market. */
  readonly plan?: string | undefined;
  readonly assumptions: CostAssumptions;
  readonly unknownCallMicros: number;
}

function monthBounds(month: string) {
  const [year = 1970, monthNumber = 1] = month.split("-").map(Number);
  return {
    from: new Date(Date.UTC(year, monthNumber - 1, 1)),
    until: new Date(Date.UTC(year, monthNumber, 1)),
    firstDay: `${month}-01`,
    nextDay: new Date(Date.UTC(year, monthNumber, 1))
      .toISOString()
      .slice(0, 10),
  };
}

const emptyParts = (): Record<VariablePart, number> => ({
  model: 0,
  search: 0,
  voice: 0,
  browser: 0,
  compute: 0,
  other: 0,
});

export async function economicsReport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, query: EconomicsQuery) {
  const { from, until, firstDay, nextDay } = monthBounds(query.month);
  const inMonth = and(
    gte(costLedger.at, from),
    lt(costLedger.at, until),
    eq(costLedger.market, query.market),
    inArray(costLedger.population, [...query.populations]),
    isNotNull(costLedger.personRef)
  );
  const spend = await database
    .select({
      personRef: costLedger.personRef,
      port: costLedger.port,
      kind: costLedger.kind,
      knownMicros: sql<string>`COALESCE(sum(${costLedger.costMicros}), 0)`,
      unknownCalls: sql<string>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL AND ${costLedger.unknownReason} <> 'no_response')`,
      coldMicros: sql<string>`COALESCE(sum(${costLedger.costMicros}) FILTER (WHERE ${costLedger.kind} = 'model' AND COALESCE(${costLedger.cachedTokens}, 0) = 0), 0)`,
    })
    .from(costLedger)
    .where(inMonth)
    .groupBy(costLedger.personRef, costLedger.port, costLedger.kind);

  const people = new Map<
    string,
    { parts: Record<VariablePart, number>; unknownCalls: number }
  >();
  const parts = emptyParts();
  let unknownCalls = 0;
  let modelMicros = 0;
  let coldMicros = 0;
  for (const row of spend) {
    if (!row.personRef) continue;
    const part = variablePartOf(row.port, row.kind);
    const known = Number(row.knownMicros);
    const unknown = Number(row.unknownCalls);
    // An unpriced call is planned at the market's figure: unknown is never zero.
    const planned = known + unknown * query.unknownCallMicros;
    const person = people.get(row.personRef) ?? {
      parts: emptyParts(),
      unknownCalls: 0,
    };
    person.parts[part] += planned;
    person.unknownCalls += unknown;
    people.set(row.personRef, person);
    parts[part] += planned;
    unknownCalls += unknown;
    if (part === "model") {
      modelMicros += known;
      coldMicros += Number(row.coldMicros);
    }
  }
  const refs = [...people.keys()];

  // Who of them is on iMessage, and how long each had a browser of ours open this month.
  const accounts =
    refs.length === 0
      ? []
      : await database
          .selectDistinct({
            personRef: usageAccounts.personRef,
            channel: usageAccounts.channel,
          })
          .from(usageAccounts)
          .where(inArray(usageAccounts.personRef, refs));
  const browsing =
    refs.length === 0
      ? []
      : await database
          .select({
            personRef: usageDays.personRef,
            browserMs: sql<string>`COALESCE(sum(${usageDays.browserMs}), 0)`,
          })
          .from(usageDays)
          .where(
            and(
              inArray(usageDays.personRef, refs),
              gte(usageDays.day, firstDay),
              lt(usageDays.day, nextDay)
            )
          )
          .groupBy(usageDays.personRef);
  const onImessage = new Set(
    accounts
      .filter((account) => account.channel === "imessage")
      .map((account) => account.personRef)
  );
  const browserSeconds = new Map(
    browsing.map((row) => [row.personRef, Number(row.browserMs) / 1000])
  );

  // A bill for the whole cell spreads over the whole cell's people, not this market's alone.
  const cellPeople = await database
    .selectDistinct({
      personRef: costLedger.personRef,
      market: costLedger.market,
    })
    .from(costLedger)
    .where(
      and(
        gte(costLedger.at, from),
        lt(costLedger.at, until),
        inArray(costLedger.population, [...query.populations]),
        isNotNull(costLedger.personRef)
      )
    );
  const others = cellPeople.filter(
    (row) => row.personRef !== null && row.market !== query.market
  );
  const fixedRows = await fixedCostsOf(database, query.month);
  const spread = spreadFixedCosts({
    rows: fixedRows.map((row) => ({
      amountUsdMicros: row.amountUsdMicros,
      basis: row.basis,
      allocation: row.allocation,
      market: row.market,
    })),
    people: [
      ...refs.map((ref) => ({
        ref,
        market: query.market,
        onImessage: onImessage.has(ref),
        browserSeconds: browserSeconds.get(ref) ?? 0,
      })),
      // Elsewhere in the cell: they carry their share of a shared bill and nothing here.
      ...others.map((row) => ({
        ref: `${row.market}:${row.personRef ?? ""}`,
        market: row.market,
        onImessage: false,
        browserSeconds: 0,
      })),
    ],
  });

  const perPerson = refs.map((ref) => {
    const person = people.get(ref);
    const variableMicros = variableParts.reduce(
      (sum, part) => sum + (person?.parts[part] ?? 0),
      0
    );
    return { variableMicros, fixedMicros: spread.shares.get(ref) ?? 0 };
  });

  const jobs = await database
    .select({
      kind: backgroundTasks.kind,
      finished: sql<string>`count(*) FILTER (WHERE ${backgroundTasks.status} = 'done')`,
      ended: sql<string>`count(*)`,
      spentMicros: sql<string>`COALESCE(sum(${backgroundTasks.spentMicros}), 0)`,
    })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.market, query.market),
        gte(backgroundTasks.finishedAt, from),
        lt(backgroundTasks.finishedAt, until)
      )
    )
    .groupBy(backgroundTasks.kind);

  const plans = Object.entries(query.plans)
    .filter(
      ([id, plan]) =>
        plan.market === query.market &&
        (query.plan === undefined || query.plan === id)
    )
    .map(([id, plan]) => {
      const net = query.money
        ? netPriceUsd(plan.price, query.money)
        : undefined;
      const daily = Object.hasOwn(
        query.assumptions.dailyCeilingMicros,
        query.market
      )
        ? query.assumptions.dailyCeilingMicros[query.market]
        : undefined;
      return {
        plan: id,
        price: plan.price,
        currency: query.money?.currency,
        netUsd: net,
        monthlyCeilingMicros: plan.monthlyCeilingMicros,
        live:
          net === undefined
            ? undefined
            : livePlan({
                netUsd: net,
                monthlyCeilingMicros: plan.monthlyCeilingMicros,
                // A plan with no ceiling of its own is held by the market's day, 30 times over,
                // which is what bounds the mean's interval (SS5, B2X4).
                monthlyBoundMicros:
                  daily === undefined ? undefined : monthOfDailyCeiling(daily),
                people: perPerson,
              }),
        modelled:
          query.money === undefined
            ? undefined
            : {
                todaysCeilings: modelledPlan({
                  plan,
                  money: query.money,
                  assumptions: query.assumptions,
                  withPlanCeiling: false,
                }),
                withPlanCeiling: modelledPlan({
                  plan,
                  money: query.money,
                  assumptions: query.assumptions,
                  withPlanCeiling: true,
                }),
              },
        ceilingToPrice:
          net === undefined
            ? undefined
            : {
                daily:
                  daily === undefined
                    ? undefined
                    : ceilingToPrice(monthOfDailyCeiling(daily), net),
                plan:
                  plan.monthlyCeilingMicros === undefined
                    ? undefined
                    : ceilingToPrice(plan.monthlyCeilingMicros, net),
              },
      };
    });

  return {
    month: query.month,
    market: query.market,
    populations: query.populations,
    n: refs.length,
    /** Unpriced calls were planned at the market's figure, so the measured part is a floor. */
    floor: unknownCalls > 0,
    unknownCalls,
    variable: {
      byPart: parts,
      totalMicros: variableParts.reduce((sum, part) => sum + parts[part], 0),
    },
    fixed: {
      totalMicros: fixedRows.reduce((sum, row) => sum + row.amountUsdMicros, 0),
      /** What this market's people carry between them. */
      spreadMicros: refs.reduce(
        (sum, ref) => sum + (spread.shares.get(ref) ?? 0),
        0
      ),
      notPerPersonMicros: spread.notPerPersonMicros,
      unspreadMicros: spread.unspreadMicros,
    },
    plans,
    jobs: jobs.map((row) => {
      const finished = Number(row.finished);
      const spent = Number(row.spentMicros);
      return {
        kind: row.kind,
        finished,
        ended: Number(row.ended),
        spentMicros: spent,
        // Every job's spend, the ones that failed included, over the ones that came good.
        perFinishedMicros: finished === 0 ? undefined : spent / finished,
      };
    }),
    coldShare: modelMicros === 0 ? undefined : coldMicros / modelMicros,
  };
}
