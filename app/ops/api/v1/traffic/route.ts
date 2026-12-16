import { z } from "zod";
import { marketSchema, populationListSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { groupsFor, trafficAnswer } from "../answers/views";

const fields = {
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/**
 * Load and peaks (observability plan 3.7): 15-minute buckets, each day's busiest bucket, and the
 * concurrency gauges. When people use the product, in their own time, is not served here (OV32).
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "traffic",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      trafficAnswer(database, asked, {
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
