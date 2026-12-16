import { defineSchedule } from "eve/schedules";
import { statusJobs } from "@compose/production";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * Our own status page's checks, once a minute (decisions MS2 to MS8): each component from our
 * own evidence, an incident opened as investigating after five minutes failing, and mail only to
 * those who confirmed. Every replica may run it: each move and each mail is claimed once.
 */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(
      statusJobs
        .tick()
        .then(() => undefined)
        .catch((cause: unknown) => {
          logFailure("status checks", cause);
        })
    );
  },
});
