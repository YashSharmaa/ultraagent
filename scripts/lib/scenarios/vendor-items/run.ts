/**
 * The clearing job against the real ElevenLabs account (round 3d, DVC1 to DVC3), on what one run's
 * live gates recorded (`b2/run.ts --live --record`, `b5/live.ts --record`, under the same
 * LOCAL_STATE_DIR): it reports what of ours is kept there, deletes each item by its own id and
 * reads it back by that id until nothing deletable is left, and reports again. It lists nothing in
 * the account and names no id but ours, since the founders use it for their own work. It spends
 * nothing: deletes and reads are not billed. It prints no id.
 *
 *   LOCAL_STATE_DIR=<the gates' folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/vendor-items/run.ts
 *
 * Its pacing is the lane's own, so a run waits seconds and not the deployment's minutes: an item
 * is first tried 5 s after it was made, which is past the 3 s the vendor took to write one on
 * 2026-11-17.
 *
 * Since the sound round, isolations are deleted by their `audio-isolation-id` and read back by a
 * second delete's 404, so they reach zero too; sound effects and songs stay, said as kept by hand
 * (SNA5), and are no failure here.
 */
import {
  createVendorItemJobs,
  elevenlabsForgetters,
} from "@compose/vendor-items";
import type { ClearingLimits } from "@core/vendor-items/clearing";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "../../live-budget";
import { openVendorItemsRecord } from "../../vendor-items-record";
import { reportLines } from "../../../ctl/vendor-items";
import { processEnvironment } from "../../../../shared/environment/process.ts";

const liveBudget = startLiveBudget({
  label: "vendor-items:clearing-live",
  estimateUsd: 0,
});
const stateDir = processEnvironment().LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to the folder the live gates wrote to.");

const laneLimits: ClearingLimits = {
  settleMs: 5_000,
  absentAfterMs: 120_000,
  batch: 100,
  retryBaseMs: 5_000,
  retryMostMs: 20_000,
  keepClearedMs: 7 * 24 * 60 * 60_000,
};
const deadlineMs = 4 * 60_000;

async function main() {
  const record = await openVendorItemsRecord(stateDir ?? ".");
  try {
    const jobs = createVendorItemJobs({
      queries: record.queries,
      forgetters: {
        elevenlabs: elevenlabsForgetters({
          readEnv: readEnvironmentVariable,
          fetch: liveBudget.guard(fetch),
          now: Date.now,
        }),
      },
      limits: () => laneLimits,
      now: Date.now,
    });
    const before = await jobs.report();
    console.log("before:");
    for (const line of reportLines("elevenlabs", before, Date.now())) {
      console.log(`  ${line}`);
    }
    const deletable = () =>
      jobs
        .report()
        .then((report) => report.kept - report.withoutId - report.undeletable);
    const totals = { tried: 0, deleted: 0, absent: 0, failed: 0 };
    const started = Date.now();
    /* oxlint-disable eslint/no-await-in-loop -- One sweep after another until nothing is left. */
    while (Date.now() - started < deadlineMs) {
      const swept = await jobs.sweep(AbortSignal.timeout(60_000));
      totals.tried += swept.tried;
      totals.deleted += swept.deleted;
      totals.absent += swept.absent;
      totals.failed += swept.failed;
      if ((await deletable()) === 0) break;
      await new Promise((resolve) => {
        setTimeout(resolve, 5_000);
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const after = await jobs.report();
    console.log(
      `sweeps: ${String(totals.tried)} tries, ${String(totals.deleted)} deleted and read back as gone, ${String(totals.absent)} already gone, ${String(totals.failed)} failed tries, in ${String(Math.round((Date.now() - started) / 1000))} s`
    );
    console.log("after:");
    for (const line of reportLines("elevenlabs", after, Date.now())) {
      console.log(`  ${line}`);
    }
    const checks = [
      {
        what: "the gates recorded what they made",
        ok: before.kept > 0,
        detail: `${String(before.kept)} recorded`,
      },
      {
        what: "every item with an id the API can delete is deleted and read back as gone",
        ok: after.kept === after.withoutId + after.undeletable,
        detail: `${String(after.kept - after.withoutId - after.undeletable)} deletable left`,
      },
      {
        what: "the report is at zero for speech, transcripts and isolations",
        ok:
          after.byKind.speech === 0 &&
          after.byKind.transcript === 0 &&
          after.byKind.isolation === 0,
        detail: `${String(after.byKind.speech)} speech, ${String(after.byKind.transcript)} transcripts, ${String(after.byKind.isolation)} isolations left`,
      },
      {
        what: "nothing the job deletes is left kept (sound and music are cleared by hand)",
        ok: after.byJob.kept === 0,
        detail: `${String(after.byJob.kept)} left; ${String(after.byHand.kept)} by hand`,
      },
    ];
    for (const check of checks) {
      console.log(
        `${check.ok ? "PASS" : "FAIL"}  ${check.what}  (${check.detail})`
      );
    }
    if (after.kept > 0) {
      console.log(
        `KEPT  ${String(after.kept)} item(s) the API cannot delete (${String(after.withoutId)} with no id, ${String(after.undeletable)} of an undeletable kind): only someone in the account can, by hand (${String(after.byHand.kept)} sound effects and songs).`
      );
    }
    if (checks.some((check) => !check.ok)) process.exitCode = 1;
  } finally {
    await record.close();
    console.log(liveBudget.summary());
  }
}

await main();
