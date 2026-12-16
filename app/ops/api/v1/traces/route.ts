import { serve } from "../_lib/serve";
import { tracesAnswer } from "../answers/views";

/** The newest traces, as random ids and counts, for someone with no id to start from. */
export async function GET(request: Request) {
  return serve(request, {
    view: "traces",
    fields: {},
    reader: () => "aggregate",
    answer: (database, asked) => tracesAnswer(database, asked),
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
