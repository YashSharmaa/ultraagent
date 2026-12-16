/**
 * The engine on a runner (decisions AD11, HX31 to HX33): one container per machine on the runner's
 * Docker Engine, whose default runtime is gVisor's `runsc`. Written from eve's own Docker binding
 * (Apache-2.0), with what production needs on top: hard caps, no network, no host devices, a
 * read-only root, a deadline the machine keeps by itself, a check from inside that gVisor is really
 * there, and the runner's half of the dead-man switch.
 *
 * Only the runner's own service makes one of these (`compose/compute-service.ts`): the engine's
 * socket is root on its host, so it never sits in an agent's process (SR12). Its state is the
 * engine's own: every machine carries its caps, deadline and project as labels, codes and numbers
 * only, so a restarted service finds everything again and holds no database and no personal data.
 */
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import {
  BoundaryMissingError,
  ByteQueue,
  MachineGoneError,
  MachineRefusedError,
  ProjectUnavailableError,
  TemplateMissingError,
  jobDirectoryOf,
  jobRequestSchema,
  machineHome,
  machineLimitsSchema,
  machineScratch,
  machineSpecSchema,
  machineUser,
  machineWorkspace,
  threadVariablesFor,
} from "@core/ports/compute";
import type {
  ComputeCapabilities,
  ComputeHealth,
  ComputeRunner,
  ExecOutcome,
  ExecProcess,
  ExecResult,
  JobState,
  Machine,
  MachineEnding,
  MachineFile,
  MachineLimits,
  MachineSpec,
  MachineHolding,
  MachineState,
} from "@core/ports/compute";
import { EngineError, createEngine } from "./engine";
import type {
  ContainerInspect,
  Engine,
  EngineFrame,
  EngineUpgrade,
} from "./engine";
import {
  boundaryProbeScript,
  deadlineScript,
  jobCancelName,
  jobCancelScript,
  jobMissingExit,
  jobStartName,
  jobStartScript,
  jobStateName,
  jobStateScript,
  hostCgroupMount,
  killTreeName,
  killTreeScript,
  missingExit,
  oomReadName,
  oomReadScript,
  readBoundary,
  readScript,
  shellQuote,
  spawnScript,
  continueAllScript,
  workspaceTarInScript,
  workspaceTarOutScript,
  writeScript,
} from "./scripts";
import { rerootTar, writeTar } from "./tar";
import type { TarEntry } from "./tar";

// Labels: the runner's whole state, on the machines themselves ------------------------------

const machineLabel = "compute.machine";
const labelKeys = {
  name: "compute.name",
  created: "compute.created",
  deadline: "compute.deadline",
  limits: "compute.limits",
  market: "compute.market",
  template: "compute.template",
  project: "compute.project",
  generation: "compute.generation",
  sealTo: "compute.seal_to",
  mount: "compute.mount",
} as const;

/** The writable places in a machine, each its own volume, gone with it. Everything else is read-only. */
const mounts = [
  { target: machineWorkspace, kind: "workspace" },
  { target: machineHome, kind: "home" },
  { target: machineScratch, kind: "scratch" },
] as const;

/** A container's name from a machine's: a prefix and the keyed hash, nothing else. */
export function containerNameOf(machineName: string) {
  return `compute-${machineName}`;
}

export interface RunnerOptions {
  /** The runtime asked for. The engine's default runtime must be gVisor anyway: it is checked inside. */
  readonly runtime?: string | undefined;
  /** The engine's upgraded connection, for a command's stdin. Without it, a command takes none. */
  readonly upgrade?: EngineUpgrade | undefined;
  /** The most one machine may have here. */
  readonly maxLimits?: MachineLimits | undefined;
  /** How long a stopped machine's id is remembered, so a later call can say why it went. */
  readonly rememberEndingsMs?: number | undefined;
}

/** The most one machine may have on a runner: `decideMachine`'s size l on a Memory-Optimized 8/64. */
const runnerMaxLimits = {
  cpus: 4,
  memoryMb: 16_384,
  diskMb: 65_536,
  pids: 1024,
  wallMs: 6 * 60 * 60 * 1000,
  idleMs: 60 * 60 * 1000,
  outputBytes: 64 * 1024 * 1024,
} as const satisfies MachineLimits;

/** Every cap, so each can be held to a runner's own most. */
const limitKeys = [
  "cpus",
  "memoryMb",
  "diskMb",
  "pids",
  "wallMs",
  "idleMs",
  "outputBytes",
] as const satisfies readonly (keyof MachineLimits)[];

/** What a command's output keeps of each stream past the cap: its end, which is what a tool reads. */
const tailBytes = 64 * 1024;
const readAllBytes = 1024 * 1024 * 1024;

function stateOf(status: string): MachineState {
  if (status === "running") return "running";
  if (status === "paused") return "paused";
  return "stopped";
}

/** A project's labels: its keyed id, the generation it started from, and its public key. */
function projectLabelsOf(project: MachineSpec["project"]) {
  if (!project) return [];
  return [
    [labelKeys.project, project.id],
    [labelKeys.generation, String(project.generation)],
    [labelKeys.sealTo, project.sealTo],
  ] as const;
}

function exceeds(limits: MachineLimits, max: MachineLimits) {
  return limitKeys.some((key) => limits[key] > max[key]);
}

/** A label's value, or undefined where it is missing or empty. */
function labelOf(labels: Readonly<Record<string, string>>, key: string) {
  const value = labels[key];
  return value === undefined || value === "" ? undefined : value;
}

