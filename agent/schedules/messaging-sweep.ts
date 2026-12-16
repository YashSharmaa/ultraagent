import { defineSchedule } from "eve/schedules";
import { sweepWithTo } from "@agent/channels/messaging-ops";

/** The timer. On a host with no schedule runner, call the route in the same file. */
export default defineSchedule({
  cron: "* * * * *",
  run({ to, waitUntil }) {
    waitUntil(sweepWithTo(to));
  },
});
