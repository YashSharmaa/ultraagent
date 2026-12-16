import { schemaDocument } from "../answers/schemas";
import { serve } from "../_lib/serve";

/**
 * A JSON Schema for every answer this API gives, from the zod schemas the answers are built to:
 * the aggregates, a trace, and the tester list and card (`accounts`, `accounts/{alias}` and
 * `accounts/by-invite`).
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "schema",
    fields: {},
    reader: () => "aggregate",
    answer: () =>
      Promise.resolve({
        data: schemaDocument(),
        meta: { source: "config" as const },
      }),
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
