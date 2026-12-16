/**
 * Long jobs, watched from outside their machine (decisions HX165 and HX166), so a job that runs for
 * hours keeps its card moving, survives its machine, and can be stopped or changed while it runs.
 * A reference coding harness's background jobs are the reference: an id at once, output to files, a stop that ends the whole group, tail-only reads. What
 * it lacks, and this adds, is the push: nobody in a chat types `TaskOutput`.
 *
 * Every minute, on the reaper's lease, for each machine of a code job still open:
 *
 * - **a look**: one script lists `/workspace/.jobs/*` (what `run_job` starts there): running,
 *   ended with its code, or gone without one, and the last line of its `progress` file read as
 *   numbers only ("340/1000", "42%"); never a word it printed;
 * - **the card**: its step line moves with those numbers at least once a minute while it runs;
 * - **a change**: a change they sent after it started is written to the job's `change` file; a
 *   job that said it reads changes (a `reads-changes` file in its folder) carries on, and any other
 *   is stopped, group and all, with `why` saying so, so the change is taken in rather than lost;
 * - **a checkpoint**: at least every 10 minutes the machine's project is saved through the
 *   compare-and-swap as the job's own copy (`final: false`), so a lost machine costs at most that;
 * - **its record** in the person's `jobs/` place, with codes, numbers and times only.
 *
 * And when a machine of the same job starts from that copy, `resumeLostJobs` starts each job that
 * was running again in its own folder, with `JOB_RESUMED=1`, its output appended: a job's files are
 * the truth, so a job written to pick up from them goes on where it got to.
 */
import { z } from "zod";
import {
  progressStage,
  readProgress,
  workspaceLimits,
} from "@core/compute/workspace";
import type { JobProgress } from "@core/compute/workspace";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import {
  ProjectGenerationError,
  machineHome,
  machineJobsRoot,
  machineWorkspace,
} from "@core/ports/compute";
import type { ComputePort } from "@core/ports/compute";
import { db } from "@db";
import { touchProject } from "@db/services/compute-projects";
import {
  latestOwnCopyOf,
  machinesOfOpenCodeJobs,
  projectFacts,
  snapshotFacts,
} from "@db/services/workspace";
import { logFailure } from "@agent/lib/messaging/trace";
import { recordProjectSave } from "../snapshot";
import { runInMachine, shellWord } from "./exec";
import {
  isJobFolder,
  isLive,
  jobRecordKey,
  listJobRecords,
  readJobRecord,
  writeJobRecord,
} from "./records";
import type { JobRecord } from "./records";

// The machine's own mark of how it started ------------------------------------------------------

/** In the machine's home, which no project copy holds: one machine's fact, never carried on. */
const machineMarkPath = `${machineHome}/.oi-machine.json`;

const machineMarkSchema = z.object({
  /** restored: from its job's copy; empty: there was none; unrestored: there was, and it is not. */
  start: z.enum(["restored", "empty", "unrestored"]),
  generation: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
});
type MachineMark = z.infer<typeof machineMarkSchema>;

/**
 * Written once as a machine starts, from the claim's own answer (`MachineSandbox.start`): only a
 * machine that holds its job's copy, or one that had none to hold, may ever save over it.
 */
export async function markMachineStart(
  compute: Pick<ComputePort, "write">,
  machine: string,
  mark: Omit<MachineMark, "at">,
  ctl: Ctl,
  now = Date.now()
) {
  await compute.write(
    machine,
    [
      {
        path: machineMarkPath,
        content: new TextEncoder().encode(JSON.stringify({ ...mark, at: now })),
      },
    ],
    ctl
  );
}

async function readMachineMark(
  compute: Pick<ComputePort, "read">,
  machine: string,
  ctl: Ctl
) {
  const stream = await compute.read(machine, machineMarkPath, ctl);
  if (stream === null) return undefined;
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  try {
    return machineMarkSchema.safeParse(
      JSON.parse(Buffer.concat(parts).toString("utf8"))
    ).data;
  } catch {
    return undefined;
  }
}

// Saves -----------------------------------------------------------------------------------------

