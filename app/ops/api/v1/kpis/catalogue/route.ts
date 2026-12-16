import { kpiCatalogue, waitingKpis } from "@core/telemetry/kpis";
import { serve } from "../../_lib/serve";
import type { AnswerData } from "../../answers/schemas";

/** The KPI catalogue as data (decision OV9): each figure's definition, grain, floor and sources. */
export async function GET(request: Request) {
  return serve(request, {
    view: "kpis",
    fields: {},
    reader: () => "aggregate",
    answer: () => {
      const data: AnswerData<"kpis/catalogue"> = {
        kpis: kpiCatalogue.map((kpi) => Object.assign({ row: kpi.id }, kpi)),
        waiting: waitingKpis.map((kpi) => Object.assign({ row: kpi.id }, kpi)),
      };
      return Promise.resolve({ data, meta: { source: "config" as const } });
    },
  });
}

export async function HEAD(request: Request) {
  return GET(request);
}
