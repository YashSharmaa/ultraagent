/**
 * The compute port: a Linux machine per code job, on a runner in the cell, reached only through
 * the gate (decisions AD1, AD9, AD11, HX30 to HX39). The code agent's `MachineSandbox` is its only
 * caller in v1, and every other agent keeps the blob store's sandbox, which has no shell (HX1).
 *
 * What holds whoever implements it:
 * - **gVisor is the first boundary, checked inside each machine** (HX2, HX31). A backend says which
 *   boundary it put there only after it saw it from inside, never from what it asked for.
 * - **No network** (HX23). `deny-all` is the only egress v1 enforces, as a fact of the machine's own
 *   network namespace, and a backend refuses any egress it cannot enforce instead of weakening it.
 * - **No secret enters a machine** (HX6). Its environment is a closed list of names (`machineEnvNames`).
 * - **Caps hold at every status**, `internal` included (HX21): cpus, memory, disk, processes, wall
 *   time, idle time and output, and a machine ends by itself at its deadline whatever else happens.
 * - **Single claim** (HX22): a machine belongs to one session's name, and is never handed to another.
 * - **Files are the truth** (SR14): the kernel and anything in `/tmp` die with the machine, and
 *   anything over about 30 seconds runs as a detached job whose files a rerun picks up.
 *
 * Nothing here names a vendor, and no path, command or file name ever leaves it in a label.
 */
import { z } from "zod";
import { PortError } from "./common";
import type { Ctl } from "./common";

// The machine's own layout -----------------------------------------------------------------

/** Where commands start, relative paths resolve, and the project lives. Kept between machines. */
export const machineWorkspace = "/workspace";
/** The machine user's home: skills and caches. Never part of the project, and gone with the machine. */
export const machineHome = "/home/sandbox";
/** Scratch, in memory: gone with the machine, and never in a snapshot (HX22). */
export const machineScratch = "/tmp";
/** Where a detached job keeps its files, inside the project so a rerun finds them (SR14). */
export const machineJobsRoot = `${machineWorkspace}/.jobs`;
/** The machine's own user and group. An image (HX-C) owns its workspace and home as this. */
export const machineUser = { uid: 1000, gid: 1000 } as const;

// Names, templates and paths -----------------------------------------------------------------

/** A machine's name: a keyed hash of the session that owns it, never the session id itself. */
const machineNamePattern = /^[0-9a-f]{32}$/u;

export function isMachineName(name: string) {
  return machineNamePattern.test(name);
}

/**
 * A template is one OCI image pinned by digest, so every machine of a release runs the same bytes:
 * `registry/repo@sha256:<64 hex>`, or a local image id `sha256:<64 hex>`. A tag alone is refused.
 */
const templatePattern =
  /^(?:[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[0-9]{1,5})?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?@)?sha256:[0-9a-f]{64}$/u;

export function isPinnedTemplate(template: string) {
  return template.length <= 512 && templatePattern.test(template);
}

/** A path inside a machine: absolute, at most 4,096 bytes, and no NUL. */
export const machinePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => path.startsWith("/") && !path.includes("\0"), {
    message: "A machine path is absolute and has no NUL.",
  });

/**
 * The only variables a machine's environment may hold, set by us or asked for by a caller. A name
 * not here is refused, so no key, token or password can ride in on an environment (HX6). The thread
 * counts are set by the backend from the CPU quota (SR4) and cannot be asked for.
 */
export const machineEnvNames = [
  "AI_AGENT",
  "LANG",
  "LC_ALL",
  "TZ",
  "PYTHONUNBUFFERED",
  "PYTHONDONTWRITEBYTECODE",
  "MPLBACKEND",
  "NO_COLOR",
  "TERM",
] as const;

const machineEnvNameSet: ReadonlySet<string> = new Set(machineEnvNames);

const machineEnvSchema = z
  .record(z.string(), z.string().max(4096))
  .refine(
    (env) => Object.keys(env).every((name) => machineEnvNameSet.has(name)),
    { message: "A machine takes only the variables on its closed list." }
  )
  .refine((env) => Object.values(env).every((value) => !value.includes("\0")), {
    message: "A variable has no NUL.",
  });