/**
 * A machine's save at the generation it is at. A save while its job ran moved it on, so a later
 * save (another checkpoint, or the one at its session's end) reads the generation the runner says
 * and saves at that: the machine is the same one, so only its own earlier saves can have moved it,
 * and the project's compare-and-swap still decides what the copy becomes.
 */
export async function saveProjectAtLatest(
  compute: Pick<ComputePort, "saveProject">,
  machine: string,
  expectGeneration: number,
  ctl: Ctl
) {
  try {
    return await compute.saveProject(machine, { expectGeneration }, ctl);
  } catch (cause) {
    if (!(cause instanceof ProjectGenerationError)) throw cause;
    return compute.saveProject(
      machine,
      { expectGeneration: cause.actual },
      ctl
    );
  }
}

export type CheckpointOutcome =
  | "saved"
  | "no_project"
  | "unmarked"
  | "unrestored"
  | "quarantined";

/**
 * The project of a running job, saved as the job's own copy (HX165). Only a machine whose start
 * left its mark is saved: one that should have started from its job's copy and did not is never
 * saved over it (HX62).
 */
export async function checkpointJob(input: {
  readonly compute: Pick<ComputePort, "read" | "saveProject">;
  readonly machine: string;
  readonly market: string;
  readonly taskId: string;
  readonly ctl: Ctl;
  readonly now?: number | undefined;
}): Promise<CheckpointOutcome> {
  const own = await latestOwnCopyOf(db, input.taskId);
  if (!own?.projectId) return "no_project";
  const project = await projectFacts(db, own.projectId);
  if (!project) return "no_project";
  if (project.quarantined) return "quarantined";
  const copy = own.resultSnapshotId ?? own.baseSnapshotId;
  // The mark is written by the start that also saves at the machine's latest generation at its
  // session's end: a machine with none is never saved while it runs, or its end's save would fail.
  const mark = await readMachineMark(input.compute, input.machine, input.ctl);
  if (mark === undefined) return "unmarked";
  if (mark.start === "unrestored") return "unrestored";
  const expected =
    copy === null ? 0 : ((await snapshotFacts(db, copy))?.generation ?? 0);
  const saved = await saveProjectAtLatest(
    input.compute,
    input.machine,
    expected,
    input.ctl
  );
  await recordProjectSave({
    job: {
      spec: {
        id: project.ref,
        generation: expected,
        sealTo: project.recipient,
      },
      projectId: project.id,
      baseSnapshotId: copy,
      baseSha256: undefined,
    },
    saved,
    restored: true,
    market: input.market,
    taskId: input.taskId,
    final: false,
    now: input.now,
  });
  return "saved";
}

// The look --------------------------------------------------------------------------------------

/** One job as the look saw it: our folder name, its state, and how far it said it got. */
export interface SeenJob {
  /** `.jobs/<name>`, under `/workspace`. */
  readonly folder: string;
  readonly state: "running" | "exited" | "vanished";
  readonly exitCode?: number | undefined;
  /** It keeps a `reads-changes` file: a change is handed to it, never a reason to stop it. */
  readonly readsChanges: boolean;
  readonly progress?: JobProgress | undefined;
}

/**
 * Every job folder `run_job` made, by name, with its state and the last line of its progress file
 * cut short: tabs, carriage returns and NULs are taken out, so one line is one job.
 */
export function jobsLookScript() {
  return [
    `cd ${machineJobsRoot} 2>/dev/null || exit 0;`,
    'for d in */; do d="${d%/}";',
    'case "$d" in ""|*[!a-z0-9-]*) continue;; esac;',
    '[ -f "$d/pid" ] || continue;',
    // Its exit, else whether its group is alive, else its exit again: a job writes its exit before
    // its group ends, so one that ends between the reads is read as ended, never as gone.
    'e="$d/exit"; if [ -f "$e" ]; then s="exit:$(head -c 12 "$e" | tr -dc \'0-9-\')";',
    'elif kill -0 -- "-$(head -c 12 "$d/pid" | tr -dc \'0-9\')" 2>/dev/null; then s=running;',
    'elif [ -f "$e" ]; then s="exit:$(head -c 12 "$e" | tr -dc \'0-9-\')"; else s=vanished; fi;',
    'c=0; [ -f "$d/reads-changes" ] && c=1;',
    'p="$(tail -n 1 "$d/progress" 2>/dev/null | head -c 120 | tr -d \'\\t\\r\\000\')";',
    'printf \'%s\\t%s\\t%s\\t%s\\n\' "$d" "$s" "$c" "$p";',
    "done",
  ].join(" ");
}

