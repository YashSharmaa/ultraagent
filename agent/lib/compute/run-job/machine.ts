/**
 * What `run_job` says to a job's machine and how it reads the answer: the command that starts a
 * job once, detached, in its own session and process group with its output in files; the one
 * that looks at its tails; and the one that stops its whole group. Reached only from its steps
 * (`steps.ts`), so nothing here is in the workflow's bundle.
 */
import { createHash } from "node:crypto";
import { runJobLimits } from "./limits";

export interface Started {
  readonly folder: string;
  readonly startedAt: number;
  readonly deadlineAt: number;
}

export interface Look {
  readonly state: "running" | "exited" | "vanished" | "stopped";
  readonly exitCode?: number | undefined;
  readonly out: string;
  readonly err: string;
  readonly outBytes: number;
  readonly errBytes: number;
  readonly elapsedMs: number;
  /**
   * How long since the job last wrote its output or its progress file, while it runs: whether it
   * is still making progress when its leg ends (XH2). Undefined when it has written nothing yet.
   */
  readonly quietMs?: number | undefined;
  /**
   * Why it was stopped by us, when it was: by this tool at a cancel or the deadline, or by the
   * long-job watch (HX166), which writes `changed` or `cancelled` in its folder's `why`.
   */
  readonly why?: "cancelled" | "deadline" | "changed" | undefined;
}

const outMarker = "@@run-job-out@@";
const errMarker = "@@run-job-err@@";
const sizeMarker = "@@run-job-size@@";

function shellQuoted(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** A job's folder, named from the call that started it, so a rerun of the step finds it again. */
export function jobFolder(callId: string) {
  return `.jobs/run-${createHash("sha256").update(callId).digest("hex").slice(0, 12)}`;
}

/**
 * Starts it once: a folder that already has a pid is a job this call started before. The job is
 * told its folder as `JOB_DIR`, where it writes its `progress` ("340/1000" or "42%") for the card
 * and reads a `change` sent while it runs, and `JOB_RESUMED=0`; a machine that picks it up again
 * starts it with `JOB_RESUMED=1` (HX165). One simple command goes to the background, so `$!` is
 * setsid's own id and so its new group's.
 */
export function startCommand(folder: string, workdir: string) {
  const dir = shellQuoted(folder);
  return [
    `mkdir -p ${dir} && cd ${shellQuoted(workdir)} &&`,
    `if [ ! -f ${dir}/pid ]; then`,
    `JOB_DIR=${dir} JOB_RESUMED=0 setsid bash -c ${shellQuoted(`bash ${folder}/command.sh > ${folder}/out 2> ${folder}/err; echo $? > ${folder}/exit.tmp && mv ${folder}/exit.tmp ${folder}/exit`)} > /dev/null 2>&1 < /dev/null &`,
    `echo $! > ${dir}/pid; fi; cat ${dir}/pid`,
  ].join(" ");
}

/** Whether it ended, and the tails of its output with their whole sizes. */
export function lookCommand(folder: string) {
  const dir = shellQuoted(folder);
  return [
    `if [ -f ${dir}/exit ]; then printf 'exit:%s\\n' "$(cat ${dir}/exit)";`,
    `elif kill -0 -- -"$(cat ${dir}/pid)" 2>/dev/null; then echo running; else echo vanished; fi;`,
    `printf 'why:%s\\n' "$(head -c 16 ${dir}/why 2>/dev/null | tr -dc 'a-z')";`,
    `latest="$(stat -c %Y ${dir}/out ${dir}/err ${dir}/progress 2>/dev/null | sort -n | tail -n 1)";`,
    `if [ -n "$latest" ]; then printf 'quiet:%s\\n' "$(( $(date +%s) - latest ))"; fi;`,
    `printf '%s\\n' ${shellQuoted(outMarker)}; tail -c ${String(runJobLimits.outTailBytes)} ${dir}/out 2>/dev/null;`,
    `printf '\\n%s\\n' ${shellQuoted(errMarker)}; tail -c ${String(runJobLimits.errTailBytes)} ${dir}/err 2>/dev/null;`,
    `printf '\\n%s\\n' ${shellQuoted(sizeMarker)}; wc -c < ${dir}/out 2>/dev/null; wc -c < ${dir}/err 2>/dev/null`,
  ].join(" ");
}

/** The whole group, gently and then not, so nothing it started keeps running. */
export function stopCommand(folder: string) {
  const dir = shellQuoted(folder);
  return `pid="$(cat ${dir}/pid)"; kill -TERM -- -"$pid" 2>/dev/null; sleep 2; kill -KILL -- -"$pid" 2>/dev/null; true`;
}

export function parseLook(stdout: string, elapsedMs: number): Look {
  const [head = "", rest = ""] = stdout.split(`${outMarker}\n`);
  const [out = "", afterOut = ""] = rest.split(`\n${errMarker}\n`);
  const [err = "", sizes = ""] = afterOut.split(`\n${sizeMarker}\n`);
  const [outBytes = 0, errBytes = 0] = sizes
    .trim()
    .split(/\s+/u)
    .map((size) => Number(size) || 0);
  const exit = /^exit:(-?\d+)$/mu.exec(head)?.[1];
  const quiet = /^quiet:(-?\d+)$/mu.exec(head)?.[1];
  // The watch stopped it, group and all, and said why in its folder (HX166).
  const why = /^why:(changed|cancelled)$/mu.exec(head)?.[1];
  const state =
    exit !== undefined
      ? "exited"
      : head.includes("running")
        ? "running"
        : "vanished";
  const common = {
    exitCode: exit === undefined ? undefined : Number(exit),
    out,
    err,
    outBytes,
    errBytes,
    elapsedMs,
    quietMs:
      quiet === undefined ? undefined : Math.max(0, Number(quiet) * 1000),
  };
  if (state !== "running" && (why === "changed" || why === "cancelled")) {
    return { state: "stopped", why, ...common };
  }
  return { state, ...common };
}
