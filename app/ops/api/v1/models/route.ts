import { z } from "zod";
import { marketSchema, populationListSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { groupsFor, modelsAnswer } from "../answers/views";

const fields = {
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/**
 * Language models side by side (observability plan 3.4): counts, tokens and money from the cost
 * ledger, so an untraced call is never missed; speed, time to first token, finish reasons and the
 * cold share from `model.call` spans; Jev against Decisions by their `decide.*` work codes.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "models",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      modelsAnswer(database, asked, {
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
