import { defineSchedule } from "eve/schedules";
import { sweepBoards } from "@agent/lib/messaging/board";
import { logFailure } from "@agent/lib/messaging/trace";

/** Three looks a minute, so a board is right within 20 s of a change on any replica (BD1). */
const passes = 3;
const gapMs = 20_000;

/**
 * Every pinned board brought up to date from its rows, and each one's morning edition at 8 where
 * they are, drawn again with today's calendar (decisions BD1 and BD2). A board this process was
 * told about gets there sooner (`boardSoon`); this stands behind it for every other replica. On a
 * host with no schedule runner, `POST /internal/proactive/board` does the same once.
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
          await sweepBoards().catch((cause: unknown) => {
            logFailure("board sweep", cause);
          });
        }
        /* oxlint-enable eslint/no-await-in-loop */
      })()
    );
  },
});
