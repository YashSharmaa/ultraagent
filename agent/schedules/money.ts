import { defineSchedule } from "eve/schedules";
import { sweepMoney } from "@agent/lib/money/sweep";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * The money desk's own clock (9B, decisions MO1, MO7 and MO9): every minute, Monday's money card
 * where it is nine on Monday, a payee on its day, an invoice's chaser whose time has come, and a
 * subscription's cancel whose browser job ended without one, each sent once whoever runs it.
 */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(
      sweepMoney().catch((cause: unknown) => {
        logFailure("money schedule", cause);
      })
    );
  },
});
