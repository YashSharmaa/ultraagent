import { defineSchedule } from "eve/schedules";
import { vendorItemJobs } from "@compose/production";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * What we made at a vendor that keeps it, deleted there by its own id within a day (decisions DVC1
 * to DVC3), every ten minutes: an item is first tried once it has settled, and a failed one again
 * on a doubling wait. Every replica may run it, since a delete twice is the same delete.
 */
export default defineSchedule({
  cron: "*/10 * * * *",
  run({ waitUntil }) {
    waitUntil(
      vendorItemJobs
        .sweep(AbortSignal.timeout(9 * 60_000))
        .then(() => undefined)
        .catch((cause: unknown) => {
          logFailure("vendor items", cause);
        })
    );
  },
});
