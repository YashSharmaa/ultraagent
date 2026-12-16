import { defineSchedule } from "eve/schedules";
import { observabilityJobs } from "@compose/production";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * The KPI fold each hour (observability plan 3.8, OV9): every local day that has ended in every
 * zone, folded into `kpi_daily`, cohorts, turn costs and the cost keys' contributors, and merged
 * upward past 35 days. Run again it comes out the same, so an hourly run picks up late rows.
 */
export default defineSchedule({
  cron: "17 * * * *",
  run({ waitUntil }) {
    waitUntil(
      observabilityJobs.fold().catch((cause: unknown) => {
        logFailure("usage fold", cause);
      })
    );
  },
});
