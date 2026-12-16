import { defineSchedule } from "eve/schedules";
import { checkMonitors } from "@agent/lib/monitors/sweep";

/**
 * Monitors and standing orders (decisions MN1 to MN9). Every five minutes, so an hourly monitor
 * goes within five minutes of its place in the hour and one they said yes to at 15 minutes keeps
 * to it. On a host with no schedule runner, `/internal/proactive/monitors` runs the same work.
 * See `agent/lib/monitors/sweep.ts`.
 */
export default defineSchedule({
  cron: "*/5 * * * *",
  run({ waitUntil }) {
    waitUntil(checkMonitors());
  },
});
