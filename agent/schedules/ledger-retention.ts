import { defineSchedule } from "eve/schedules";
import { sessionEnderWith } from "@agent/channels/messaging-ops";
import { ledgerJobs, observabilityJobs } from "@compose/production";
import { logFailure } from "@agent/lib/messaging/trace";
import { retentionHooks } from "@agent/lib/rights/retention-hooks";

/**
 * Everything the schedule in section 14 says has had its time. First the rollups' own night
 * (OV20, OV3): day rows past 35 days merged upward by who stood behind them, and the drift
 * checks. A failure there is counted and the purge still runs, since it rolls up before it ends
 * anything.
 */
export default defineSchedule({
  cron: "41 3 * * *",
  run({ to, waitUntil }) {
    waitUntil(
      // No minute job overlaps the night: both recompute the same rows.
      observabilityJobs.alone(async () => {
        await observabilityJobs.nightly().catch((cause: unknown) => {
          logFailure("telemetry nightly", cause);
        });
        return ledgerJobs.retention(retentionHooks(sessionEnderWith(to)));
      })
    );
  },
});
