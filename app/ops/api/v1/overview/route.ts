import { z } from "zod";
import { marketSchema, populationListSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { groupsFor, overviewView } from "../answers/views";

const fields = {
  window: z.enum(["1h", "24h", "7d"]).default("24h"),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/**
 * The headline tiles (observability plan 3.9): turns, failures, inbound, people active now, spend
 * with its floor, delivered p50 and p90, alerts firing, the counters that must stay at zero, and
 * what the console's first page shows. Aggregates, as `ops_reader`.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "overview",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      overviewView(database, asked, {
        window: asked.query.window,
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
