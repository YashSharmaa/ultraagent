import { defineSchedule } from "eve/schedules";
import { alertJobs } from "@compose/production";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * The operators' alerts, once a minute (decision OV13): AL1 to AL21 judged on counts and codes,
 * a page to both founders' chats through the existing incident path and to their confirmed alert
 * list by mail, each once. Every replica may run it: one claims the minute.
 */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(
      alertJobs
        .tick()
        .then(() => undefined)
        .catch((cause: unknown) => {
          logFailure("ops alerts", cause);
        })
    );
  },
});
