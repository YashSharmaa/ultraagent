import { defineSchedule } from "eve/schedules";
import { db } from "@db";
import { eraseLateRows } from "@db/services/erasure";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * Every deletion's second pass (OB-A; plan D13): a cost or usage row a replica still held in
 * its buffer can land after the deletion's own transaction, so each deletion closed at least ten
 * minutes ago has its person's usage and cost rows deleted again, under every hash it took, until
 * one pass has run after its seventy-minute mark. Run twice it finds nothing more, and a pass the
 * scheduler missed while it was down still runs when it is back (within the 30-day replay window),
 * reaching the rows from the deletion's own seventy minutes and nothing the person did after them
 * (A2S2).
 */
export default defineSchedule({
  cron: "*/10 * * * *",
  run({ waitUntil }) {
    waitUntil(
      eraseLateRows(db, { now: new Date() })
        .then(() => undefined)
        .catch((cause: unknown) => {
          logFailure("erasure late rows", cause);
        })
    );
  },
});
