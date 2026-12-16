import { defineSchedule } from "eve/schedules";
import { ledgerJobs } from "@compose/production";

/** The nightly verify. A failure is loud, and it is on the ledger itself. */
export default defineSchedule({
  cron: "23 2 * * *",
  run({ waitUntil }) {
    waitUntil(ledgerJobs.verify());
  },
});
