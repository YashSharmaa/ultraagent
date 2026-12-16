/**
 * What a code job's machine may be, decided once, before any runner is asked (`decideMachine`,
 * decisions HX21 and HX65). The runner enforces the envelope and the kernel floors it: cgroups and
 * gVisor hold whatever this gets wrong.
 *
 * Two kinds of limit, kept apart on purpose:
 * - **Caps that protect the runner and the machines beside it**: CPUs, memory, disk, processes,
 *   wall and idle time, output, the runner's own slots and deny-all egress (a miner kill is not
 *   built yet). They
 *   hold at every status, `internal` included, as spend ceilings do. AB7's "abuse handling is off
 *   at internal" does not reach them (HX21, S-COST-1): a fork loop on the founders' runner takes
 *   the founders' other jobs down with it.
 * - **Throttles on a person**: machines at once and machine-minutes a day. They follow AB7: off at
 *   `internal` unless `features.codeExecutionLimitsAtInternal` turns them on to test them. Their use
 *   is not read yet, so where they are on a code job is refused (`compute.usage_unread`).
 *
 * In the control plane's order: status, the feature, the size, the node, the throttles. Unknown
 * means deny. Numbers from a reading on scale.
 */
import type { MarketStatus } from "./types";

const mib = 1;
const gib = 1024 * mib;
const minuteMs = 60_000;

const machineSizes = ["s", "m", "l"] as const;
export type MachineSize = (typeof machineSizes)[number];

/** What a machine of each size holds of a runner: CPUs and memory. */
const sizeResources: Readonly<
  Record<MachineSize, { readonly cpus: number; readonly memoryMb: number }>
> = {
  s: { cpus: 1, memoryMb: 2 * gib },
  m: { cpus: 2, memoryMb: 4 * gib },
  l: { cpus: 4, memoryMb: 16 * gib },
};

/**
 * The runner kinds a machine may be placed on, with what each holds once the host's own services
 * (Docker, the control service, the egress proxy, the mirrors, the collector) have their reserve:
 * 2 vCPUs and 4 GiB, and the disk the image and its layers use. Never a Basic
 * droplet, whose CPUs are shared with other customers (SR1), so there is none here to choose.
 */
const runnerNodes = {
  /** General Purpose 8/32, the founders' first runner (plan 10.5). */
  "gp-8-32": {
    cpus: 8,
    memoryMb: 32 * gib,
    reserveCpus: 2,
    reserveMemoryMb: 4 * gib,
    projectDiskMb: 74 * gib,
  },
  /** Memory-Optimized 8/64, before the beta or for a size-l job. */
  "mo-8-64": {
    cpus: 8,
    memoryMb: 64 * gib,
    reserveCpus: 2,
    reserveMemoryMb: 4 * gib,
    projectDiskMb: 174 * gib,
  },
  /** A founder's own Linux VM (Colima) for development, with made-up data only. */
  "dev-vm": {
    cpus: 4,
    memoryMb: 8 * gib,
    reserveCpus: 1,
    reserveMemoryMb: 2 * gib,
    projectDiskMb: 20 * gib,
  },
} as const;
export type RunnerNode = keyof typeof runnerNodes;

function isRunnerNode(node: string): node is RunnerNode {
  return Object.hasOwn(runnerNodes, node);
}

/** CPU is shared at most 2:1. Memory is never overcommitted by what a claim holds (SR3). */
const cpuShare = 2;
/** What an unclaimed warm machine holds while it waits: a started kernel with the data stack imported (SR4). */
const warmFootprintMb = 400;

/** Throttle settings and per-machine envelopes, by how far a market has opened. */
const envelopes = {
  internal: {
    sizes: ["s", "m", "l"],
    projectMb: 20 * gib,
    pids: 1024,
    outputBytes: 50 * 1024 * 1024,
    wallMs: 120 * minuteMs,
    idleMs: 10 * minuteMs,
    jobMs: 8 * 60 * minuteMs,
    machinesAtOnce: 6,
    minutesADay: undefined,
  },
  beta: {
    sizes: ["s", "m"],
    projectMb: 2 * gib,
    pids: 512,
    outputBytes: 10 * 1024 * 1024,
    wallMs: 60 * minuteMs,
    idleMs: 5 * minuteMs,
    jobMs: 60 * minuteMs,
    machinesAtOnce: 2,
    minutesADay: 60,
  },
  live: {
    sizes: ["s"],
    projectMb: 1 * gib,
    pids: 256,
    outputBytes: 5 * 1024 * 1024,
    wallMs: 30 * minuteMs,
    idleMs: 5 * minuteMs,
    jobMs: 30 * minuteMs,
    machinesAtOnce: 1,
    minutesADay: 20,
  },
} as const satisfies Partial<
  Record<
    MarketStatus,
    {
      readonly sizes: readonly MachineSize[];
      readonly projectMb: number;
      readonly pids: number;
      readonly outputBytes: number;
      readonly wallMs: number;
      readonly idleMs: number;
      /**
       * The most a code job's legs add up to, from when it began (XH2): a worker runs a leg of 15
       * minutes, and a long job still making progress at a leg's end goes on into the next, up to
       * this. Its machine is replaced at its own wall clock and the job picked up from its last copy.
       */
      readonly jobMs: number;
      readonly machinesAtOnce: number;
      readonly minutesADay: number | undefined;
    }
  >
