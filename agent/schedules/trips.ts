import { defineSchedule } from "eve/schedules";
import { sweepTrips } from "@agent/lib/trips/sweep";

/**
 * The trip copilot (decisions TR4 to TR8). Every five minutes, so a status page they said yes to
 * reading every 15 minutes keeps to it, and check-in, a delay and the time to leave go within five
 * minutes of when they should. On a host with no schedule runner, `/internal/proactive/trips` runs
 * the same work. See `agent/lib/trips/sweep.ts`.
 */
export default defineSchedule({
  cron: "*/5 * * * *",
  run({ waitUntil }) {
    waitUntil(sweepTrips());
  },
});