/**
 * What a command's environment may add for one call. Eve passes per-call variables on a spawn, so
 * these are names a tool sets for itself, still never a secret: a name that reads like one is
 * refused before it reaches a runner, and the runner refuses it again.
 */
const callEnvNamePattern = /^[A-Z_][A-Z0-9_]{0,63}$/u;
const secretLikeName = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE|SESSION/u;

export const callEnvSchema = z
  .record(z.string(), z.string().max(8192))
  .refine((env) => Object.keys(env).length <= 64, {
    message: "At most 64 variables a call.",
  })
  .refine(
    (env) =>
      Object.keys(env).every(
        (name) => callEnvNamePattern.test(name) && !secretLikeName.test(name)
      ),
    { message: "A call's variable names are plain, and never a secret's." }
  )
  .refine((env) => Object.values(env).every((value) => !value.includes("\0")), {
    message: "A variable has no NUL.",
  });

/** Thread counts from the CPU quota, so a library does not start threads for CPUs it cannot use (SR4). */
export function threadVariablesFor(cpus: number) {
  const threads = String(Math.max(1, Math.floor(cpus)));
  return {
    OMP_NUM_THREADS: threads,
    OPENBLAS_NUM_THREADS: threads,
    MKL_NUM_THREADS: threads,
    NUMEXPR_MAX_THREADS: threads,
    POLARS_MAX_THREADS: threads,
    // DuckDB reads no variable of its own, so the image's start-up file sets it from this one.
    DUCKDB_THREADS: threads,
  };
}

// The spec ------------------------------------------------------------------------------------

/**
 * Every cap a machine runs under. All of them hold at every status, `internal` included (HX21):
 * they protect the runner and the machines beside it. `decideMachine` (HX-D) picks them per market,
 * plan and kind; a backend refuses any above what it can hold.
 */
export const machineLimitsSchema = z.strictObject({
  /** CPUs, fractions allowed. */
  cpus: z.number().min(0.25).max(16),
  memoryMb: z.number().int().min(128).max(65_536),
  /** Everything the machine may write to disk: its workspace and its home together. */
  diskMb: z.number().int().min(64).max(102_400),
  /** Processes and threads at once. A fork loop stops here. */
  pids: z.number().int().min(16).max(4096),
  /** The machine's whole life from its claim. It ends by itself then, whatever else happens. */
  wallMs: z
    .number()
    .int()
    .min(10_000)
    .max(24 * 60 * 60 * 1000),
  /** No call for this long and the runner stops it, keeping its files until its wall time. */
  idleMs: z
    .number()
    .int()
    .min(10_000)
    .max(24 * 60 * 60 * 1000),
  /** What one command may relay of stdout and stderr together. The tail past it is still kept. */
  outputBytes: z
    .number()
    .int()
    .min(64 * 1024)
    .max(256 * 1024 * 1024),
});
export type MachineLimits = z.infer<typeof machineLimitsSchema>;

/**
 * What a machine at `internal` gets until `decideMachine` (HX-D) says otherwise: one CPU
 * and 2 GiB, the size the cost model prices, two hours of wall
 * time, and ten minutes idle.
 */
export const defaultMachineLimits = {
  cpus: 1,
  memoryMb: 2048,
  diskMb: 2048,
  pids: 256,
  wallMs: 2 * 60 * 60 * 1000,
  idleMs: 10 * 60 * 1000,
  outputBytes: 16 * 1024 * 1024,
} as const satisfies MachineLimits;

/**
 * Where a machine may reach. `deny-all` is the default and the only thing v1 enforces. The
 * founder-only presets (HX15) are named here so a spec can carry them, and a backend that cannot
 * enforce them refuses the spec rather than open anything.
 */
export const machineEgressSchema = z.union([
  z.literal("deny-all"),
  z.strictObject({
    presets: z.array(z.enum(["packages", "git"])).max(2),
    hosts: z.array(z.string().min(1).max(253)).max(20),
  }),
]);
export type MachineEgress = z.infer<typeof machineEgressSchema>;

