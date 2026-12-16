import { marketSchema, populationListSchema } from "../_lib/query";
import { serve } from "../_lib/serve";
import { accountsAnswer } from "../answers/accounts";
import { groupsFor } from "../answers/views";

const fields = {
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

/**
 * The tester list (observability plan 3.8): one alias of this sitting per person, with their
 * days and counts, only for people whose cards may open; the rest are a number. It runs as
 * `ops_person_reader`, the one role that reads usage counts.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "accounts",
    fields,
    reader: () => "person",
    answer: (database, asked) =>
      accountsAnswer(database, asked, {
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
