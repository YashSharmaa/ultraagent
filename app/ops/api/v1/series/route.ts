import { z } from "zod";
import { seriesSteps } from "@db/services/observability/series";
import { seriesDimensions, servedMetrics } from "../answers/codes";
import { marketSchema, populationListSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { groupsFor, seriesView } from "../answers/views";

const served: ReadonlySet<string> = new Set(servedMetrics);

const fields = {
  name: z.string().refine((name) => served.has(name)),
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
  step: z.enum(seriesSteps).default("hour"),
  by: z.enum(seriesDimensions).optional(),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/**
 * One metric over time, by at most one label (observability plan 3.9). Only names on the API's
 * allow-list: never a legal counter, a safety signal or a once-per-person moment (D9). Local hour
 * and weekday are not labels, so they cannot be asked for (R8).
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "series",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      seriesView(database, asked, {
        name: asked.query.name,
        since: sinceOf(asked.query.window, asked.now),
        step: asked.query.step,
        by: asked.query.by,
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
