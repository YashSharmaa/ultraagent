import { z } from "zod";
import { marketSchema, populationListSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { countersAnswer, groupsFor } from "../answers/views";

const fields = {
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/**
 * The beta-gate round's counters: each name's points and sum, and the same
 * by each label it carries, every code on its own closed list, held to 20 events a row in a view
 * of testers and the public (TP-SMALL-CELLS). Aggregates, as `ops_reader`.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "counters",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      countersAnswer(database, asked, {
        since: sinceOf(asked.query.window, asked.now),
        market: asked.query.market,
        populations: groupsFor(
          asked.plane,
          asked.query.market,
          asked.query.population
        ),
      }),
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
