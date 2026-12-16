import { defineSchedule } from "eve/schedules";
import { logFailure } from "@agent/lib/messaging/trace";
import { sweepTravelDesk } from "@agent/lib/travel/sweep";

/**
 * The travel desk's hold sweep (BT item 4; decision WTP4), every 5 minutes: each hold past its
 * lapse, less the margin, is marked expired, so it is never paid or booked, and its reminders are
 * taken back; offers, asks and trips past their own lapse leave the offer store. Off with the desk
 * (`travelPartners.enabled` in `config/settings.ts`), it only deletes what has lapsed.
 */
export default defineSchedule({
  cron: "*/5 * * * *",
  run({ waitUntil }) {
    waitUntil(
      sweepTravelDesk().then(
        () => undefined,
        (cause: unknown) => {
          logFailure("travel hold sweep", cause);
        }
      )
    );
  },
});
