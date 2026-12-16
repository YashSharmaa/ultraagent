import { defineSchedule } from "eve/schedules";
import { sweepMailPush } from "@agent/lib/mail-push/ping";

/**
 * Gmail's push watches (decision GPU7): renewed daily and before Google's 7-day end, started for
 * connections that hold none, and ended where `mailPush` went off or the connection lapsed; then the
 * safety read of each pushed mailbox no look has read through for six hours (round 7, R7-6). Hourly.
 * On a host with no schedule runner, `/internal/proactive/mail-push` runs the same work. See
 * `agent/lib/mail-push/watch.ts` and `agent/lib/mail-push/ping.ts`.
 */
export default defineSchedule({
  cron: "41 * * * *",
  run({ waitUntil }) {
    waitUntil(sweepMailPush().then(() => undefined));
  },
});
