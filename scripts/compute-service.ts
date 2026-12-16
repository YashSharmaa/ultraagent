/**
 * Runs a runner's machine service (decision HX30): `node_modules/.bin/tsx scripts/compute-service.ts`
 * on the runner itself, with the engine's socket in `COMPUTE_ENGINE_HOST`. It prints only that it
 * is listening. On SIGTERM it stops listening and leaves every machine as it is (HX33).
 *
 * `--supervise-every-ms <ms>` sets how often its dead-man round runs. A lane that starts a service
 * of its own on an engine others share (the local runner) sets it past its own run: each
 * service sees only its own use, and its round would end the others' machines as idle (XH10).
 */
import { startComputeService } from "@compose/compute-service";

const at = process.argv.indexOf("--supervise-every-ms");
const superviseEveryMs = at === -1 ? undefined : Number(process.argv[at + 1]);
if (
  superviseEveryMs !== undefined &&
  (!Number.isInteger(superviseEveryMs) || superviseEveryMs <= 0)
) {
  throw new Error("--supervise-every-ms takes a whole number of milliseconds.");
}
const { service, stop } = await startComputeService({ superviseEveryMs });
console.log(`compute service: listening on ${new URL(service.url).port}`);
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    void stop().finally(() => {
      process.exit(0);
    });
  });
}
