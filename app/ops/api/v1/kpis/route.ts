import { z } from "zod";
import { foundersOnlyMarkets } from "@core/telemetry/population";
import { kpiDays } from "@db/services/observability/kpis";
import { marketSchema, populationListSchema } from "../_lib/query";
import { serve } from "../_lib/serve";
import { groupsFor } from "../answers/views";
import type { AnswerData } from "../answers/schemas";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

const fields = {
  from: day.optional(),
  to: day.optional(),
  market: marketSchema.optional(),
  population: populationListSchema.optional(),
};

const dayMs = 24 * 60 * 60 * 1000;

/**
 * The company's numbers by day (observability plan 3.8), from the nightly fold's `kpi_daily`
 * through the read service `pnpm ctl kpis` calls too, which holds each figure to its own floor.
 */
export async function GET(request: Request) {
  return serve(request, {
    view: "kpis",
    fields,
    reader: () => "aggregate",
    answer: async (database, asked) => {
      const to =
        asked.query.to ?? new Date(asked.now).toISOString().slice(0, 10);
      const from =
        asked.query.from ??
        new Date(asked.now - 28 * dayMs).toISOString().slice(0, 10);
      const populations = groupsFor(
        asked.plane,
        asked.query.market,
        asked.query.population
      );
      const days = await kpiDays(database, {
        from,
        to,
        market: asked.query.market,
        populations,
        // Only the founders and their testers there: nobody to hide from them (OV10).
        exemptMarkets: foundersOnlyMarkets(asked.plane.markets),
      });
      const data: AnswerData<"kpis"> = {
        from,
        to,
        days: days.map((row) => Object.assign({ row: row.day }, row)),
      };
      return {
        data,
        meta: {
          source: "rollup",
          population: [...populations],
          floor: days.some((row) => row.floor),
          small: days.some((row) => row.peopleDau.small),
        },
      };
    },
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
