import { defineSchedule } from "eve/schedules";
import { resumeDealFlows } from "@agent/lib/investors/deals";
import { watchChases } from "@agent/lib/investors/portfolio";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * The investor desk's own clock (8G): every deal flow run still reading is taken up again, so a
 * restart or another replica finishes what was left, deck by deck under each one's lease (IV6);
 * and each open portfolio chase looks for the updates still to come, ticking its card off in place
 * (IV7). On a host with no schedule runner, the next ask of the same kind does the same.
 */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(
      Promise.all([
        resumeDealFlows().catch((cause: unknown) => {
          logFailure("deal flow schedule", cause);
        }),
        watchChases().catch((cause: unknown) => {
          logFailure("portfolio schedule", cause);
        }),
      ])
    );
  },
});
