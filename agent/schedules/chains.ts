import { defineSchedule } from "eve/schedules";
import { conductChains } from "@agent/lib/errands/conductor";
import { logFailure } from "@agent/lib/messaging/trace";

/** Three looks a minute, so an event a chain was told of is carried on within 20 s (CH3). */
const passes = 3;
const gapMs = 20_000;

/**
 * Chains (wave 8, 8A; decision CH3): each due chain is claimed under a lease and moved on from its
 * rows, so a wait ends on time and a watch's hit, a leg's end or their answer, each written on its
 * chain by `chain-events.ts`, is carried on within a pass. On a host with no schedule runner,
 * `POST /internal/proactive/chains` does the same once. See `agent/lib/errands/conductor.ts`.
 */
export default defineSchedule({
  cron: "* * * * *",
  run({ waitUntil }) {
    waitUntil(
      (async () => {
        /* oxlint-disable eslint/no-await-in-loop -- One pass after another, a gap apart. */
        for (let pass = 0; pass < passes; pass += 1) {
          if (pass > 0) {
            await new Promise((resolve) => {
              setTimeout(resolve, gapMs).unref();
            });
          }
          await conductChains().catch((cause: unknown) => {
            logFailure("chain sweep", cause);
          });
        }
        /* oxlint-enable eslint/no-await-in-loop */
      })()
    );
  },
});
