import { z } from "zod";
import { marketSchema, populationListSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { groupsFor, toolsAnswer } from "../answers/views";

const fields = {
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/** Every tool and subagent by name and effect class: calls, failed and denied shares, speed. */
export async function GET(request: Request) {
  return serve(request, {
    view: "tools",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      toolsAnswer(database, asked, {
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
