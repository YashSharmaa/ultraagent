import { defineSchedule } from "eve/schedules";
import { dispatchDueWork } from "@agent/lib/schedules/dispatch";

/** The timer. On a host with no schedule runner, the sweep's route runs the same work. */
export default defineSchedule({
  cron: "* * * * *",
  run({ to, waitUntil }) {
    waitUntil(dispatchDueWork(to));
  },
});
