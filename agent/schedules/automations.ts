import { defineSchedule } from "eve/schedules";
import { sweepAutomations } from "@agent/lib/automations/sweep";

/**
 * Automations built by talking, countdowns, place reminders and the weekly recap (decisions AT2,
 * AT9 and AT12). Every minute, so a Friday 6 pm run goes at 6 pm, a countdown's two-minute alarm
 * rings on its minute, and leaving work is noticed within the minute of the move. On a host with no
 * schedule runner, `/internal/proactive/automations` runs the same work. See
 * `agent/lib/automations/sweep.ts`.
 */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(sweepAutomations());
  },
});
