import { defineSchedule } from "eve/schedules";
import { sendBetaNotices } from "@agent/lib/messaging/invites";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * The beta window's two lines to a tester (decision TV5), hourly, so each lands within the hour it
 * is due and quiet hours hold it as they hold anything said first. Shut in every market until a
 * founder says go there (`features.betaNotices`): until then a run finds what is due and sends
 * nothing. See `agent/lib/messaging/invites.ts`.
 */
export default defineSchedule({
  cron: "41 * * * *",
  run({ waitUntil }) {
    waitUntil(
      sendBetaNotices().then(
        () => undefined,
        (cause: unknown) => {
          logFailure("beta notices", cause);
        }
      )
    );
  },
});
