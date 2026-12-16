import { subjectOfPerson } from "@db/services/observability/accounts";
import { readAs } from "@app/ops/_lib/pool";
import { refusal } from "../../_lib/shape";
import { serve } from "../../_lib/serve";
import { accountAnswer, personOfAlias } from "../../answers/accounts";

const aliasPattern = /^p[a-z2-9]{9}$/u;

/**
 * One person's card, by their alias in this sitting (observability plan 3.8). Reading it writes
 * `operator.audit_read` on that person's own chain, so it runs as `ops_person_reader`, which can
 * find whose it is; the alias is all that is ever said back.
 */
export async function GET(
  request: Request,
  { params }: RouteContext<"/ops/api/v1/accounts/[alias]">
) {
  const { alias } = await params;
  if (!aliasPattern.test(alias)) return refusal(request, "not_found");
  let personRef: string | undefined;
  return serve(request, {
    view: "account",
    fields: {},
    reader: () => "person",
    person: async (_query, sitting) => {
      const found = await readAs("person", async (database) => {
        const person = await personOfAlias(database, sitting, alias);
        return person === undefined
          ? undefined
          : { person, subject: await subjectOfPerson(database, person) };
      });
      personRef = found?.person;
      return found === undefined
        ? undefined
        : { alias, subject: found.subject };
    },
    answer: (database, asked) => accountAnswer(database, asked, { personRef }),
  });
}

export async function HEAD(
  request: Request,
  context: RouteContext<"/ops/api/v1/accounts/[alias]">
) {
  return GET(request, context);
}
