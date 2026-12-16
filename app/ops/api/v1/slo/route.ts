import { z } from "zod";
import { marketSchema, populationListSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { groupsFor, sloAnswer } from "../answers/views";

const fields = {
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/** Each speed target with p50, p90, p95 and p99 from one merged histogram, and `n` (OV2). */
export async function GET(request: Request) {
  return serve(request, {
    view: "slo",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      sloAnswer(database, asked, {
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
