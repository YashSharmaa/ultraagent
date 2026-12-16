import { defineSchedule } from "eve/schedules";
import { nudgeNewcomers, offerHelp } from "@agent/lib/proactive/help";

/**
 * Help the agent thinks of itself, and the one nudge. Every quarter hour, so a meeting to get
 * ready for is caught inside its window. On a host with no schedule runner, the routes
 * `/internal/proactive/help` and `/internal/proactive/nudge` run the same work between them. See
 * `agent/lib/proactive/help.ts`.
 */
export default defineSchedule({
  cron: "*/15 * * * *",
  run({ waitUntil }) {
    waitUntil(Promise.all([offerHelp(), nudgeNewcomers()]));
  },
});
