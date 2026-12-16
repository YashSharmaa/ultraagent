import { serve } from "../_lib/serve";
import { metaView } from "../answers/views";

/**
 * What the API serves (observability plan 3.9): the cell, each market's standing, the closed names
 * and dimensions it answers for, the groups, windows and steps, and the small-cell thresholds.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "meta",
    fields: {},
    reader: () => "aggregate",
    answer: (_database, asked) => Promise.resolve(metaView(asked)),
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