export function parseJobsLook(stdout: string): SeenJob[] {
  return stdout.split("\n").flatMap((line): SeenJob[] => {
    const [name = "", state = "", reads = "", progress = ""] = line.split("\t");
    const folder = `.jobs/${name}`;
    if (!isJobFolder(folder)) return [];
    const exit = /^exit:(-?\d{1,6})$/u.exec(state)?.[1];
    const seen =
      exit !== undefined
        ? ("exited" as const)
        : state === "running"
          ? ("running" as const)
          : state === "vanished"
            ? ("vanished" as const)
            : undefined;
    if (seen === undefined) return [];
    return [
      {
        folder,
        state: seen,
        exitCode: exit === undefined ? undefined : Number(exit),
        readsChanges: reads === "1",
        progress: readProgress(progress),
      },
    ];
  });
}

/** Stops a job's whole group, gently and then not, and says why in its folder. */
export function stopScript(folder: string, why: "changed" | "cancelled") {
  const dir = shellWord(`${machineWorkspace}/${folder}`);
  return [
    `d=${dir}; printf '%s' ${why} > "$d/why";`,
    'p="$(head -c 12 "$d/pid" 2>/dev/null | tr -dc \'0-9\')";',
    'if [ -n "$p" ]; then kill -TERM -- "-$p" 2>/dev/null; sleep 2; kill -KILL -- "-$p" 2>/dev/null; fi; true',
  ].join(" ");
}

/**
 * Starts a job that was running when its machine's copy was taken, as `run_job` started it: in its
 * own session and group, its output appended to what it printed before, its exit written last.
 * Exit 3: nothing to pick up (it ended, or it has no command). Prints the new group's id.
 */
export function resumeScript(folder: string) {
  const dir = shellWord(`${machineWorkspace}/${folder}`);
  return [
    `d=${dir}; [ -f "$d/command.sh" ] && [ ! -f "$d/exit" ] || exit 3;`,
    'p="$(head -c 12 "$d/pid" 2>/dev/null | tr -dc \'0-9\')";',
    'if [ -n "$p" ] && kill -0 -- "-$p" 2>/dev/null; then echo "$p"; exit 0; fi;',
    `cd ${machineWorkspace} || exit 3;`,
    // A simple command sent to the background, so `$!` is setsid's own id and so its new group's;
    // a list sent there would be a subshell's, whose group is this script's.
    `JOB_DIR="$d" JOB_RESUMED=1 setsid bash -c 'bash "$JOB_DIR/command.sh" >> "$JOB_DIR/out" 2>> "$JOB_DIR/err"; echo $? > "$JOB_DIR/exit.tmp" && mv "$JOB_DIR/exit.tmp" "$JOB_DIR/exit"' > /dev/null 2>&1 < /dev/null &`,
    'echo $! > "$d/pid"; cat "$d/pid"',
  ].join(" ");
}

// Records ---------------------------------------------------------------------------------------

const sameProgress = (
  left: JobProgress | undefined,
  right: JobProgress | undefined
) =>
  left?.done === right?.done &&
  left?.total === right?.total &&
  left?.percent === right?.percent;

