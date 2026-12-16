import { defineSchedule } from "eve/schedules";
import { db } from "@db";
import { deploymentFieldKeys } from "@db/sealing/cipher";
import { sealFieldsAtRest } from "@db/services/fields-at-rest";
import { logFailure } from "@agent/lib/messaging/trace";

/** When this process started. A rollout replaces every service within a minute or two. */
const startedAt = Date.now();
/** Until then a replica of the release before may still be running, and it reads no sealed value. */
const settleMs = 10 * 60_000;
/** Each run stops starting batches after this, so two runs never overlap. */
const runMs = 5 * 60_000;

/** One run of the pass, which never throws: a failure, or a value no key opens, is counted. */
async function sealOnce() {
  try {
    const passes = await sealFieldsAtRest(db, {
      keys: deploymentFieldKeys(),
      until: Date.now() + runMs,
    });
    const unreadable = passes.reduce((sum, pass) => sum + pass.unreadable, 0);
    if (unreadable > 0) {
      logFailure(
        "fields at rest",
        new Error(`${String(unreadable)} values open under no key.`)
      );
    }
  } catch (cause) {
    logFailure("fields at rest", cause);
  }
}

/**
 * What was kept before sealing began, sealed in place, and what a rotation left under the previous
 * key sealed again under the current one (decisions DAR5 to DAR8): every ten minutes on the one
 * scheduler, a batch at a time, from ten minutes after it starts. A finished pass finds nothing
 * again, so a run then is a handful of reads. A value under a key this deployment no longer has is
 * left as it is and counted, never written over.
 */
export default defineSchedule({
  cron: "*/10 * * * *",
  run({ waitUntil }) {
    if (Date.now() - startedAt < settleMs) return;
    waitUntil(sealOnce());
  },
});
