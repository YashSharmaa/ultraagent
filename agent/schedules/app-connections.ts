import { defineSchedule } from "eve/schedules";
import { sweepAppConnections } from "@agent/lib/apps/connection/disconnect";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * Accounts at the connection service that must go (the apps round, CMCMPCONN6): a held one whose
 * code never came, and every one asked to go whose delete the service has not answered yet, every
 * ten minutes on a doubling wait. Every replica may run it, since a delete twice is the same
 * delete. One still there 48 hours after it was asked to go is named in the log for an operator.
 */
export default defineSchedule({
  cron: "*/10 * * * *",
  run({ waitUntil }) {
    waitUntil(
      sweepAppConnections()
        .then((done) => {
          if (done.stale > 0) {
            console.error(
              "[apps] sweep: an account asked to go over 48 hours ago is still at the connection service"
            );
          }
          if (done.unopenable > 0) {
            console.error(
              "[apps] sweep: an account sealed under a key no longer held cannot be named to the connection service"
            );
          }
          return undefined;
        })
        .catch((cause: unknown) => {
          logFailure("app sweep", cause);
        })
    );
  },
});