/** What a look makes of a job's record. Pure. */
export function nextRecord(input: {
  readonly before: JobRecord | undefined;
  readonly seen: SeenJob;
  readonly taskId: string;
  readonly rootId: string;
  readonly changes: number;
  readonly now: number;
}): JobRecord {
  const { before, seen, now } = input;
  const ended =
    seen.state === "exited"
      ? seen.exitCode === 0
        ? ("done" as const)
        : ("failed" as const)
      : seen.state === "vanished"
        ? ("lost" as const)
        : undefined;
  // A job we stopped keeps why it stopped, whatever its group said on the way out.
  const kept =
    before?.state === "changed" || before?.state === "stopped"
      ? before.state
      : undefined;
  const state = kept ?? ended ?? "running";
  const progress = seen.progress ?? before?.progress;
  const moved =
    before === undefined ||
    before.state !== state ||
    !sameProgress(before.progress, progress);
  return {
    v: 1,
    taskId: input.taskId,
    rootId: input.rootId,
    folder: seen.folder,
    state,
    startedAt: before?.startedAt ?? now,
    updatedAt: before === undefined || moved ? now : before.updatedAt,
    endedAt: state === "running" ? undefined : (before?.endedAt ?? now),
    exitCode: seen.exitCode ?? before?.exitCode,
    progress,
    placedAt: before?.placedAt,
    checkpointAt: before?.checkpointAt,
    // A job first seen takes the changes it was started with as already its own.
    changesSeen: before?.changesSeen ?? input.changes,
    resumes: before?.resumes ?? 0,
  };
}

/** Whether a running job's card moves on this look: new numbers, or a minute since it last did. */
function placeDue(
  record: JobRecord,
  before: JobRecord | undefined,
  now: number
) {
  return (
    record.state === "running" &&
    (!sameProgress(before?.progress, record.progress) ||
      now - (record.placedAt ?? 0) >= workspaceLimits.progressEveryMs - 5000)
  );
}

// The watch ---------------------------------------------------------------------------------------

/** Puts a job's step line on its card, in our own fixed words (`placeJobStep`). */
export type PlaceJobStep = (taskId: string, line: string) => Promise<void>;

/** What the watch reaches in each market: its runner, through the gate, and its bucket. */
export interface WatchReach {
  computeFor(
    market: string
  ):
    | Pick<ComputePort, "find" | "exec" | "read" | "write" | "saveProject">
    | undefined;
  storeFor(market: string): Pick<BlobPort, "get" | "put" | "list">;
}

/**
 * One pass over every machine of an open code job. Each machine is its own: one that cannot be
 * reached costs only its own look. Counts what it did, and nothing about anyone.
 */
