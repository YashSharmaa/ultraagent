import { z } from "zod";
import { costs } from "@config/costs";
import { economicsReport } from "@db/services/observability/economics";
import { marketSchema, populationListSchema } from "../_lib/query";
import { serve } from "../_lib/serve";
import { smallCell } from "../answers/suppress";
import { groupsFor, standingOf } from "../answers/views";

type Report = Awaited<ReturnType<typeof economicsReport>>;

/**
 * Under the floor, only what the plan's own numbers say (F29, decision DOP2): with fewer than 5
 * testers or public in a market that serves them, a mean cost per person, its interval, a margin
 * on it or a job's spend is a figure about those few, so the people's part is held and `small`
 * says why. The modelled plans and their ceilings come from the price list, about nobody, and stay.
 * The founders' own month, and a market only they reach, show whole.
 */
function shownReport(report: Report, protectedView: boolean) {
  if (!protectedView || report.n >= smallCell.inCell) {
    return { ...report, small: false };
  }
  return {
    ...report,
    n: null,
    small: true,
    unknownCalls: null,
    variable: null,
    fixed: { ...report.fixed, spreadMicros: null },
    plans: report.plans.map((plan) => ({ ...plan, live: null })),
    jobs: [],
    coldShare: undefined,
  };
}

const fields = {
  month: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u),
  market: marketSchema,
  plan: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/u)
    .optional(),
  population: populationListSchema.optional(),
};

/**
 * The margin model on what people really cost (observability plan section 4): variable cost by
 * part, the loaded fixed share and margin for a candidate plan. It reads each person's month to
 * build the distribution, so it runs as `ops_person_reader`, and it returns no ref.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "economics",
    fields,
    reader: () => "person",
    answer: async (database, asked) => {
      const populations = groupsFor(
        asked.plane,
        asked.query.market,
        asked.query.population
      );
      const report = await economicsReport(database, {
        month: asked.query.month,
        market: asked.query.market,
        populations,
        money: Object.hasOwn(costs.markets, asked.query.market)
          ? costs.markets[asked.query.market]
          : undefined,
        plans: costs.plans,
        plan: asked.query.plan,
        assumptions: costs.assumptions,
        unknownCallMicros: costs.unknownCallMicros,
      });
      const standing = standingOf(asked.world, asked.query.market);
      const shown = shownReport(
        report,
        (standing === "beta" || standing === "live") &&
          populations.some((group) => group === "tester" || group === "public")
      );
      return {
        data: shown,
        meta: {
          source: "ledger",
          population: [...populations],
          small: shown.small,
          suppressedValues: asked.tally.suppressed,
        },
      };
    },
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