>;

/** A paid plan's envelope where a market is live. Until billing exists nobody is on one (BK13). */
const paidLive = {
  ...envelopes.live,
  sizes: ["s", "m", "l"],
  projectMb: 20 * gib,
  pids: 1024,
  outputBytes: 50 * 1024 * 1024,
  wallMs: 120 * minuteMs,
  jobMs: 120 * minuteMs,
  machinesAtOnce: 4,
  minutesADay: 300,
} as const;

/** The most of a node's project disk one machine of a size may take, so a few cannot fill it (SR5). */
const diskShare: Readonly<Record<MachineSize, number>> = {
  s: 0.08,
  m: 0.16,
  l: 0.3,
};

type MachineRefusalReason =
  | "market_closed"
  | "feature_off"
  | "size_not_offered"
  | "node_cannot_hold"
  | "person_concurrency"
  | "daily_minutes";

interface MachineEnvelope {
  readonly cpus: number;
  readonly memoryMb: number;
  readonly diskMb: number;
  readonly pids: number;
  readonly wallMs: number;
  readonly idleMs: number;
  readonly outputBytes: number;
}

export type MachineDecision =
  | {
      readonly allowed: true;
      readonly size: MachineSize;
      readonly limits: MachineEnvelope;
      /** What a snapshot of this project may hold, for the format's caps (HX24). */
      readonly projectCaps: {
        readonly maxBytes: number;
        readonly maxFiles: number;
        readonly maxFileBytes: number;
      };
      /** Whether the person's throttles were checked, or are off here (AB7). Caps hold either way. */
      readonly throttled: boolean;
    }
  | { readonly allowed: false; readonly reason: MachineRefusalReason };

/** Whether the per-person throttles hold here: everywhere a market has opened, and at `internal` only to test them. */
export function computeThrottlesOn(market: {
  readonly status: string;
  readonly features: Readonly<Record<string, boolean>>;
}) {
  return (
    market.status !== "internal" ||
    market.features.codeExecutionLimitsAtInternal === true
  );
}

function envelopeFor(status: string, plan: "free" | "paid") {
  if (status === "internal") return envelopes.internal;
  if (status === "beta") return envelopes.beta;
  if (status === "live") return plan === "paid" ? paidLive : envelopes.live;
  return undefined;
}

/**
 * How long a code job may go on, leg after leg, from when it began, or undefined where no code job
 * runs (XH2). A ceiling, not a throttle: it holds at every status, `internal` included.
 */
export function codeJobCeilingMs(
  status: string,
  plan: "free" | "paid" = "free"
) {
  return envelopeFor(status, plan)?.jobMs;
}

/**
 * The envelope for one code job's machine, or why there is none. `deadlineAt` is the job's own
 * deadline: the machine never outlives it by more than the margin the reaper allows.
 */
export function decideMachine(input: {
  readonly market: {
    readonly status: string;
    readonly features: Readonly<Record<string, boolean>>;
  };
  readonly plan?: "free" | "paid" | undefined;
  readonly size?: MachineSize | undefined;
  /** A `RunnerNode`: anything else is not a node a machine is ever placed on. */
  readonly node: string;
  /** The person's own use, read where the job starts. */
  readonly usage: {
    readonly machinesOpen: number;
    readonly minutesToday: number;
  };
  readonly now: number;
  readonly deadlineAt?: number | undefined;
}): MachineDecision {
  const envelope = envelopeFor(input.market.status, input.plan ?? "free");
  if (!envelope) return { allowed: false, reason: "market_closed" };
  if (input.market.features.codeExecution !== true) {
    return { allowed: false, reason: "feature_off" };
  }
  const size = input.size ?? "s";
  const offered: readonly MachineSize[] = envelope.sizes;
  if (!offered.includes(size)) {
    return { allowed: false, reason: "size_not_offered" };
  }
  const node = isRunnerNode(input.node) ? runnerNodes[input.node] : undefined;
  if (!node || slotsFor(input.node, size) === 0) {
    return { allowed: false, reason: "node_cannot_hold" };
  }
  const throttled = computeThrottlesOn(input.market);
  if (throttled) {
    if (input.usage.machinesOpen >= envelope.machinesAtOnce) {
      return { allowed: false, reason: "person_concurrency" };
    }
    if (
      envelope.minutesADay !== undefined &&
      input.usage.minutesToday >= envelope.minutesADay
    ) {
      return { allowed: false, reason: "daily_minutes" };
    }
  }
  const resources = sizeResources[size];
  const diskMb = Math.floor(
    Math.min(envelope.projectMb, node.projectDiskMb * diskShare[size])
  );
  const untilDeadline =
    input.deadlineAt === undefined
      ? envelope.wallMs
      : input.deadlineAt - input.now + 5 * minuteMs;
  const wallMs = Math.max(minuteMs, Math.min(envelope.wallMs, untilDeadline));
  return {
    allowed: true,
    size,
    limits: {
      cpus: resources.cpus,
      memoryMb: resources.memoryMb,
      diskMb,
      pids: envelope.pids,
      wallMs,
      idleMs: Math.min(envelope.idleMs, wallMs),
      outputBytes: envelope.outputBytes,
    },
    projectCaps: {
      // A snapshot holds the project, never more than its disk: the home and scratch are not in it.
      maxBytes: diskMb * 1024 * 1024,
      maxFiles: 50_000,
      maxFileBytes: Math.min(diskMb * 1024 * 1024, 4 * 1024 * 1024 * 1024),
    },
    throttled,
  };
}

