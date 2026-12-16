import { cohortCurves } from "@db/services/observability/kpis";
import { marketSchema, populationListSchema } from "../_lib/query";
import { serve } from "../_lib/serve";
import { groupsFor } from "../answers/views";
import type { AnswerData } from "../answers/schemas";

const fields = {
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/** Retention by cohort (observability plan 3.8): a rate only over a cohort of 20. */
export async function GET(request: Request) {
  return serve(request, {
    view: "cohorts",
    fields,
    reader: () => "aggregate",
    answer: async (database, asked) => {
      const populations = groupsFor(
        asked.plane,
        asked.query.market,
        asked.query.population
      );
      const cohorts = await cohortCurves(database, {
        market: asked.query.market,
        populations,
      });
      const data: AnswerData<"cohorts"> = {
        // A cohort's rows are one per market and group: each says which, as checked, and is
        // keyed by what it shows (a held-back value is `-` and its place).
        cohorts: cohorts.map((row, at) => {
          const market = asked.tally.shown("market", row.market, asked.plane);
          const population = asked.tally.shown(
            "population",
            row.population,
            asked.plane
          );
          return {
            row: [
              row.cohortKind,
              row.cohort,
              market ?? `-${String(at)}`,
              population ?? `-${String(at)}`,
            ].join("|"),
            cohortKind: row.cohortKind,
            cohort: row.cohort,
            market,
            population,
            size: row.size,
            on: row.on,
            onOrAfter: row.onOrAfter,
          };
        }),
      };
      return {
        data,
        meta: {
          source: "rollup",
          population: [...populations],
          small: cohorts.some((row) => row.size.small),
        },
      };
    },
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
