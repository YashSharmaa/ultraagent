import { z } from "zod";
import { seriesSteps } from "@db/services/observability/series";
import { servedSpans, spanDimensions } from "../../answers/codes";
import { marketSchema, populationListSchema, sinceOf } from "../../_lib/query";
import { serve } from "../../_lib/serve";
import { groupsFor, spanSeriesView } from "../../answers/views";

const served: ReadonlySet<string> = new Set(servedSpans);

const fields = {
  name: z.string().refine((name) => served.has(name)),
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
  step: z.enum(seriesSteps).default("hour"),
  by: z.enum(spanDimensions).optional(),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/** One span name over time: how many, how many failed, and how long they took. */
export async function GET(request: Request) {
  return serve(request, {
    view: "spans",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      spanSeriesView(database, asked, {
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