/**
 * The project a machine starts from: a conversation's files, kept 7 days after their last use as a
 * sealed copy in the cell's bucket (HX24). The policy (when, which key, the generation and its
 * compare-and-swap) is the app's (HX-D); the bytes move on the runner (SR9).
 */
export const machineProjectSchema = z.strictObject({
  /** A keyed id, never a conversation id. */
  id: z.string().regex(/^[0-9a-f]{32}$/u),
  /** The generation the workspace starts from. 0 is a new project, with nothing to put back. */
  generation: z.number().int().min(0),
  /** The sealed copy to put back, by the name the store gave it. Absent for a new project. */
  snapshot: z.string().min(1).max(512).optional(),
  /** That copy's SHA-256 as the app recorded it, so a byte that changed in the store is refused. */
  snapshotSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  /** Whom a new copy is sealed to: the project's public key. Never a secret. */
  sealTo: z.string().min(1).max(512),
  /**
   * What opens `snapshot`, for this one restore. It is held in memory while the copy is opened,
   * never written, labelled or logged, and gone when the claim answers.
   */
  openWith: z.string().min(1).max(512).optional(),
});
export type MachineProject = z.infer<typeof machineProjectSchema>;

/**
 * Where a claim stands in a full runner's line (F75, SR17): work someone is waiting on goes ahead
 * of work a schedule started, such as a recipe's Monday 9:00 run, which waits behind every
 * interactive claim. Left out, a claim is interactive, so a service from before ranks reads every
 * claim as it did.
 */
export const machineRanks = ["interactive", "scheduled"] as const;
export type MachineRank = (typeof machineRanks)[number];

export const machineSpecSchema = z.strictObject({
  /** The create-if-absent key: a keyed hash of the owning session. */
  name: z.string().regex(machineNamePattern),
  template: z.string().refine(isPinnedTemplate, {
    message: "A template is an image pinned by digest.",
  }),
  egress: machineEgressSchema.default("deny-all"),
  limits: machineLimitsSchema,
  project: machineProjectSchema.optional(),
  env: machineEnvSchema.default({}),
  rank: z.enum(machineRanks).optional(),
});
export type MachineSpec = z.infer<typeof machineSpecSchema>;
export type MachineSpecInput = z.input<typeof machineSpecSchema>;

// What comes back -----------------------------------------------------------------------------

export const machineStates = ["running", "paused", "stopped"] as const;
export type MachineState = (typeof machineStates)[number];

/** Why a runner ended a machine itself. A code from this list only, never a message. */
export const machineEndings = [
  // Its wall time: its own first process ends it, with nobody needing to be there.
  "deadline",
  // No call for its idle time: stopped, its files kept until the deadline.
  "idle",
  // Its owner is gone: a container the runner cannot place, or one past its deadline.
  "orphan",
  // The kernel ended it for memory.
  "oom",
  // It wrote past its disk cap.
  "disk",
  // A gVisor check inside it failed, so nothing ever ran there.
  "boundary",
  // Someone destroyed it: its session ended, a cancel, a forget, or the reaper.
  "destroyed",
] as const;
export type MachineEnding = (typeof machineEndings)[number];

export interface Machine {
  /** The backend's handle. The gate prefixes the adapter, so a forged id reaches nothing. */
  readonly id: string;
  readonly name: string;
  readonly state: MachineState;
  /** Epoch ms. */
  readonly createdAt: number;
  /** Epoch ms. It ends by itself then. */
  readonly deadlineAt: number;
  /** This call made it. */
  readonly fresh: boolean;
  /** The boundary seen from inside the machine. v1 has no other. */
  readonly boundary: "gvisor";
  readonly egress: "deny-all";
  readonly limits: MachineLimits;
  /** How long this claim waited for a slot. 0 when one was free. */
  readonly queuedMs: number;
  /** The project it started from, and whether its copy was put back or it started empty. */
  readonly project?:
    | {
        readonly id: string;
        readonly generation: number;
        readonly restored: boolean;
        /** How long putting the copy back took, when this claim did. */
        readonly restoreMs?: number | undefined;
      }
    | undefined;
}

