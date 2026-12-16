import { z } from "zod";
import { inviteFunnel } from "@db/services/observability/kpis";
import { portalFunnel } from "@db/services/portal-funnel";
import { marketSchema, sinceOf } from "../_lib/query";
import { serve } from "../_lib/serve";
import type { AnswerData } from "../answers/schemas";

const fields = {
  window: z.enum(["7d", "30d"]).default("30d"),
  market: marketSchema.optional(),
};

/**
 * The sign-up and invite funnels (KPIs A1 and A2), which need no row about a person and so serve
 * every market from day one: the page's own steps, and the invites themselves.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "funnels",
    fields,
    reader: () => "aggregate",
    answer: async (database, asked) => {
      const since = sinceOf(asked.query.window, asked.now);
      const [signup, invites] = await Promise.all([
        portalFunnel(database, { since, market: asked.query.market }),
        inviteFunnel(database, { since, market: asked.query.market }),
      ]);
      const data: AnswerData<"funnels"> = {
        signup: { ...signup },
        invites: invites.map((row) => Object.assign({ row: row.issuer }, row)),
      };
      return {
        data,
        meta: { source: "raw_and_rollup", estimated: signup.estimated },
      };
    },
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
