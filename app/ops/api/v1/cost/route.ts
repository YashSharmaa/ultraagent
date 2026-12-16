import { z } from "zod";
import { costGroupings } from "@db/services/observability/cost";
import { marketSchema, populationListSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { costAnswer, groupsFor, isPersonGrouping } from "../answers/views";

const fields = {
  by: z.enum(costGroupings).default("market"),
  window: z.enum(["24h", "7d", "30d"]).default("7d"),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/**
 * Spend by whatever is asked (observability plan 3.3.6), from `cost_daily` and, per person, from
 * the ledger. A grouping by person runs as `ops_person_reader` and shows aliases scoped to the
 * sitting, never a hash. Money is a floor wherever a call could not be priced.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "cost",
    fields,
    reader: (query) => (isPersonGrouping(query.by) ? "person" : "aggregate"),
    answer: (database, asked) =>
      costAnswer(database, asked, {
        since: sinceOf(asked.query.window, asked.now),
        by: asked.query.by,
        market: asked.query.market,
        populations: groupsFor(
          asked.plane,
          asked.query.market,
          asked.query.population
        ),
        sitting: asked.sitting,
      }),
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
