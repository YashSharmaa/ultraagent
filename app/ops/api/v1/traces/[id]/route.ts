import { traceOwner } from "@db/services/observability/traces";
import { aliasOf } from "../../answers/aliases";
import { readAs } from "@app/ops/_lib/pool";
import { refusal } from "../../_lib/shape";
import { serve } from "../../_lib/serve";
import { traceAnswer } from "../../answers/views";

const tracePattern = /^[a-f0-9]{32}$/u;

/**
 * One trace's timeline, through the same closed lists as everything else (observability plan
 * 3.9). Reading it writes `operator.trace_read` on the chain of the person the trace was for
 * (review finding D8), so it runs as `ops_person_reader`, which can find whose it was.
 */
export async function GET(
  request: Request,
  { params }: RouteContext<"/ops/api/v1/traces/[id]">
) {
  const { id } = await params;
  if (!tracePattern.test(id)) return refusal(request, "not_found");
  return serve(request, {
    view: "trace",
    fields: {},
    reader: () => "person",
    traceId: () => id,
    person: async (_query, sitting) => {
      const subject = await readAs("person", (database) =>
        traceOwner(database, id)
      );
      return subject === undefined
        ? undefined
        : { alias: await aliasOf(sitting, subject), subject };
    },
    answer: (database, asked) => traceAnswer(database, asked, { traceId: id }),
  });
}

export async function HEAD(
  request: Request,
  context: RouteContext<"/ops/api/v1/traces/[id]">
) {
  return GET(request, context);
}
