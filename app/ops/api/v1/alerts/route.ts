import { z } from "zod";
import { sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import { alertsAnswer } from "../answers/views";

const fields = {
  window: z.enum(["24h", "7d", "30d"]).default("7d"),
};

/** What is firing, what changed, and the twenty-one rules (decision OV13). */
export async function GET(request: Request) {
  return serve(request, {
    view: "alerts",
    fields,
    reader: () => "aggregate",
    answer: (database, asked) =>
      alertsAnswer(database, asked, {
        since: sinceOf(asked.query.window, asked.now),
      }),
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
