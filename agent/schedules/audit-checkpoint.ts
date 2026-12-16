import { defineSchedule } from "eve/schedules";
import { ledgerJobs } from "@compose/production";

/** The hourly signed checkpoint. On a host with no schedule runner, `POST /internal/ledger/checkpoint`. */
export default defineSchedule({
  cron: "7 * * * *",
  run({ waitUntil }) {
    waitUntil(ledgerJobs.checkpoint());
  },
});