/** How many machines of a size an empty node holds, by its memory, its CPUs at 2:1, and its disk. */
export function slotsFor(nodeType: string, size: MachineSize) {
  if (!isRunnerNode(nodeType)) return 0;
  const node = runnerNodes[nodeType];
  const resources = sizeResources[size];
  const byMemory = Math.floor(
    (node.memoryMb - node.reserveMemoryMb) / resources.memoryMb
  );
  const byCpu = Math.floor(
    ((node.cpus - node.reserveCpus) * cpuShare) / resources.cpus
  );
  const byDisk = Math.floor(1 / diskShare[size]);
  return Math.max(0, Math.min(byMemory, byCpu, byDisk));
}

/** Machines a runner holds right now, by size, and how many warm ones wait unclaimed. */
export interface RunnerLoad {
  readonly claimed: Readonly<Record<MachineSize, number>>;
  readonly warm: number;
}

function usedOf(load: RunnerLoad) {
  let cpus = 0;
  let memoryMb = load.warm * warmFootprintMb;
  for (const size of machineSizes) {
    cpus += sizeResources[size].cpus * load.claimed[size];
    memoryMb += sizeResources[size].memoryMb * load.claimed[size];
  }
  return { cpus, memoryMb };
}

/**
 * Whether one more machine of a size fits on this runner now, at every status (SR2): a node's
 * slots protect the node, so AB7 cannot switch them off. Past them the claim waits its turn with a
 * place in the line, rather than being refused or squeezed in.
 */
export function admitToRunner(input: {
  readonly node: string;
  readonly size: MachineSize;
  readonly load: RunnerLoad;
  /** Claims already waiting ahead of this one. */
  readonly waiting: number;
}):
  | { readonly admitted: true }
  | { readonly admitted: false; readonly position: number } {
  if (!isRunnerNode(input.node))
    return { admitted: false, position: input.waiting + 1 };
  const node = runnerNodes[input.node];
  const used = usedOf(input.load);
  const wanted = sizeResources[input.size];
  const fits =
    input.waiting === 0 &&
    used.memoryMb + wanted.memoryMb <= node.memoryMb - node.reserveMemoryMb &&
    used.cpus + wanted.cpus <= (node.cpus - node.reserveCpus) * cpuShare &&
    input.load.claimed[input.size] < slotsFor(input.node, input.size);
  return fits
    ? { admitted: true }
    : { admitted: false, position: input.waiting + 1 };
}

/**
 * How many unclaimed warm machines to keep: enough to cover the claims that arrive while a fresh
 * one starts, between a floor of 2 and a cap of 8 per runner (plan 6), and never more
 * than the size-s slots still free, so a warm machine never takes the room a claim needs (SR2).
 * Warm means started from the template and nothing else: no project, no identity, no egress. A
 * machine that was ever claimed is destroyed at its end and never comes back here (HX22).
 */
export function warmPoolTarget(input: {
  readonly node: string;
  readonly load: RunnerLoad;
  /** Claims a minute lately, from the runner's own count. */
  readonly claimsPerMinute?: number | undefined;
  /** How long a fresh machine takes to start, measured on the runner. */
  readonly startSeconds?: number | undefined;
}) {
  if (!isRunnerNode(input.node)) return 0;
  const node = runnerNodes[input.node];
  const used = usedOf({ claimed: input.load.claimed, warm: 0 });
  const freeMemory = node.memoryMb - node.reserveMemoryMb - used.memoryMb;
  const freeCpus = (node.cpus - node.reserveCpus) * cpuShare - used.cpus;
  const freeSmall = Math.max(
    0,
    Math.min(
      Math.floor(freeMemory / sizeResources.s.memoryMb),
      Math.floor(freeCpus / sizeResources.s.cpus),
      slotsFor(input.node, "s") - input.load.claimed.s
    )
  );
  const arriving = Math.ceil(
    ((input.claimsPerMinute ?? 0) / 60) * (input.startSeconds ?? 2)
  );
  const wanted = Math.min(8, Math.max(2, 2 + arriving));
  return Math.min(wanted, freeSmall);
}
