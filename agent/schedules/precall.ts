import { defineSchedule } from "eve/schedules";
import { logFailure } from "@agent/lib/messaging/trace";
import { dispatchPrecall } from "@agent/lib/proactive/precall";

/**
 * The nudge about ten minutes before a call (B7, PCN2): every `precallNudge.tickMinutes`, a look at
 * the plan the help sweep made, never the calendar. Its test holds the cron to the setting. On a
 * host with no schedule runner, `/internal/proactive/precall` runs the same look.
 */
export default defineSchedule({
  cron: "*/2 * * * *",
  run({ waitUntil }) {
    waitUntil(
      dispatchPrecall().catch((cause: unknown) => {
        logFailure("precall", cause);
      })
    );
  },
});
