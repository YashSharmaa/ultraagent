import { z } from "zod";
import { servedSpans, spanDimensions } from "../../answers/codes";
import { marketSchema, populationListSchema, sinceOf } from "../../_lib/query";
import { serve } from "../../_lib/serve";
import { groupsFor, spanBreakdownView } from "../../answers/views";

const served: ReadonlySet<string> = new Set(servedSpans);
const dimensions: ReadonlySet<string> = new Set(spanDimensions);

const fields = {
  name: z
    .string()
    .regex(/^[a-z.]+(?:,[a-z.]+){0,4}$/u)
    .transform((raw) => [...new Set(raw.split(","))])
    .refine((names) => names.every((name) => served.has(name))),
  by: z
    .string()
    .regex(/^[a-z_]+(?:,[a-z_]+){0,2}$/u)
    .transform((raw) => [...new Set(raw.split(","))])
    .refine((names) => names.every((name) => dimensions.has(name))),
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/** The busiest values of up to three dimensions for some span names (observability plan 3.9). */
export async function GET(request: Request) {
  return serve(request, {
    view: "spans",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      spanBreakdownView(database, asked, {
        names: asked.query.name,
        by: asked.query.by,
        since: sinceOf(asked.query.window, asked.now),
        limit: asked.query.limit,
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