/** A machine's labels read back, or undefined for one the runner did not make or cannot read. */
function readLabels(
  labels: Readonly<Record<string, string>> | null | undefined
) {
  if (labels?.[machineLabel] !== "1") return undefined;
  const name = labels[labelKeys.name] ?? "";
  const created = Number(labels[labelKeys.created]);
  const deadline = Number(labels[labelKeys.deadline]);
  let limitsJson: unknown;
  try {
    limitsJson = JSON.parse(labels[labelKeys.limits] ?? "");
  } catch {
    return undefined;
  }
  const limits = machineLimitsSchema.safeParse(limitsJson);
  if (
    !/^[0-9a-f]{32}$/u.test(name) ||
    !Number.isFinite(created) ||
    !Number.isFinite(deadline) ||
    !limits.success
  ) {
    return undefined;
  }
  const generation = Number(labels[labelKeys.generation]);
  return {
    name,
    createdAt: created,
    deadlineAt: deadline,
    limits: limits.data,
    project: labelOf(labels, labelKeys.project),
    generation: Number.isFinite(generation) ? generation : undefined,
    sealTo: labelOf(labels, labelKeys.sealTo),
  };
}

export function createRunnerPort(
  deps: Pick<AdapterDeps, "env" | "fetch" | "now">,
  options: RunnerOptions = {}
): ComputeRunner {
  const host = (deps.env.COMPUTE_ENGINE_HOST ?? "").trim();
  // A socket is reached through the composition's `fetch`, which it binds there; any host will do.
  const base = host.startsWith("unix://")
    ? "http://engine"
    : host.replace(/^tcp:\/\//u, "http://");
  const engine: Engine = createEngine({
    fetch: deps.fetch,
    base,
    upgrade: options.upgrade,
  });
  const runtime = options.runtime ?? deps.env.COMPUTE_RUNNER_RUNTIME ?? "runsc";
  const maxLimits = options.maxLimits ?? runnerMaxLimits;
  const rememberMs = options.rememberEndingsMs ?? 24 * 60 * 60 * 1000;
  const { now } = deps;

  /** Machines seen under gVisor from inside, by container id, once per process. */
  const verified = new Map<string, Promise<void>>();
  /** When each machine was last used, as this process saw it. */
  const lastUsed = new Map<string, number>();
  /** Commands still running, so an idle stop never lands under one. */
  const inFlight = new Map<string, number>();
  /** Why a machine this runner ended went, for a while, so the next call can say. */
  const endedWhy = new Map<
    string,
    { readonly ending: MachineEnding; readonly at: number }
  >();
  /** OOM kills already counted. */
  const oomSeen = new Set<string>();
  /** Each running machine's cgroup count of kills for memory, as this process last read it. */
  const oomKillsRead = new Map<string, number>();
  /**
   * The disk measurement's run of failures (cold audit 147). The disk cap is supervised, not a
   * kernel quota (SR5), so once the engine has measured and then fails twice in a row, a new
   * machine is refused until a poll answers again: a cap nobody measures is no cap. An engine that
   * has never answered a measurement in this process (Podman under gVisor is not yet shown to)
   * keeps taking claims, as "where the engine can measure it" (HX33) has always said; a process
   * starts with none measured.
   */
  const diskPolls = { measured: false, failedInARow: 0 };
  const diskFailuresThatStopClaims = 2;
  /** Whether new machines are refused for want of a measurement, as health says too (B2V22). */
  const diskUnmeasured = () =>
    diskPolls.measured && diskPolls.failedInARow >= diskFailuresThatStopClaims;
  const endedCounts: Record<MachineEnding, number> = {
    deadline: 0,
    idle: 0,
    orphan: 0,
    oom: 0,
    disk: 0,
    boundary: 0,
    destroyed: 0,
  };

  const touch = (id: string) => {
    lastUsed.set(id, now());
  };

  const noteEnded = (id: string, ending: MachineEnding) => {
    endedCounts[ending] += 1;
    endedWhy.set(id, { ending, at: now() });
    verified.delete(id);
    lastUsed.delete(id);
    inFlight.delete(id);
    oomKillsRead.delete(id);
  };

  const goneError = (id: string) =>
    new MachineGoneError(endedWhy.get(id)?.ending);

  const machineOf = (
    inspected: ContainerInspect,
    fresh: boolean,
    queuedMs = 0
  ): Machine => {
    const labels = readLabels(inspected.Config?.Labels);
    if (!labels) throw goneError(inspected.Id);
    return {
      id: inspected.Id,
      name: labels.name,
      state: stateOf(inspected.State.Status),
      createdAt: labels.createdAt,
      deadlineAt: labels.deadlineAt,
      fresh,
      boundary: "gvisor",
      egress: "deny-all",
      limits: labels.limits,
      queuedMs,
      project:
        labels.project === undefined
          ? undefined
          : {
              id: labels.project,
              generation: labels.generation ?? 0,
              restored: false,
            },
    };
  };

  /** Runs one command to its end and gathers its output, for the runner's own plumbing. */
  const runQuietly = async (
    id: string,
    argv: readonly string[],
    signal: AbortSignal,
    limit = 1024 * 1024
  ) => {
    const { execId, frames } = await engine.exec(
      id,
      { argv, workingDir: machineWorkspace },
      signal
    );
    const out: Uint8Array[] = [];
    const err: Uint8Array[] = [];
    let size = 0;
    for await (const frame of frames) {
      size += frame.bytes.byteLength;
      if (size <= limit)
        (frame.stream === "stdout" ? out : err).push(frame.bytes);
    }
    const exitCode = await exitOf(execId, signal);
    return {
      exitCode,
      stdout: Buffer.concat(out).toString("utf8"),
      stderr: Buffer.concat(err).toString("utf8"),
    };
  };

  /**
   * Whether the engine copies into a running machine from outside it. Docker Engine does, through a
   * view of the machine's volumes of its own. Podman joins the container's mount namespace to copy,
   * and under gVisor that is the sandbox's own, empty one, so it refuses every copy (seen on the
   * founders' Podman VM, 2026-11-10). Once refused, files go in the way eve's binding writes them.
   */
  let copiesFromOutside = true;
  /**
   * Whether the engine copies the workspace out of a running machine. Podman answers 404 for every
   * path of a gVisor machine, so a project's copy is then read from inside (HX170).
   */
  let readsFromOutside = true;

  /**
   * The workspace as a tar from inside the machine, as `workspaceTarOutScript` reads it: a thawed
   * machine with every other process of it stopped while the copy is read. Its stdout is the copy;
   * an exit that is not 0 fails it, so a copy is whole or nothing. Whatever happens, every process
   * is continued.
   */
  async function* tarFromInside(
    id: string,
    signal: AbortSignal
  ): AsyncGenerator<Uint8Array> {
    const { execId, frames } = await engine.exec(
      id,
      {
        argv: ["bash", "-c", workspaceTarOutScript(machineWorkspace)],
        workingDir: machineWorkspace,
      },
      signal
    );
    try {
      for await (const frame of frames) {
        if (frame.stream === "stdout") yield frame.bytes;
      }
      if ((await exitOf(execId, signal)) !== 0) {
        throw new ProjectUnavailableError("no_copy");
      }
    } finally {
      await runQuietly(
        id,
        ["bash", "-c", continueAllScript],
        AbortSignal.timeout(10_000),
        1024
      ).catch(() => undefined);
    }
  }

  /** A checked copy put back from inside, from stdin: for an engine that refuses to copy in. */
  const tarIntoInside = async (
    id: string,
    tar: Uint8Array,
    signal: AbortSignal
  ) => {
    const { execId, frames } = await engine.exec(
      id,
      {
        argv: ["bash", "-c", workspaceTarInScript(machineWorkspace)],
        workingDir: machineWorkspace,
        stdin: tar,
      },
      signal
    );
    // What tar prints is only an error's words, which its exit code already says.
    await Array.fromAsync(frames);
    if ((await exitOf(execId, signal)) !== 0) {
      throw new ProjectUnavailableError("no_copy");
    }
  };

  /** One file written from inside, by eve's `cat >` from stdin, as the machine's own user. */
  const writeInside = async (
    id: string,
    file: MachineFile,
    signal: AbortSignal
  ) => {
    const { execId, frames } = await engine.exec(
      id,
      {
        argv: ["bash", "-lc", writeScript(posix.normalize(file.path))],
        workingDir: machineWorkspace,
        stdin: file.content,
      },
      signal
    );
    // What it prints is only an error's words, which its exit code already says.
    await Array.fromAsync(frames);
    if ((await exitOf(execId, signal)) !== 0) {
      throw new PortError(
        "compute.write_failed",
        "A file could not be written: its folder may be a file, or the disk may be full."
      );
    }
  };

  /** A command's exit code, waiting briefly for the engine to see it end. */
  const exitOf = async (execId: string, signal: AbortSignal) => {
    /* oxlint-disable eslint/no-await-in-loop -- Each look waits for the one before it. */
    for (let tries = 0; tries < 40; tries += 1) {
      const code = await engine.execExit(execId, signal);
      if (code !== undefined) return code;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return -1;
  };

  /** gVisor, no network and a usable image, seen from inside, or the machine goes (HX31). */
  const probe = async (id: string, signal: AbortSignal) => {
    const answer = await runQuietly(
      id,
      ["/bin/sh", "-c", boundaryProbeScript()],
      signal
    );
    const reading = readBoundary(answer.stdout);
    if (
      answer.exitCode !== 0 ||
      !reading.gvisor ||
      // The image's own user, never root, and no field the request sets is trusted for it.
      reading.uid !== String(machineUser.uid) ||
      reading.interfaces.length > 0 ||
      !reading.bash ||
      reading.unwritable.length > 0
    ) {
      await engine.remove(id, signal).catch(() => undefined);
      noteEnded(id, "boundary");
      throw new BoundaryMissingError();
    }
  };

  /**
   * The machine, awake and checked, before anything is done in it. A paused one is thawed and a
   * stopped one started, its files as they were; one past its deadline is gone.
   */
  const ready = async (id: string, signal: AbortSignal) => {
    const inspected = await engine.inspect(id, signal);
    if (!inspected) throw goneError(id);
    const labels = readLabels(inspected.Config?.Labels);
    if (!labels) throw goneError(id);
    if (now() >= labels.deadlineAt) {
      await engine.remove(inspected.Id, signal).catch(() => undefined);
      noteEnded(inspected.Id, "deadline");
      throw new MachineGoneError("deadline");
    }
    const state = stateOf(inspected.State.Status);
    if (state === "paused") await engine.unpause(inspected.Id, signal);
    if (state === "stopped") {
      await engine.start(inspected.Id, signal);
      verified.delete(inspected.Id);
    }
    touch(inspected.Id);
    let checked = verified.get(inspected.Id);
    if (!checked) {
      checked = probe(inspected.Id, signal);
      verified.set(inspected.Id, checked);
      checked.catch(() => {
        verified.delete(inspected.Id);
      });
    }
    await checked;
    return { inspected, labels };
  };

  const begin = (id: string) => {
    inFlight.set(id, (inFlight.get(id) ?? 0) + 1);
    touch(id);
  };
  const finish = (id: string) => {
    const left = (inFlight.get(id) ?? 1) - 1;
    if (left <= 0) inFlight.delete(id);
    else inFlight.set(id, left);
    touch(id);
  };

  /**
   * How many of a machine's processes the host kernel has ended for memory: its cgroup's own
   * counter (`memory.events`, `oom_kill`), read by a short-lived helper of the runner's own beside
   * the engine, from the machine's own image, with no network, no capability, a read-only root and
   * the host's cgroup tree read-only. A command that the kernel ends inside gVisor leaves the
   * machine running, and the engine says nothing of it: `State.OOMKilled` stays false and Podman
   * sends no `oom` event (XG12). Undefined when the host has no such counter to read.
   */
  const oomKillsOf = async (
    id: string,
    template: string,
    signal: AbortSignal
  ) => {
    const ran = await engine.runOnce(
      `compute-oom-read-${randomUUID()}`,
      {
        Image: template,
        Entrypoint: ["/bin/sh", "-c", oomReadScript(), oomReadName],
        Cmd: [id],
        Labels: { "compute.helper": "oom-read" },
        NetworkDisabled: true,
        HostConfig: {
          Runtime: runtime,
          NetworkMode: "none",
          CapDrop: ["ALL"],
          CapAdd: [],
          SecurityOpt: ["no-new-privileges"],
          Privileged: false,
          ReadonlyRootfs: true,
          Binds: [`/sys/fs/cgroup:${hostCgroupMount}:ro`],
          Devices: [],
          // gVisor's own threads count against both: its sandbox needs room before `sh` does.
          PidsLimit: 128,
          Memory: 256 * 1024 * 1024,
          MemorySwap: 256 * 1024 * 1024,
          RestartPolicy: { Name: "no" },
          AutoRemove: false,
        },
      },
      signal
    );
    const counted = Number(ran.stdout.trim());
    return ran.exitCode === 0 &&
      ran.stdout.trim() !== "" &&
      Number.isInteger(counted)
      ? counted
      : undefined;
  };

  /**
   * Whether a command that ended by SIGKILL, with no kill of ours, was ended by the kernel for
   * memory. A process ended inside a machine that lives on shows only in the machine's cgroup
   * count, higher than last read. A machine ended whole under the command (gVisor's own process
   * chosen) has its cgroup go with it, and the engine says `OOMKilled` once it has seen the machine
   * go, which takes it a moment: it is asked again for up to 3 s, only then.
   */
  const endedForMemory = async (id: string) => {
    const look = () =>
      engine.inspect(id, AbortSignal.timeout(10_000)).catch(() => undefined);
    let after = await look();
    if (after?.State.OOMKilled === true) return true;
    if (after === undefined) return false;
    const template = after.Config?.Labels?.[labelKeys.template];
    if (after.State.Running === true && template !== undefined) {
      const counted = await oomKillsOf(
        after.Id,
        template,
        AbortSignal.timeout(30_000)
      ).catch(() => undefined);
      if (counted !== undefined) {
        const before = oomKillsRead.get(after.Id) ?? 0;
        oomKillsRead.set(after.Id, counted);
        if (counted > before) return true;
        // Counted and not higher, so not the kernel, unless the machine itself is going.
        after = await look();
        if (after?.State.Running === true) return false;
      }
    }
    /* oxlint-disable eslint/no-await-in-loop -- The engine is asked again until it has seen the machine go. */
    for (let tries = 0; tries < 12; tries += 1) {
      if (after === undefined) return false;
      if (after.State.OOMKilled === true) return true;
      if (after.State.Running !== true && tries > 0) return false;
      await new Promise((done) => setTimeout(done, 250));
      after = await look();
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return after?.State.OOMKilled === true;
  };

  const createBody = (spec: MachineSpec, market: string) => {
    const createdAt = now();
    const deadlineAt = createdAt + spec.limits.wallMs;
    const labels = Object.fromEntries([
      [machineLabel, "1"],
      [labelKeys.name, spec.name],
      [labelKeys.created, String(createdAt)],
      [labelKeys.deadline, String(deadlineAt)],
      [labelKeys.limits, JSON.stringify(spec.limits)],
      [labelKeys.market, market],
      [labelKeys.template, spec.template],
      ...projectLabelsOf(spec.project),
    ]);
    const env = {
      ...spec.env,
      ...threadVariablesFor(spec.limits.cpus),
      HOME: machineHome,
      COMPUTE_DEADLINE: String(Math.floor(deadlineAt / 1000)),
    };
    const memory = spec.limits.memoryMb * 1024 * 1024;
    return {
      Image: spec.template,
      Entrypoint: ["/bin/sh", "-c", deadlineScript()],
      Cmd: [],
      WorkingDir: machineWorkspace,
      Env: Object.entries(env).map(([name, value]) => `${name}=${value}`),
      Labels: labels,
      NetworkDisabled: true,
      StopSignal: "SIGKILL",
      StopTimeout: 1,
      HostConfig: {
        Runtime: runtime,
        NetworkMode: "none",
        CapDrop: ["ALL"],
        CapAdd: [],
        SecurityOpt: ["no-new-privileges"],
        Privileged: false,
        ReadonlyRootfs: true,
        // No host device of any kind: the precondition of 2026's gofer device escape (HX23).
        Devices: [],
        DeviceRequests: [],
        DeviceCgroupRules: [],
        PidsLimit: spec.limits.pids,
        Memory: memory,
        MemorySwap: memory,
        NanoCpus: Math.round(spec.limits.cpus * 1e9),
        // The kernel ends a machine before Docker, the service or the database (SR3).
        OomScoreAdj: 800,
        IpcMode: "private",
        ShmSize: 64 * 1024 * 1024,
        Ulimits: [
          { Name: "core", Soft: 0, Hard: 0 },
          { Name: "nofile", Soft: 4096, Hard: 4096 },
        ],
        Mounts: mounts.map((mount) => ({
          Type: "volume",
          Target: mount.target,
          VolumeOptions: {
            Labels: {
              [machineLabel]: "1",
              [labelKeys.name]: spec.name,
              [labelKeys.mount]: mount.kind,
            },
          },
        })),
        RestartPolicy: { Name: "no" },
        AutoRemove: false,
        // A machine's output goes to whoever ran the command, and nowhere else.
        LogConfig: { Type: "none", Config: {} },
        Init: false,
      },
    };
  };

  const removeQuietly = async (id: string, signal: AbortSignal) => {
    await engine.remove(id, signal).catch(() => undefined);
  };

  /** Execs a script by name, for the job plumbing, and reads what it said. */
  const jobScript = (
    id: string,
    script: string,
    name: string,
    args: readonly string[],
    signal: AbortSignal
  ) => runQuietly(id, ["bash", "-c", script, name, ...args], signal, 64 * 1024);

  const readJobState = async (
    id: string,
    jobId: string,
    signal: AbortSignal
  ): Promise<JobState> => {
    const directory = jobDirectoryOf(jobId);
    const answer = await jobScript(
      id,
      jobStateScript(),
      jobStateName,
      [directory],
      signal
    );
    if (answer.exitCode === jobMissingExit) {
      throw new PortError(
        "compute.job_missing",
        "There is no such job in that machine."
      );
    }
    const lines = answer.stdout.split("\n");
    const value = (key: string) =>
      lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);
    const number = (key: string) => {
      const raw = value(key);
      return raw === undefined || raw === "" || !Number.isFinite(Number(raw))
        ? undefined
        : Number(raw);
    };
    const text = (key: string) =>
      Buffer.from(value(key) ?? "", "base64").toString("utf8");
    const exitCode = number("exit");
    const killed = value("killed");
    const alive = value("alive") === "yes";
    const state =
      exitCode !== undefined
        ? "exited"
        : killed !== undefined
          ? "killed"
          : alive
            ? "running"
            : "lost";
    const seconds = (key: string) => {
      const at = number(key);
      return at === undefined ? undefined : at * 1000;
    };
    const progress = text("progress").trim();
    return {
      id: jobId,
      state,
      exitCode,
      startedAt: seconds("started"),
      endedAt: seconds("ended"),
      stdoutBytes: number("stdout_bytes") ?? 0,
      stderrBytes: number("stderr_bytes") ?? 0,
      stdoutTail: text("stdout_tail"),
      stderrTail: text("stderr_tail"),
      progress: progress === "" ? undefined : progress,
      directory,
    };
  };

  /** The volume holding a path, and the path inside it, or undefined for the read-only rest. */
  const mountOf = (path: string) => {
    const normal = posix.normalize(path);
    for (const mount of mounts) {
      if (normal === mount.target) return { mount: mount.target, inside: "" };
      if (normal.startsWith(`${mount.target}/`)) {
        return {
          mount: mount.target,
          inside: normal.slice(mount.target.length + 1),
        };
      }
    }
    return undefined;
  };

  const runner: ComputeRunner = {
    capabilities: (): Promise<ComputeCapabilities> =>
      Promise.resolve({
        boundary: "gvisor",
        egress: ["deny-all"],
        maxLimits,
        diskQuota: "supervised",
        // The runner moves a project's bytes; its service seals and stores them, when it can.
        projects: false,
      }),

    async ensure(input, ctl) {
      const signal = ctl.signal;
      const parsed = machineSpecSchema.safeParse(input);
      if (!parsed.success) throw new MachineRefusedError("spec_invalid");
      const spec = parsed.data;
      if (spec.egress !== "deny-all") {
        throw new MachineRefusedError("egress_unenforceable");
      }
      if (exceeds(spec.limits, maxLimits)) {
        throw new MachineRefusedError("limits_too_high");
      }
      const name = containerNameOf(spec.name);
      /* oxlint-disable eslint/no-await-in-loop -- A claim races others for one name, a try at a time. */
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const existing = await engine.inspect(name, signal);
        if (existing) {
          const labels = readLabels(existing.Config?.Labels);
          // Not one of ours, or past its deadline: it goes, and a new one takes the name.
          if (!labels || now() >= labels.deadlineAt) {
            await removeQuietly(existing.Id, signal);
            noteEnded(existing.Id, labels ? "deadline" : "orphan");
            continue;
          }
          // An existing machine comes back as it is: a claim never changes one (HX22).
          return machineOf(existing, false);
        }
        if (diskUnmeasured()) {
          throw new MachineRefusedError("disk_unmeasured");
        }
        if (!(await engine.imageExists(spec.template, signal))) {
          throw new TemplateMissingError();
        }
        const created = await engine.create(
          name,
          createBody(spec, ctl.market),
          signal
        );
        if (created === "exists") continue;
        try {
          await engine.start(created.id, signal);
          await ready(created.id, signal);
        } catch (cause) {
          if (!(cause instanceof BoundaryMissingError)) {
            await removeQuietly(created.id, signal);
          }
          throw cause;
        }
        const made = await engine.inspect(created.id, signal);
        if (!made) throw goneError(created.id);
        return machineOf(made, true);
      }
      /* oxlint-enable eslint/no-await-in-loop */
      throw new PortError(
        "compute.claim_contended",
        "That machine kept changing while it was claimed.",
        { retryable: true }
      );
    },

    async find(name, ctl) {
      const signal = ctl.signal;
      const inspected = await engine.inspect(containerNameOf(name), signal);
      if (!inspected) return undefined;
      const labels = readLabels(inspected.Config?.Labels);
      if (!labels) return undefined;
      if (now() >= labels.deadlineAt) {
        await removeQuietly(inspected.Id, signal);
        noteEnded(inspected.Id, "deadline");
        return undefined;
      }
      return machineOf(inspected, false);
    },

    async exec(id, request, ctl): Promise<ExecProcess> {
      const signal = ctl.signal;
      const { labels } = await ready(id, signal);
      const execId = randomUUID();
      const pidFile = `${machineScratch}/.compute-exec-${execId}.pid`;
      const script = spawnScript(pidFile, request.command);
      const startedAt = now();
      const stdout = new ByteQueue();
      const stderr = new ByteQueue();
      let killedBy: "killed" | "timeout" | undefined;
      const killTree = async () => {
        await runQuietly(
          id,
          ["bash", "-c", killTreeScript(), killTreeName, pidFile],
          AbortSignal.timeout(10_000)
        ).catch(() => undefined);
      };
      begin(id);
      let started: Awaited<ReturnType<Engine["exec"]>>;
      try {
        started = await engine.exec(
          id,
          {
            argv: ["bash", "-c", script],
            env: Object.entries(request.env).map(
              ([key, value]) => `${key}=${value}`
            ),
            workingDir: request.workingDirectory,
            // Over the engine's own connection, never a file: it can be a password (HX45).
            stdin: request.stdin,
          },
          signal
        );
      } catch (cause) {
        finish(id);
        throw cause;
      }
      const limit = request.timeoutMs ?? labels.limits.wallMs;
      const timer = setTimeout(
        () => {
          killedBy ??= "timeout";
          void killTree();
        },
        Math.max(1, Math.min(limit, labels.deadlineAt - now()))
      );
      // Up to the cap the bytes flow as they come; past it each stream keeps only its end.
      const cap = labels.limits.outputBytes;
      let relayed = 0;
      let dropped = 0;
      let stdoutBytes = 0;
      let stderrBytes = 0;
      const tails: Record<EngineFrame["stream"], Uint8Array[]> = {
        stdout: [],
        stderr: [],
      };
      const tailSize = { stdout: 0, stderr: 0 };
      const keepTail = (frame: EngineFrame) => {
        const list = tails[frame.stream];
        list.push(frame.bytes);
        tailSize[frame.stream] += frame.bytes.byteLength;
        while (
          tailSize[frame.stream] - (list[0]?.byteLength ?? 0) >=
          tailBytes
        ) {
          tailSize[frame.stream] -= list.shift()?.byteLength ?? 0;
        }
      };
      const pump = (async () => {
        try {
          for await (const frame of started.frames) {
            const size = frame.bytes.byteLength;
            if (frame.stream === "stdout") stdoutBytes += size;
            else stderrBytes += size;
            if (relayed + size <= cap) {
              relayed += size;
              (frame.stream === "stdout" ? stdout : stderr).push(frame.bytes);
            } else {
              dropped += size;
              keepTail(frame);
            }
          }
        } finally {
          clearTimeout(timer);
        }
        for (const stream of ["stdout", "stderr"] as const) {
          const kept = tails[stream];
          if (kept.length === 0) continue;
          const queue = stream === "stdout" ? stdout : stderr;
          queue.push(
            new TextEncoder().encode(
              `\n[output past this machine's cap was not relayed; the last ${String(tailSize[stream])} bytes follow]\n`
            )
          );
          for (const part of kept) queue.push(part);
          dropped -= tailSize[stream];
        }
      })();
      const done: Promise<ExecResult> = pump
        .then(async () => {
          const exitCode = await exitOf(
            started.execId,
            AbortSignal.timeout(10_000)
          );
          let outcome: ExecOutcome = exitCode === 0 ? "ok" : "exit_nonzero";
          if (killedBy) outcome = killedBy;
          // SIGKILL that none of ours sent, or a command whose machine went under it.
          else if (
            (exitCode === 137 || exitCode === 128) &&
            (await endedForMemory(id))
          )
            outcome = "oom";
          return {
            exitCode,
            outcome,
            durationMs: now() - startedAt,
            stdoutBytes,
            stderrBytes,
            droppedBytes: Math.max(0, dropped),
          };
        })
        .finally(() => {
          stdout.end();
          stderr.end();
          finish(id);
        });
      // A caller that only waits must still see the streams end.
      done.catch(() => undefined);
      signal.addEventListener(
        "abort",
        () => {
          killedBy ??= "killed";
          void killTree();
        },
        { once: true }
      );
      return {
        id: execId,
        stdout,
        stderr,
        wait: () => done,
        kill: async () => {
          killedBy ??= "killed";
          await killTree();
        },
      };
    },

    async read(id, path, ctl) {
      const signal = ctl.signal;
      await ready(id, signal);
      begin(id);
      let handedOver = false;
      try {
        const { execId, frames } = await engine.exec(
          id,
          {
            argv: ["bash", "-lc", readScript(path)],
            workingDir: machineWorkspace,
          },
          signal
        );
        const iterator = frames[Symbol.asyncIterator]();
        let first: Uint8Array | undefined;
        // Read up to the file's first bytes, or its end: a missing path says so only by its exit.
        /* oxlint-disable eslint/no-await-in-loop -- A stream is read a chunk at a time. */
        for (;;) {
          const next = await iterator.next();
          if (next.done) break;
          if (next.value.stream === "stdout") {
            first = next.value.bytes;
            break;
          }
        }
        /* oxlint-enable eslint/no-await-in-loop */
        if (first === undefined) {
          const exitCode = await exitOf(execId, signal);
          if (exitCode === missingExit) return null;
          if (exitCode !== 0) {
            throw new PortError(
              "compute.read_failed",
              "That path could not be read: it may be a folder or unreadable."
            );
          }
        }
        handedOver = true;
        const opening = first;
        return (async function* () {
          try {
            let seen = 0;
            if (opening) {
              seen += opening.byteLength;
              yield opening;
            }
            /* oxlint-disable eslint/no-await-in-loop -- A stream is read a chunk at a time. */
            for (;;) {
              const next = await iterator.next();
              if (next.done) break;
              if (next.value.stream !== "stdout") continue;
              seen += next.value.bytes.byteLength;
              if (seen > readAllBytes) {
                throw new PortError(
                  "compute.file_too_large",
                  "That file is too large to read in one go."
                );
              }
              yield next.value.bytes;
            }
            /* oxlint-enable eslint/no-await-in-loop */
            const exitCode = await exitOf(execId, AbortSignal.timeout(10_000));
            if (exitCode !== 0) {
              throw new PortError(
                "compute.read_failed",
                "The read stopped part way."
              );
            }
          } finally {
            finish(id);
          }
        })();
      } finally {
        if (!handedOver) finish(id);
      }
    },

    async write(id, files, ctl) {
      const signal = ctl.signal;
      await ready(id, signal);
      const groups = new Map<string, TarEntry[]>();
      const folders = new Map<string, Set<string>>();
      const at = now();
      const owner = { uid: machineUser.uid, gid: machineUser.gid };
      for (const file of files) {
        const place = mountOf(file.path);
        if (!place || place.inside === "") {
          throw new PortError(
            "compute.read_only",
            "Only the workspace, the home folder and scratch can be written in a machine."
          );
        }
        const entries = groups.get(place.mount) ?? [];
        const made = folders.get(place.mount) ?? new Set<string>();
        const parts = place.inside.split("/");
        for (let depth = 1; depth < parts.length; depth += 1) {
          const folder = parts.slice(0, depth).join("/");
          if (!made.has(folder)) {
            made.add(folder);
            entries.push({ name: folder, folder: true, mtime: at, ...owner });
          }
        }
        entries.push({
          name: place.inside,
          bytes: file.content,
          mtime: at,
          ...owner,
        });
        groups.set(place.mount, entries);
        folders.set(place.mount, made);
      }
      begin(id);
      try {
        if (copiesFromOutside) {
          try {
            await Promise.all(
              [...groups].map(([mount, entries]) =>
                engine.putArchive(id, mount, writeTar(entries), signal)
              )
            );
            return;
          } catch (cause) {
            if (!(cause instanceof EngineError) || cause.status < 500)
              throw cause;
            copiesFromOutside = false;
          }
        }
        /* oxlint-disable eslint/no-await-in-loop -- One command per file, in order, as eve's own binding writes them, so a machine's process cap stays its own. */
        for (const file of files) await writeInside(id, file, signal);
        /* oxlint-enable eslint/no-await-in-loop */
      } finally {
        finish(id);
      }
    },

    async remove(id, path, removeOptions, ctl) {
      const signal = ctl.signal;
      await ready(id, signal);
      const flags = `${removeOptions.recursive === true ? "r" : ""}${removeOptions.force === true ? "f" : ""}`;
      begin(id);
      try {
        const answer = await runQuietly(
          id,
          ["rm", ...(flags === "" ? [] : [`-${flags}`]), "--", path],
          signal,
          16 * 1024
        );
        if (answer.exitCode !== 0) {
          throw new PortError(
            "compute.remove_failed",
            "That path could not be removed: it may be missing, a folder, or read-only."
          );
        }
      } finally {
        finish(id);
      }
    },

    async suspend(id, ctl) {
      const signal = ctl.signal;
      const inspected = await engine.inspect(id, signal);
      if (!inspected) throw goneError(id);
      if (stateOf(inspected.State.Status) === "running") {
        await engine.pause(id, signal);
      }
    },

    async destroy(id, ctl) {
      const signal = ctl.signal;
      const inspected = await engine.inspect(id, signal);
      if (!inspected) return;
      await engine.remove(inspected.Id, signal);
      noteEnded(inspected.Id, "destroyed");
    },

    templateExists: (template, ctl) => engine.imageExists(template, ctl.signal),

    saveProject: () => Promise.reject(new ProjectUnavailableError("no_store")),

    async submit(id, input, ctl) {
      const signal = ctl.signal;
      const job = jobRequestSchema.parse(input);
      const { labels } = await ready(id, signal);
      const directory = jobDirectoryOf(job.id);
      const command =
        Object.keys(job.env).length === 0
          ? `cd ${shellQuote(job.workingDirectory)} && ${job.command}`
          : `cd ${shellQuote(job.workingDirectory)} && env ${Object.entries(
              job.env
            )
              .map(([key, value]) => shellQuote(`${key}=${value}`))
              .join(" ")} bash -lc ${shellQuote(job.command)}`;
      const limitSeconds = Math.max(
        1,
        Math.floor(
          Math.min(
            job.timeoutMs ?? labels.limits.wallMs,
            labels.deadlineAt - now()
          ) / 1000
        )
      );
      begin(id);
      try {
        const answer = await jobScript(
          id,
          jobStartScript(),
          jobStartName,
          [directory, command, String(limitSeconds)],
          signal
        );
        if (answer.exitCode !== 0) {
          throw new PortError(
            "compute.job_refused",
            "That job could not be started."
          );
        }
        return await readJobState(id, job.id, signal);
      } finally {
        finish(id);
      }
    },

    async job(id, jobId, ctl) {
      const signal = ctl.signal;
      await ready(id, signal);
      touch(id);
      return readJobState(id, jobId, signal);
    },

    async cancel(id, jobId, ctl) {
      const signal = ctl.signal;
      await ready(id, signal);
      begin(id);
      try {
        const answer = await jobScript(
          id,
          jobCancelScript(),
          jobCancelName,
          [jobDirectoryOf(jobId)],
          signal
        );
        if (answer.exitCode === jobMissingExit) {
          throw new PortError(
            "compute.job_missing",
            "There is no such job in that machine."
          );
        }
        return await readJobState(id, jobId, signal);
      } finally {
        finish(id);
      }
    },

    async list(ctl) {
      return (await runner.holdings(ctl)).map(
        ({
          limits: _limits,
          generation: _generation,
          sealTo: _sealTo,
          ...summary
        }) => summary
      );
    },

    async holdings(ctl) {
      const signal = ctl.signal;
      const rows = await engine.list(`${machineLabel}=1`, signal);
      return rows.flatMap((row): MachineHolding[] => {
        const labels = readLabels(row.Labels);
        if (!labels) return [];
        return [
          {
            id: row.Id,
            name: labels.name,
            state: stateOf(row.State ?? "exited"),
            createdAt: labels.createdAt,
            deadlineAt: labels.deadlineAt,
            lastUsedAt: lastUsed.get(row.Id) ?? labels.createdAt,
            project: labels.project,
            limits: labels.limits,
            generation: labels.generation,
            sealTo: labels.sealTo,
          },
        ];
      });
    },

    async health(ctl): Promise<ComputeHealth> {
      const held = await runner.holdings(ctl);
      const machines: Record<MachineState, number> = {
        running: 0,
        paused: 0,
        stopped: 0,
      };
      for (const row of held) machines[row.state] += 1;
      return {
        machines,
        // Slots are the service's to count: it knows the runner's size.
        slots: { total: 0, free: 0 },
        queued: 0,
        ended: { ...endedCounts },
        diskUnmeasured: diskUnmeasured(),
      };
    },

    async supervise(ctl) {
      const signal = ctl.signal;
      const ended: {
        id: string;
        name: string;
        ending: MachineEnding;
        at: number;
      }[] = [];
      const end = async (
        id: string,
        name: string,
        ending: MachineEnding,
        how: "stop" | "remove"
      ) => {
        if (how === "stop")
          await engine.kill(id, signal).catch(() => undefined);
        else await removeQuietly(id, signal);
        if (how === "stop") {
          endedCounts[ending] += 1;
          endedWhy.set(id, { ending, at: now() });
          verified.delete(id);
          inFlight.delete(id);
        } else {
          noteEnded(id, ending);
        }
        ended.push({ id, name, ending, at: now() });
      };
      const rows = await engine.list(`${machineLabel}=1`, signal);
      const live = new Set<string>();
      /* oxlint-disable eslint/no-await-in-loop -- One machine at a time, so a round never floods the engine it guards. */
      for (const row of rows) {
        const labels = readLabels(row.Labels);
        if (!labels) {
          await end(row.Id, "", "orphan", "remove");
          continue;
        }
        live.add(row.Id);
        const state = stateOf(row.State ?? "exited");
        if (now() >= labels.deadlineAt) {
          await end(row.Id, labels.name, "deadline", "remove");
          continue;
        }
        if (state === "stopped") {
          // The kernel's memory kill, counted once, and the machine left stopped with its files.
          if (!oomSeen.has(row.Id)) {
            const inspected = await engine
              .inspect(row.Id, signal)
              .catch(() => undefined);
            if (inspected?.State.OOMKilled) {
              oomSeen.add(row.Id);
              endedCounts.oom += 1;
              endedWhy.set(row.Id, { ending: "oom", at: now() });
              ended.push({
                id: row.Id,
                name: labels.name,
                ending: "oom",
                at: now(),
              });
            }
          }
          continue;
        }
        if ((inFlight.get(row.Id) ?? 0) > 0) continue;
        // A machine first seen now gets its full idle time from now: a restart takes nothing early.
        if (!lastUsed.has(row.Id)) lastUsed.set(row.Id, now());
        const idle = now() - (lastUsed.get(row.Id) ?? now());
        if (idle >= labels.limits.idleMs) {
          await end(row.Id, labels.name, "idle", "stop");
        }
      }
      // Disk past its cap, measured where the engine can measure it (a kernel quota is the floor).
      // A failed measurement is counted, never read as "nothing used" alone (cold audit 147).
      const usage = await engine
        .volumeUsage(`${machineLabel}=1`, signal)
        .then((measured) => {
          diskPolls.measured = true;
          diskPolls.failedInARow = 0;
          return measured;
        })
        .catch(() => {
          diskPolls.failedInARow += 1;
          return new Map<
            string,
            { bytes: number; labels: Readonly<Record<string, string>> }
          >();
        });
      const byMachine = new Map<string, number>();
      for (const { bytes, labels } of usage.values()) {
        const name = labels[labelKeys.name];
        if (name) byMachine.set(name, (byMachine.get(name) ?? 0) + bytes);
      }
      for (const row of rows) {
        const labels = readLabels(row.Labels);
        if (
          !labels ||
          !live.has(row.Id) ||
          ended.some((item) => item.id === row.Id)
        )
          continue;
        const bytes = byMachine.get(labels.name) ?? 0;
        if (bytes > labels.limits.diskMb * 1024 * 1024) {
          await end(row.Id, labels.name, "disk", "remove");
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      // Remembered endings fade, so the maps stay as small as what is recent.
      for (const [id, why] of endedWhy) {
        if (now() - why.at > rememberMs) endedWhy.delete(id);
      }
      for (const id of oomSeen) if (!live.has(id)) oomSeen.delete(id);
      return { ended };
    },

    async wake(id, ctl) {
      await ready(id, ctl.signal);
    },

    async exportWorkspace(id, ctl) {
      const signal = ctl.signal;
      const inspected = await engine.inspect(id, signal);
      if (!inspected || !readLabels(inspected.Config?.Labels))
        throw goneError(id);
      touch(id);
      if (readsFromOutside) {
        const archive = await engine
          .getArchive(id, machineWorkspace, signal)
          .catch((cause: unknown) => {
            if (cause instanceof EngineError && cause.status >= 500)
              return undefined;
            throw cause;
          });
        if (archive?.folder) return rerootTar(archive.body, machineUser);
        if (archive) await Array.fromAsync(archive.body).catch(() => undefined);
        // The workspace is a volume of every machine, so an engine that cannot find it cannot see in.
        readsFromOutside = false;
      }
      // Podman under gVisor: thawed, then read from inside with everything else stopped (HX170).
      if (stateOf(inspected.State.Status) === "paused") {
        await engine.unpause(inspected.Id, signal);
      }
      return rerootTar(tarFromInside(inspected.Id, signal), machineUser);
    },

    async importWorkspace(id, tar, ctl) {
      const signal = ctl.signal;
      const inspected = await engine.inspect(id, signal);
      if (!inspected || !readLabels(inspected.Config?.Labels))
        throw goneError(id);
      touch(id);
      if (copiesFromOutside) {
        try {
          await engine.putArchive(id, machineWorkspace, tar, signal);
          return;
        } catch (cause) {
          if (!(cause instanceof EngineError) || cause.status < 500)
            throw cause;
          copiesFromOutside = false;
        }
      }
      // An engine that refuses to copy in (Podman under gVisor): from inside, from stdin (HX170).
      await tarIntoInside(inspected.Id, tar, signal);
    },
  };
  return runner;
}
