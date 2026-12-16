import { z } from "zod";
import { personOfInvite } from "@db/services/observability/accounts";
import { readAs } from "@app/ops/_lib/pool";
import { serve } from "../../_lib/serve";
import { aliasOf } from "../../answers/aliases";
import { accountAnswer } from "../../answers/accounts";

const fields = {
  /** The invite's own id, never its code (`beta_invites.id`, a random uuid). */
  invite: z.uuid(),
};

/**
 * A tester's card by the invite they took up (observability plan 3.8, F11): a founder thinks of
 * a tester by invite, not by an alias that changes each sitting. It opens for a cookie sitting
 * only, writes its row on that person's own chain, and sends no invite id back: the answer is the
 * card and its alias, as `/accounts/{alias}` gives it.
 */
export async function GET(request: Request) {
  let personRef: string | undefined;
  return serve(request, {
    view: "account",
    fields,
    // The invite's id is how they asked, and never part of the answer.
    unsaid: ["invite"],
    reader: () => "person",
    person: async (query, sitting) => {
      const found = await readAs("person", (database) =>
        personOfInvite(database, query.invite)
      );
      personRef = found?.personRef;
      return found === undefined
        ? undefined
        : {
            alias: await aliasOf(sitting, found.personRef),
            subject: found.subject,
          };
    },
    answer: (database, asked) => accountAnswer(database, asked, { personRef }),
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
