import { z } from "zod";
import { sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { resourcesAnswer } from "../answers/views";

const fields = {
  window: z.enum(["1h", "24h", "7d", "30d"]).default("24h"),
};

/**
 * Resources per service (observability plan 3.6): memory against its limit, CPU, heap, event-loop
 * delay, network, kills and restarts by service and replica; the database, the queue and the
 * disk; browsers; and machine time. A service that has said nothing is "not measured".
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "resources",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      resourcesAnswer(database, asked, {
        since: sinceOf(asked.query.window, asked.now),
      }),
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
