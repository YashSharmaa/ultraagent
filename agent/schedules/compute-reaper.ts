import { defineSchedule } from "eve/schedules";
import { runComputeReaper } from "@agent/lib/compute/reaper";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * The coding workspace's reaper (decision HX64), every minute on whichever replica holds the cell's
 * lease: machines nobody holds or past their deadline end, and every hour what has had its time goes.
 */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(
      runComputeReaper().catch((cause: unknown) => {
        logFailure("compute reaper", cause);
      })
    );
  },
});
