import { defineSchedule } from "eve/schedules";
import { observabilityJobs } from "@compose/production";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * The minute job (observability plan 3.2 to 3.7, OV3): raw spans and points folded into minute,
 * hour and day rollups, exactly once by the `ingested_at` watermark, every code checked against
 * its closed list on the way. Run twice it counts nothing twice; missed, the next run catches up.
 */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(
      observabilityJobs.minute().catch((cause: unknown) => {
        logFailure("telemetry rollups", cause);
      })
    );
  },
});
