import { defineSchedule } from "eve/schedules";
import { sweepLiveHandoffs } from "@agent/lib/live/offer";
import { logFailure } from "@agent/lib/messaging/trace";

/** The live links' timers (plan 3.12): a link that ran out, a session at its cap, one gone quiet. */
export default defineSchedule({
  cron: "* * * * *",
  run({ to, waitUntil }) {
    waitUntil(
      sweepLiveHandoffs(to).catch((cause: unknown) => {
        logFailure("live sweep", cause);
      })
    );
  },
});
