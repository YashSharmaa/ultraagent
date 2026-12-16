import { defineSchedule } from "eve/schedules";
import { logFailure } from "@agent/lib/messaging/trace";
import { settleOpenPayments } from "@agent/lib/payments/settle";

/**
 * Payments not final yet, settled once an hour (PY-9; decision WTP9): a scheduled Indian debit, a
 * card waiting on its bank, a charge whose answer was lost. Off with `features.paymentRails`
 * everywhere (BK13), it reaches no processor.
 */
export default defineSchedule({
  cron: "17 * * * *",
  run({ waitUntil }) {
    waitUntil(
      settleOpenPayments().catch((cause: unknown) => {
        logFailure("payment settle", cause);
      })
    );
  },
});
