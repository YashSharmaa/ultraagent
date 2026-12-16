import { defineSchedule } from "eve/schedules";
import { sweepMenuButtons } from "@agent/lib/app/menu";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * Every private chat's menu button right (9D, AP2): set to open the app where it may, and put back
 * where it went off. Every five minutes, a few chats at a time.
 */
export default defineSchedule({
  cron: "*/5 * * * *",
  run({ waitUntil }) {
    waitUntil(
      sweepMenuButtons().then(
        () => undefined,
        (cause: unknown) => {
          logFailure("app menu", cause);
        }
      )
    );
  },
});