/** One machine as a listing shows it, for the reaper's reconciliation: names and times only. */
export interface MachineSummary {
  readonly id: string;
  readonly name: string;
  readonly state: MachineState;
  readonly createdAt: number;
  readonly deadlineAt: number;
  /** The last call that reached it, as this runner saw it. */
  readonly lastUsedAt: number;
  readonly project?: string | undefined;
}

/** What a backend can promise before anyone asks it for a machine. */
export interface ComputeCapabilities {
  readonly boundary: "gvisor";
  readonly egress: readonly "deny-all"[];
  /** The most one machine may have here. */
  readonly maxLimits: MachineLimits;
  /** `kernel`: a quota the kernel holds. `supervised`: measured and ended past it, so a burst can overrun briefly. */
  readonly diskQuota: "kernel" | "supervised";
  /** Whether a project's copy can be put back and saved here. */
  readonly projects: boolean;
  /** The runner's node type, for `decideMachine` (HX-D): `gp-8-32`, `mo-8-64` or `dev-vm`. */
  readonly node?: string | undefined;
}

/** Counts for the sampler, and nothing about whose. */
export interface ComputeHealth {
  readonly machines: Readonly<Record<MachineState, number>>;
  readonly slots: { readonly total: number; readonly free: number };
  readonly queued: number;
  /** Machines this runner ended itself, by why, since it started. */
  readonly ended: Readonly<Record<MachineEnding, number>>;
  /**
   * True while it refuses new machines because its disk measurement failed twice in a row after it
   * had answered (`disk_unmeasured`, cold audit 147), for AL10 to page on (B2V22). Absent from a
   * runner older than B2V22, which is read as not known: nothing is written and nothing pages.
   */
  readonly diskUnmeasured?: boolean | undefined;
}

// Commands -----------------------------------------------------------------------------------

export const execRequestSchema = z.strictObject({
  /** A `bash -lc` script, as eve's `spawn` gives it. */
  command: z
    .string()
    .min(1)
    .max(128 * 1024),
  workingDirectory: machinePathSchema,
  env: callEnvSchema.default({}),
  /** Killed past this, process tree and all. At most the machine's own deadline. */
  timeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(24 * 60 * 60 * 1000)
    .optional(),
  /** Everything the command reads on stdin, closed after. Absent, it reads nothing. */
  stdin: z.instanceof(Uint8Array).optional(),
});
export type ExecRequest = z.infer<typeof execRequestSchema>;
export type ExecRequestInput = z.input<typeof execRequestSchema>;

/** How a command ended, from a closed list: never anything the person's own code said. */
export const execOutcomes = [
  "ok",
  "exit_nonzero",
  "timeout",
  "killed",
  "oom",
] as const;
export type ExecOutcome = (typeof execOutcomes)[number];

export interface ExecResult {
  readonly exitCode: number;
  readonly outcome: ExecOutcome;
  readonly durationMs: number;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  /** Bytes past the output cap that were not relayed. The last of each stream still was. */
  readonly droppedBytes: number;
}

/**
 * A stream of bytes filled as they arrive and read once, losing nothing: a command's stdout or
 * stderr between the wire and whoever reads it. Ending it with an error makes the reader throw.
 */
export class ByteQueue implements AsyncIterable<Uint8Array> {
  readonly #items: Uint8Array[] = [];
  #waiting:
    | {
        readonly resolve: (value: IteratorResult<Uint8Array>) => void;
        readonly reject: (cause: Error) => void;
      }
    | undefined;
  #ended = false;
  #error: Error | undefined;