export async function watchLongJobs(input: {
  readonly now: number;
  readonly reach: WatchReach;
  /** A job's step line on its card, in our own fixed words (`placeJobStep`). */
  readonly place: PlaceJobStep;
  readonly limit?: number | undefined;
}) {
  const { now } = input;
  const machines = await machinesOfOpenCodeJobs(db, {
    limit: input.limit ?? 100,
  });
  const counts = { looked: 0, jobs: 0, placed: 0, checkpoints: 0, changed: 0 };
  /* oxlint-disable eslint/no-await-in-loop -- One machine at a time, so a runner is never flooded. */
  for (const machine of machines) {
    const compute = input.reach.computeFor(machine.market);
    if (!compute) continue;
    const ctl: Ctl = {
      market: machine.market,
      signal: AbortSignal.timeout(30_000),
    };
    try {
      // Only a look: a machine that is gone is never made or woken here.
      const found = await compute.find(machine.name, ctl);
      if (!found) continue;
      // A project an open job works in is in use: it is never past its days while the job runs.
      if (machine.projectId !== null) {
        await touchProject(db, { projectId: machine.projectId, at: now });
      }
      const look = await runInMachine(
        compute,
        found.id,
        jobsLookScript(),
        ctl,
        {
          timeoutMs: 20_000,
          keepBytes: 64 * 1024,
        }
      );
      counts.looked += 1;
      const seen = parseJobsLook(look.stdout);
      const store = input.reach.storeFor(machine.market);
      let running = false;
      let lastSaved = machine.claimedAt.getTime();
      const written: { key: string; record: JobRecord }[] = [];
      for (const job of seen) {
        counts.jobs += 1;
        const key = jobRecordKey({
          conversationId: machine.conversationId,
          taskId: machine.taskId,
          folder: job.folder,
        });
        const before = await readJobRecord(store, key, ctl);
        let record = nextRecord({
          before,
          seen: job,
          taskId: machine.taskId,
          rootId: machine.rootId,
          changes: machine.changes.length,
          now,
        });
        if (
          record.state === "running" &&
          machine.changes.length > record.changesSeen
        ) {
          // Their own words, into their own machine: the job's folder is the only place it reads.
          await compute.write(
            found.id,
            [
              {
                path: `${machineWorkspace}/${job.folder}/change`,
                content: new TextEncoder().encode(
                  `${machine.changes.join("\n")}\n`
                ),
              },
            ],
            ctl
          );
          if (!job.readsChanges) {
            await runInMachine(
              compute,
              found.id,
              stopScript(job.folder, "changed"),
              ctl,
              {
                timeoutMs: 15_000,
              }
            );
            record = {
              ...record,
              state: "changed",
              endedAt: now,
              updatedAt: now,
            };
            counts.changed += 1;
          }
          record = { ...record, changesSeen: machine.changes.length };
        }
        if (placeDue(record, before, now)) {
          await input.place(machine.taskId, progressStage(record.progress));
          record = { ...record, placedAt: now };
          counts.placed += 1;
        }
        if (record.state === "running") running = true;
        lastSaved = Math.max(lastSaved, record.checkpointAt ?? 0);
        written.push({ key, record });
      }
      if (running && now - lastSaved >= workspaceLimits.checkpointEveryMs) {
        const outcome = await checkpointJob({
          compute,
          machine: found.id,
          market: machine.market,
          taskId: machine.taskId,
          // A save freezes and copies the whole workspace, which takes longer than a look.
          ctl: {
            market: machine.market,
            signal: AbortSignal.timeout(10 * 60_000),
          },
          now,
        }).catch((cause: unknown) => {
          logFailure("long job checkpoint", cause);
          return undefined;
        });
        if (outcome === "saved") {
          counts.checkpoints += 1;
          for (const item of written) {
            if (item.record.state === "running") {
              item.record = { ...item.record, checkpointAt: now };
            }
          }
        }
      }
      for (const item of written) {
        await writeJobRecord(store, item.key, item.record, ctl);
      }
    } catch (cause) {
      logFailure("long job watch", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return counts;
}

/**
 * A machine that took the place of a lost one starts again every long job of its own task that was
 * running when its copy was taken (S17): in its own folder, as it was started, with `JOB_RESUMED=1`.
 * Only this task's records are read, so a job of another task in the same project never runs here.
 * Says how many it picked up; never throws.
 */
export async function resumeLostJobs(input: {
  readonly compute: Pick<ComputePort, "exec">;
  readonly machine: string;
  readonly store: Pick<BlobPort, "get" | "put" | "list">;
  readonly conversationId: string;
  readonly taskId: string;
  readonly ctl: Ctl;
  readonly place?: PlaceJobStep | undefined;
  readonly now?: number | undefined;
}) {
  const now = input.now ?? Date.now();
  let resumed = 0;
  try {
    const records = (
      await listJobRecords(input.store, input.conversationId, input.ctl)
    ).filter(
      ({ record }) => record.taskId === input.taskId && isLive(record.state)
    );
    /* oxlint-disable eslint/no-await-in-loop -- One job at a time, in its own folder. */
    for (const { key, record } of records) {
      const ran = await runInMachine(
        input.compute,
        input.machine,
        resumeScript(record.folder),
        input.ctl,
        { timeoutMs: 20_000 }
      );
      if (ran.exitCode !== 0) continue;
      await writeJobRecord(
        input.store,
        key,
        {
          ...record,
          state: "running",
          endedAt: undefined,
          updatedAt: now,
          resumes: record.resumes + 1,
        },
        input.ctl
      );
      resumed += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    if (resumed > 0) {
      await input.place?.(
        input.taskId,
        "Picked up where it got to: its machine had stopped."
      );
    }
  } catch (cause) {
    logFailure("long job resume", cause);
  }
  return resumed;
}