  push(bytes: Uint8Array) {
    if (this.#ended) return;
    const waiting = this.#waiting;
    if (waiting) {
      this.#waiting = undefined;
      waiting.resolve({ value: bytes, done: false });
    } else {
      this.#items.push(bytes);
    }
  }

  end(cause?: Error) {
    if (this.#ended) return;
    this.#ended = true;
    this.#error = cause;
    const waiting = this.#waiting;
    this.#waiting = undefined;
    if (!waiting) return;
    if (cause) waiting.reject(cause);
    else waiting.resolve({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    return {
      next: () => {
        const item = this.#items.shift();
        if (item) return Promise.resolve({ value: item, done: false });
        if (this.#ended) {
          return this.#error
            ? Promise.reject(this.#error)
            : Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve, reject) => {
          this.#waiting = { resolve, reject };
        });
      },
    };
  }
}

/** One command, running. Read both streams: the runner holds what is not read yet. */
export interface ExecProcess {
  readonly id: string;
  readonly stdout: AsyncIterable<Uint8Array>;
  readonly stderr: AsyncIterable<Uint8Array>;
  wait(): Promise<ExecResult>;
  /** Kills its whole process tree. Fine when it has already ended. */
  kill(): Promise<void>;
}

// Files --------------------------------------------------------------------------------------

export interface MachineFile {
  readonly path: string;
  readonly content: Uint8Array;
}

export interface RemoveOptions {
  readonly force?: boolean | undefined;
  readonly recursive?: boolean | undefined;
}

// Detached jobs (SR14) -----------------------------------------------------------------------

export const jobIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u);

export const jobRequestSchema = z.strictObject({
  /**
   * From the tool call's id, so a step run again finds the job it started instead of starting it
   * twice (eve's durability: a call whose start was not saved yet can run again).
   */
  id: jobIdSchema,
  command: z
    .string()
    .min(1)
    .max(128 * 1024),
  workingDirectory: machinePathSchema,
  env: callEnvSchema.default({}),
  /** Killed past this. At most the machine's own deadline. */
  timeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(24 * 60 * 60 * 1000)
    .optional(),
});
export type JobRequest = z.infer<typeof jobRequestSchema>;
export type JobRequestInput = z.input<typeof jobRequestSchema>;

export const jobStates = ["running", "exited", "killed", "lost"] as const;
export type JobStateName = (typeof jobStates)[number];

export interface JobState {
  readonly id: string;
  /** `lost`: it was running when its machine ended, so only its files tell how far it got. */
  readonly state: JobStateName;
  readonly exitCode?: number | undefined;
  readonly startedAt?: number | undefined;
  readonly endedAt?: number | undefined;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  /** The end of each stream, a few KiB at most, as text. Untrusted, like anything code printed. */
  readonly stdoutTail: string;
  readonly stderrTail: string;
  /** The last line the job wrote to its `progress` file, if it keeps one. */
  readonly progress?: string | undefined;
  /** Its folder: `stdout`, `stderr`, `progress`, and `exit` once it ends. */
  readonly directory: string;
}

/** A job's folder, the same on every backend. */
export function jobDirectoryOf(id: string) {
  return `${machineJobsRoot}/${jobIdSchema.parse(id)}`;
}

// Projects -----------------------------------------------------------------------------------

export interface SavedProject {
  /** The generation this copy is. The app's compare-and-swap decides whether it is the project's. */
  readonly generation: number;
  /** The name the store gave the sealed copy. */
  readonly snapshot: string;
  readonly bytes: number;
  /** The sealed copy's SHA-256, for the app to record and check on the next restore. */
  readonly sha256?: string | undefined;
}

/**
 * Where a runner's service keeps projects (SR9, HX24): it seals a plain tar of a workspace to the
 * project's public key in the portable format and stores it in the cell's bucket, and opens one
 * again with the key the app hands over for that one restore. The format, the sealing and the
 * bucket are HX-D's (`core/compute/project-format.ts`); the bytes never pass through an agent.
 * A runner without one refuses every project, so nothing is ever kept unsealed.
 */
export interface ProjectVault {
  /** A plain tar of the workspace, names relative to it, from the sealed copy `snapshot`. */
  open(input: {
    readonly project: string;
    readonly snapshot: string;
    readonly openWith: string;
    readonly signal: AbortSignal;
    /** The SHA-256 the app recorded for it: a copy that does not match is refused. */
    readonly sha256?: string | undefined;
  }): Promise<AsyncIterable<Uint8Array>>;
  /** Seals a plain tar to `sealTo`, stores it, and says what the store named it. */
  seal(input: {
    readonly project: string;
    readonly generation: number;
    readonly sealTo: string;
    readonly tar: AsyncIterable<Uint8Array>;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly snapshot: string;
    readonly bytes: number;
    readonly sha256?: string | undefined;
  }>;
}

// Errors -------------------------------------------------------------------------------------

/** The machine is not there any more. A new one starts from the project's last saved copy. */
export class MachineGoneError extends PortError {
  readonly ending: MachineEnding | undefined;

  constructor(ending?: MachineEnding) {
    super("compute.gone", "That machine is gone.");
    this.name = "MachineGoneError";
    this.ending = ending;
  }
}

/**
 * Every slot on the runner is taken, so this claim waits its turn rather than being refused (SR2).
 * Asked again with the same name, it keeps its place.
 */
export class MachineQueuedError extends PortError {
  readonly position: number;
  readonly waitedMs: number;

  constructor(position: number, waitedMs: number) {
    super(
      "compute.queued",
      `Every machine is busy: this one is number ${String(position)} in line.`
    );
    this.name = "MachineQueuedError";
    this.position = position;
    this.waitedMs = waitedMs;
  }
}

/** Why a backend will not make this machine. The reason is a code, never a caller's value. */
export const machineRefusals = [
  "egress_unenforceable",
  "limits_too_high",
  "template_unpinned",
  "env_refused",
  "misplaced",
  "draining",
  "spec_invalid",
  // The runner's disk measurement failed twice in a row after it had worked, so a new machine's
  // disk cap could not be held; claims wait for the next measurement that answers (cold audit 147).
  "disk_unmeasured",
] as const;
export type MachineRefusal = (typeof machineRefusals)[number];

export class MachineRefusedError extends PortError {
  readonly refusal: MachineRefusal;

  constructor(refusal: MachineRefusal) {
    super("compute.refused", `That machine was refused: ${refusal}.`);
    this.name = "MachineRefusedError";
    this.refusal = refusal;
  }
}

/** gVisor was not seen from inside the machine, so it was destroyed before anything ran (HX31). */
export class BoundaryMissingError extends PortError {
  constructor() {
    super(
      "compute.boundary_missing",
      "The machine did not run under gVisor, so it was destroyed and nothing ran."
    );
    this.name = "BoundaryMissingError";
  }
}

/** The runner holds no image with that digest. A runner never pulls one at run time. */
export class TemplateMissingError extends PortError {
  constructor() {
    super("compute.template_missing", "The runner has no such template.");
    this.name = "TemplateMissingError";
  }
}

/** A saved copy was asked for on a generation the machine did not start from. */
export class ProjectGenerationError extends PortError {
  readonly expected: number;
  readonly actual: number;

  constructor(expected: number, actual: number) {
    super(
      "compute.project_generation",
      `The project is at generation ${String(actual)}, not ${String(expected)}.`
    );
    this.name = "ProjectGenerationError";
    this.expected = expected;
    this.actual = actual;
  }
}

/** A project could not be put back or saved here: no store, no copy, or it would not open. */
export class ProjectUnavailableError extends PortError {
  readonly why: "no_store" | "no_copy" | "unopened" | "no_project";

  constructor(why: ProjectUnavailableError["why"]) {
    super("compute.project_unavailable", `The project is unavailable: ${why}.`);
    this.name = "ProjectUnavailableError";
    this.why = why;
  }
}

/** A file over what one call carries. */
export class MachineFileTooLargeError extends PortError {
  constructor() {
    super(
      "compute.file_too_large",
      "That file is too large to move in one call."
    );
    this.name = "MachineFileTooLargeError";
  }
}

/** The runner did not answer. Another runner can take a new machine; an existing one is where it is. */
export class ComputeUnreachableError extends PortError {
  constructor(cause?: unknown) {
    super("compute.unreachable", "The machine runner did not answer.", {
      retryable: true,
      cause,
    });
    this.name = "ComputeUnreachableError";
  }
}

// The port -----------------------------------------------------------------------------------

/**
 * Every method takes the machine's id from `ensure` or `find`. Each is safe to call again: eve runs
 * an interrupted step again, so a claim, a write, a kill and a job's start all land once.
 */
export interface ComputePort {
  capabilities(ctl: Ctl): Promise<ComputeCapabilities>;
  /**
   * The machine named `spec.name`, made if there is none: an atomic create-if-absent, so racing
   * claims from any process get the same machine, and one that exists comes back unchanged with
   * `fresh: false`. Waits for a slot, then throws `MachineQueuedError` with its place.
   */
  ensure(spec: MachineSpec, ctl: Ctl): Promise<Machine>;
  /** The machine with this name, or undefined. Never makes or wakes one. */
  find(name: string, ctl: Ctl): Promise<Machine | undefined>;
  exec(machine: string, request: ExecRequest, ctl: Ctl): Promise<ExecProcess>;
  /** A file's bytes as they come, or null only when there is no such path. A folder rejects. */
  read(
    machine: string,
    path: string,
    ctl: Ctl
  ): Promise<AsyncIterable<Uint8Array> | null>;
  /** Makes missing parent folders and overwrites. The only write. */
  write(
    machine: string,
    files: readonly MachineFile[],
    ctl: Ctl
  ): Promise<void>;
  remove(
    machine: string,
    path: string,
    options: RemoveOptions,
    ctl: Ctl
  ): Promise<void>;
  /** Freezes it: no CPU, everything kept. The next call wakes it. */
  suspend(machine: string, ctl: Ctl): Promise<void>;
  /** Gone with its scratch and kernel. Fine when it already is. */
  destroy(machine: string, ctl: Ctl): Promise<void>;
  /** Whether the runner holds this template. It never pulls one. */
  templateExists(template: string, ctl: Ctl): Promise<boolean>;
  /**
   * Seals the workspace at a quiet point, no command running, to the project's key, and stores it.
   * Refused unless the machine started from `expectGeneration`. The app's compare-and-swap then
   * decides whether the new generation is the project's or a branch of it (SR7).
   */
  saveProject(
    machine: string,
    options: { readonly expectGeneration: number },
    ctl: Ctl
  ): Promise<SavedProject>;
  /** Starts a detached job, or finds the one this id already started. */
  submit(machine: string, job: JobRequest, ctl: Ctl): Promise<JobState>;
  job(machine: string, id: string, ctl: Ctl): Promise<JobState>;
  /** Kills a job's process group. Says how far it got. */
  cancel(machine: string, id: string, ctl: Ctl): Promise<JobState>;
  /** Every machine this backend holds, for the reaper (SR13). */
  list(ctl: Ctl): Promise<readonly MachineSummary[]>;
  health(ctl: Ctl): Promise<ComputeHealth>;
}

// The runner's side: what its own service asks of its engine ---------------------------------

/** What a runner holds per machine, for admission after a restart and for the reaper. */
export interface MachineHolding extends MachineSummary {
  readonly limits: MachineLimits;
  readonly generation?: number | undefined;
  readonly sealTo?: string | undefined;
}

/** One round of a runner's dead-man switch: what it ended, and why. */
export interface RunnerSweep {
  readonly ended: readonly {
    readonly id: string;
    readonly name: string;
    readonly ending: MachineEnding;
    /** Epoch ms the machine stopped holding its slot. */
    readonly at: number;
  }[];
}

/**
 * An engine as a runner's own service drives it (HX33, SR9): the port, plus the dead-man switch's
 * round, its holdings for admission, and the workspace's bytes moved host-side for a project.
 */
export interface ComputeRunner extends ComputePort {
  /** One round: idle machines stopped, overdue, oversized and orphaned ones removed. */
  supervise(ctl: Ctl): Promise<RunnerSweep>;
  holdings(ctl: Ctl): Promise<readonly MachineHolding[]>;
  /** Thaws or starts a machine and checks it, as any use would. */
  wake(machine: string, ctl: Ctl): Promise<void>;
  /** The workspace as a tar, names relative to it, read host-side and never through the machine. */
  exportWorkspace(
    machine: string,
    ctl: Ctl
  ): Promise<AsyncIterable<Uint8Array>>;
  /** A tar put into the workspace host-side, names relative to it, before anything runs there. */
  importWorkspace(machine: string, tar: Uint8Array, ctl: Ctl): Promise<void>;
}
