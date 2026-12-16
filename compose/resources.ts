/**
 * What each service uses, measured in production (observability plan 3.6, 3.7; OV28, OV30).
 *
 * - Every Node service samples itself every 15 seconds: its container's memory against its limit,
 *   its out-of-memory kills and CPU time from cgroup v2, its heap, its event loop's p99 delay and
 *   the bytes through its own network interface. Once a minute it writes one point per series: a
 *   gauge as the minute's highest, a counter as the minute's change. Peaks survive that way, and
 *   each look's memory is the cgroup's high-water mark since the look before, where the kernel
 *   keeps one (`memory.peak`), so a spike between two looks is seen (RLY43). Each look also goes on
 *   the boot row, so the start after a death reads the last 15 seconds, not the last minute.
 * - The scheduler also samples what no one service can see: the database (sizes by class,
 *   connections by state, cache hits, deadlocks), the queue's due jobs and its oldest wait, the
 *   disk, the browser service's supervisor, how many turns, jobs and browsers are open at once,
 *   and the `postgres` and `ingress` cgroup slices, read-only. Every 15 seconds it also reads each
 *   Node service's slice for out-of-memory kills: a slice outlives its containers, so a kill that
 *   took a whole container, and with it that container's own counter, is still counted (RLY42).
 * - There is no Docker API anywhere here. An inspect answer carries every container's
 *   environment, and ours holds every secret (3.6, D6).
 *
 * Every label is a class, a replica's code, a state or a market. Never a path, a host, a person.
 */
import { readFileSync, statfsSync } from "node:fs";
import { hostname } from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import type { BrowserHealth, ServiceResources } from "@core/ports/browser";
import type { TelemetryFields } from "@core/ports/telemetry";
import type { MetricName } from "@core/ports/telemetry";
import type {
  DatabaseReading,
  LoadReading,
  QueueReading,
} from "@db/services/resources";

/** The services that report, each under its own class (3.6). */
export const serviceClasses = [
  "agent",
  "scheduler",
  "web",
  "browser",
  "postgres",
  "ingress",
] as const;
export type ServiceClass = (typeof serviceClasses)[number];

const sampleEveryMs = 15_000;
const writeEveryMs = 60_000;
const ownCgroup = "/sys/fs/cgroup";
/**
 * Where the scheduler sees the host's `oi.slice`, mounted read-only (J9). Each service runs under
 * `oi-<service>.slice` there, by `cgroup_parent` in compose.yaml.
 */
const sliceMount = "/run/oi-slices";

/** A container's own numbers, from its cgroup v2 files. Undefined where a file is not there. */
export interface CgroupReading {
  readonly memoryBytes?: number | undefined;
  readonly memoryLimitBytes?: number | undefined;
  /** Kills by the kernel's out-of-memory handler, ever. A counter. */
  readonly oomKills?: number | undefined;
  /** The cgroup's highest memory since it was made (`memory.peak`, Linux 5.19 on). */
  readonly memoryPeakBytes?: number | undefined;
  /** CPU time used, ever. A counter. */
  readonly cpuSeconds?: number | undefined;
}

function readNumberFile(path: string) {
  try {
    const raw = readFileSync(path, "utf8").trim();
    if (raw === "max") return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** One `key value` line from a flat-keyed cgroup file such as `cpu.stat`. */
function readKeyed(path: string, key: string) {
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const [name, value] = line.trim().split(/\s+/u);
      if (name === key) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * A cgroup's memory, its limit, its out-of-memory kills and its CPU time. The browser service's
 * own `containerMemoryMb()` read only the limit; it reads it from here now.
 */
export function readCgroup(dir = ownCgroup): CgroupReading {
  const usage = readKeyed(`${dir}/cpu.stat`, "usage_usec");
  return {
    memoryBytes: readNumberFile(`${dir}/memory.current`),
    memoryLimitBytes: readNumberFile(`${dir}/memory.max`),
    oomKills: readKeyed(`${dir}/memory.events`, "oom_kill"),
    cpuSeconds: usage === undefined ? undefined : usage / 1e6,
    memoryPeakBytes: readNumberFile(`${dir}/memory.peak`),
  };
}

/**
 * One look's memory: the cgroup's high-water mark where it rose since the look before, so a spike
 * that came and went between two looks still counts, and the memory now otherwise (RLY43). The
 * mark is the cgroup's whole life's, so one that did not rise says nothing about this interval.
 */
export function highWaterOf(
  current: number | undefined,
  peak: number | undefined,
  peakBefore: number | undefined
) {
  if (peak === undefined || (peakBefore !== undefined && peak <= peakBefore)) {
    return current;
  }
  return Math.max(current ?? 0, peak);
}

/**
 * Bytes in and out of the container's own network namespace, every interface but loopback. This
 * stands in for egress: it includes the bridge to Postgres, and the droplet bills only outbound.
 */
export function readNetwork(path = "/proc/self/net/dev") {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  let rx = 0;
  let tx = 0;
  for (const line of text.split("\n").slice(2)) {
    const [name, rest] = line.split(":");
    if (!name || rest === undefined || name.trim() === "lo") continue;
    const fields = rest.trim().split(/\s+/u).map(Number);
    rx += fields[0] ?? 0;
    tx += fields[8] ?? 0;
  }
  return { rx, tx };
}

/** A replica's code from its container's host name, such as `agent-3f2a9c1b8d7e`. Never a person. */
export function instanceCodeOf(serviceClass: ServiceClass, host = hostname()) {
  const cleaned = host
    .toLowerCase()
    .replaceAll(/[^a-z0-9_.-]+/gu, "-")
    .replace(/^[^a-z0-9]+/u, "");
  const code = cleaned.startsWith(`${serviceClass}-`)
    ? cleaned
    : `${serviceClass}-${cleaned || "1"}`;
  return code.slice(0, 64);
}

/** One look at a process and its container. */
export interface Sample extends CgroupReading {
  readonly heapBytes?: number | undefined;
  readonly heapLimitBytes?: number | undefined;
  readonly eventLoopP99Ms?: number | undefined;
  readonly rxBytes?: number | undefined;
  readonly txBytes?: number | undefined;
}

/** What one minute of samples comes to. */
export interface MinuteFigures {
  readonly memoryBytes?: number | undefined;
  readonly memoryLimitBytes?: number | undefined;
  readonly heapBytes?: number | undefined;
  readonly eventLoopP99Ms?: number | undefined;
  readonly cpuSeconds?: number | undefined;
  readonly oomKills?: number | undefined;
  readonly rxBytes?: number | undefined;
  readonly txBytes?: number | undefined;
  /** The highest share of the heap's limit, and of the container's, this minute. */
  readonly heapRatio?: number | undefined;
  readonly memoryRatio?: number | undefined;
}

function highest(values: readonly (number | undefined)[]) {
  const known = values.filter((value): value is number => value !== undefined);
  return known.length === 0 ? undefined : Math.max(...known);
}

/** A counter's change since the last minute, never below zero (a restarted cgroup starts over). */
function change(now: number | undefined, before: number | undefined) {
  if (now === undefined) return undefined;
  if (before === undefined) return undefined;
  return now >= before ? now - before : now;
}

/**
 * A minute's samples as one figure each (OV30): gauges at their highest, counters as their change
 * since the last sample of the minute before. The first minute has no change to say.
 */
export function minuteOf(
  samples: readonly Sample[],
  before: Sample | undefined
): MinuteFigures {
  const last = samples.at(-1);
  const ratios = (
    pick: (sample: Sample) => [number | undefined, number | undefined]
  ) =>
    highest(
      samples.map((sample) => {
        const [used, limit] = pick(sample);
        return used === undefined || !limit ? undefined : used / limit;
      })
    );
  return {
    memoryBytes: highest(samples.map((sample) => sample.memoryBytes)),
    memoryLimitBytes: highest(samples.map((sample) => sample.memoryLimitBytes)),
    heapBytes: highest(samples.map((sample) => sample.heapBytes)),
    eventLoopP99Ms: highest(samples.map((sample) => sample.eventLoopP99Ms)),
    cpuSeconds: change(last?.cpuSeconds, before?.cpuSeconds),
    oomKills: change(last?.oomKills, before?.oomKills),
    rxBytes: change(last?.rxBytes, before?.rxBytes),
    txBytes: change(last?.txBytes, before?.txBytes),
    heapRatio: ratios((sample) => [sample.heapBytes, sample.heapLimitBytes]),
    memoryRatio: ratios((sample) => [
      sample.memoryBytes,
      sample.memoryLimitBytes,
    ]),
  };
}

type Emit = (name: MetricName, value: number, labels: TelemetryFields) => void;

/** One minute's figures as points, one per series, labelled by class and replica only. */
export function emitMinute(
  emit: Emit,
  figures: MinuteFigures,
  labels: { readonly class: string; readonly instance: string }
) {
  const series: readonly (readonly [
    MetricName,
    number | undefined,
    string?,
  ])[] = [
    ["resource.memory_bytes", figures.memoryBytes],
    ["resource.memory_limit_bytes", figures.memoryLimitBytes],
    ["resource.heap_bytes", figures.heapBytes],
    ["resource.event_loop_p99_ms", figures.eventLoopP99Ms],
    ["resource.cpu_seconds", figures.cpuSeconds],
    ["resource.oom_kills", figures.oomKills],
    ["network.bytes", figures.rxBytes, "rx"],
    ["network.bytes", figures.txBytes, "tx"],
  ];
  for (const [name, value, kind] of series) {
    if (value === undefined) continue;
    emit(name, value, { ...labels, kind });
  }
}

/** One look's nearness to the heap's limit and the container's, for the boot row (RLY43). */
export interface LookRatios {
  readonly heapRatio?: number | undefined;
  readonly memoryRatio?: number | undefined;
}

const ratioOf = (used: number | undefined, limit: number | undefined) =>
  used === undefined || !limit ? undefined : used / limit;

export interface ResourceSampler {
  /** What the service reports about itself through a health route, as `ServiceResources`. */
  latest(): ServiceResources;
  /** The last whole minute. */
  lastMinute(): MinuteFigures | undefined;
  /** One look now, as the timer takes every 15 seconds. */
  look(): void;
  stop(): void;
}

/**
 * This process, every 15 seconds, written once a minute through `emit` (or only kept, for the
 * browser service, which reports through its health route and has no hub of its own).
 */
export function startResourceSampler(options: {
  readonly serviceClass: ServiceClass;
  readonly instance?: string | undefined;
  readonly emit?: Emit | undefined;
  /** After each minute is written. */
  readonly onMinute?: ((figures: MinuteFigures) => void) | undefined;
  /** After each look, every 15 seconds: the boot row's heartbeat (RLY43). */
  readonly onLook?: ((ratios: LookRatios) => void) | undefined;
  readonly cgroupDir?: string | undefined;
  readonly netDevPath?: string | undefined;
  readonly now?: (() => number) | undefined;
  /** Left out, the timer runs; a test calls `look` itself. */
  readonly timers?: boolean | undefined;
}): ResourceSampler {
  const now = options.now ?? Date.now;
  const instance = options.instance ?? instanceCodeOf(options.serviceClass);
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  let samples: Sample[] = [];
  let before: Sample | undefined;
  let last: Sample | undefined;
  let lastMinute: MinuteFigures | undefined;
  let lastWrite = now();
  let peakBefore: number | undefined;

  const sample = (): Sample => {
    const cgroup = readCgroup(options.cgroupDir);
    const network = readNetwork(options.netDevPath);
    const p99 = loop.percentile(99);
    loop.reset();
    const heap = getHeapStatistics();
    const memoryBytes = highWaterOf(
      cgroup.memoryBytes,
      cgroup.memoryPeakBytes,
      peakBefore
    );
    peakBefore = cgroup.memoryPeakBytes ?? peakBefore;
    return {
      ...cgroup,
      memoryBytes,
      heapBytes: process.memoryUsage().heapUsed,
      heapLimitBytes: heap.heap_size_limit,
      // Nanoseconds in, milliseconds out. Zero samples reads as no figure, not as no delay.
      eventLoopP99Ms: Number.isFinite(p99) && p99 > 0 ? p99 / 1e6 : undefined,
      rxBytes: network?.rx,
      txBytes: network?.tx,
    };
  };

  /** One look; and once a minute has passed, that minute written. */
  const tick = () => {
    try {
      last = sample();
    } catch {
      // A sample that could not be read is a minute without a figure, never a crash.
      return;
    }
    samples.push(last);
    options.onLook?.({
      heapRatio: ratioOf(last.heapBytes, last.heapLimitBytes),
      memoryRatio: ratioOf(last.memoryBytes, last.memoryLimitBytes),
    });
    if (now() - lastWrite < writeEveryMs) return;
    lastWrite = now();
    const figures = minuteOf(samples, before);
    before = samples.at(-1);
    samples = [];
    lastMinute = figures;
    if (options.emit) {
      emitMinute(options.emit, figures, {
        class: options.serviceClass,
        instance,
      });
    }
    options.onMinute?.(figures);
  };
  const timer =
    options.timers === false ? undefined : setInterval(tick, sampleEveryMs);
  timer?.unref();
  return {
    look: tick,
    latest: () => ({
      instance,
      memoryBytes: lastMinute?.memoryBytes ?? last?.memoryBytes,
      memoryLimitBytes: lastMinute?.memoryLimitBytes ?? last?.memoryLimitBytes,
      oomKills: last?.oomKills,
      cpuSeconds: last?.cpuSeconds,
      heapBytes: lastMinute?.heapBytes ?? last?.heapBytes,
      eventLoopP99Ms: lastMinute?.eventLoopP99Ms ?? last?.eventLoopP99Ms,
      networkRxBytes: last?.rxBytes,
      networkTxBytes: last?.txBytes,
    }),
    lastMinute: () => lastMinute,
    stop: () => {
      if (timer) clearInterval(timer);
      loop.disable();
    },
  };
}

/**
 * Free bytes on the disk under this path, for an unprivileged process, and that free space as a
 * share of the disk, which AL10 reads (`diskFreeUnder`; cold audit 82).
 */
function diskFree(path = "/") {
  try {
    const stats = statfsSync(path);
    return {
      bytes: stats.bavail * stats.bsize,
      share: stats.blocks > 0 ? stats.bavail / stats.blocks : undefined,
    };
  } catch {
    return undefined;
  }
}

/** A cgroup slice the scheduler reads for a service with no Node process of its own. */
export interface SliceSource {
  readonly serviceClass: Extract<ServiceClass, "postgres" | "ingress">;
  readonly instance: string;
  readonly dir: string;
}

/** A Node service's slice, read for its out-of-memory kills alone (RLY42). */
export interface NodeSlice {
  readonly serviceClass: Exclude<ServiceClass, "postgres" | "ingress">;
  readonly dir: string;
}

/** Every Node service's slice, where `oi.slice` is mounted. */
function defaultNodeSlices(mount = sliceMount): readonly NodeSlice[] {
  return (["agent", "scheduler", "web", "browser"] as const).map(
    (serviceClass) => ({
      serviceClass,
      dir: `${mount}/oi-${serviceClass}.slice`,
    })
  );
}

/**
 * Kills the kernel made for memory in a slice, by class, so the start after one is classed `memory`
 * (RLY42). A restarted replica's boot row is written after its kill is seen, or before; either
 * way the marker asks again each look until the kills are matched to starts or 5 minutes pass.
 */
export function createMemoryEndMarker(options: {
  /**
   * Classes up to `count` starts of this class since `since`, none of `claimed`, as memory ends;
   * the ids it matched.
   */
  readonly mark: (input: {
    readonly serviceClass: string;
    readonly since: Date;
    readonly count: number;
    readonly claimed: readonly string[];
  }) => Promise<readonly string[]>;
  readonly now?: (() => number) | undefined;
  readonly onError?: ((cause: unknown) => void) | undefined;
}) {
  const now = options.now ?? Date.now;
  /** A kill is seen up to one look after it; a start after it is at least that recent. */
  const lookBackMs = 2 * sampleEveryMs;
  const giveUpMs = 5 * 60_000;
  const pending: { serviceClass: string; seenAt: number; count: number }[] = [];
  /**
   * Starts already matched to a kill, and when: two kills seen a look apart (both agents, given
   * the same read) must take two starts, never the first one twice. Kept as long as a kill waits.
   */
  const claimed = new Map<string, number>();
  let running: Promise<void> | undefined;
  const settle = async () => {
    for (const entry of pending) {
      if (entry.count <= 0) continue;
      /* oxlint-disable-next-line eslint/no-await-in-loop -- One class at a time, a few at most. */
      const found = await options.mark({
        serviceClass: entry.serviceClass,
        since: new Date(entry.seenAt - lookBackMs),
        count: entry.count,
        claimed: [...claimed.keys()],
      });
      for (const id of found) claimed.set(id, now());
      entry.count -= found.length;
    }
    const at = now();
    for (const [id, when] of claimed) {
      if (at - when > giveUpMs + lookBackMs) claimed.delete(id);
    }
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const entry = pending[index];
      if (entry && (entry.count <= 0 || at - entry.seenAt > giveUpMs)) {
        pending.splice(index, 1);
      }
    }
  };
  return {
    /** Kills seen on a class's slice at this look. */
    noteKills(serviceClass: string, count: number) {
      if (count > 0) pending.push({ serviceClass, seenAt: now(), count });
    },
    /** Matches what is waiting to starts written since; one pass at a time. */
    settle() {
      if (pending.length === 0) return Promise.resolve();
      running ??= settle()
        .catch((cause: unknown) => {
          options.onError?.(cause);
        })
        .finally(() => {
          running = undefined;
        });
      return running;
    },
    waiting: () => pending.reduce((sum, entry) => sum + entry.count, 0),
  };
}

/** The two slices, where `oi.slice` is mounted. A slice that isn't there is "not measured". */
function defaultSlices(mount = sliceMount): readonly SliceSource[] {
  return [
    {
      serviceClass: "postgres",
      instance: "postgres-1",
      dir: `${mount}/oi-postgres.slice`,
    },
    {
      serviceClass: "ingress",
      instance: "ingress-1",
      dir: `${mount}/oi-ingress.slice`,
    },
  ];
}

export interface ClusterReadings {
  readonly database: () => Promise<DatabaseReading>;
  readonly queue: () => Promise<QueueReading | undefined>;
  readonly load: (now: number) => Promise<LoadReading>;
  /** The browser service's supervisor and its own figures, through the port's `health()`. */
  readonly browser?: (() => Promise<BrowserHealth | undefined>) | undefined;
}

/** Gauges kept at their highest across the minute's samples, by series and labels. */
class Highest {
  readonly #values = new Map<
    string,
    { name: MetricName; labels: TelemetryFields; value: number }
  >();

  note(name: MetricName, value: number, labels: TelemetryFields = {}) {
    const key = `${name}\n${JSON.stringify(labels)}`;
    const before = this.#values.get(key);
    if (!before || value > before.value) {
      this.#values.set(key, { name, labels, value });
    }
  }

  drain(emit: Emit) {
    for (const { name, value, labels } of this.#values.values()) {
      emit(name, value, labels);
    }
    this.#values.clear();
  }
}

/**
 * The scheduler's view of everything shared: load gauges every 15 seconds and their minute's
 * highest written; the database, the queue, the disk, the slices and the browser service once a
 * minute. Counters are written as their change since the last minute.
 */
export function startClusterSampler(options: {
  readonly emit: Emit;
  readonly readings: ClusterReadings;
  readonly now?: (() => number) | undefined;
  readonly slices?: readonly SliceSource[] | undefined;
  /** Each Node service's slice, read each look for kills that outlive a container (RLY42). */
  readonly nodeSlices?: readonly NodeSlice[] | undefined;
  /** Kills seen on a Node service's slice at this look: its next start is a memory end. */
  readonly onMemoryKills?:
    | ((serviceClass: NodeSlice["serviceClass"], kills: number) => void)
    | undefined;
  /** After each look, every 15 seconds: kills not yet matched to a start are asked about again. */
  readonly onLook?: (() => Promise<void> | undefined) | undefined;
  readonly diskPath?: string | undefined;
  /** Left out, the timers run; a test calls `sample` and `minute` itself. */
  readonly timers?: boolean | undefined;
  readonly onError?: ((where: string, cause: unknown) => void) | undefined;
}) {
  const now = options.now ?? Date.now;
  const slices = options.slices ?? defaultSlices();
  const nodeSlices = options.nodeSlices ?? defaultNodeSlices();
  /** The classes whose slice was read: their kills are counted there and nowhere else. */
  const slicesRead = new Set<ServiceClass>();
  const gauges = new Highest();
  const previous = new Map<string, number>();
  const counted = (key: string, total: number | undefined) => {
    if (total === undefined) return undefined;
    const before = previous.get(key);
    previous.set(key, total);
    return change(total, before);
  };
  const failed = (where: string) => (cause: unknown) => {
    options.onError?.(where, cause);
    return undefined;
  };

  /**
   * Every 15 seconds: each Node service's slice's kills since the look before, written at once as
   * `resource.oom_kills` for its class (AL10 pages on any), and handed on for the boot row. The
   * first look after the scheduler starts has nothing to compare with and says nothing.
   */
  const sliceKills = () => {
    for (const slice of nodeSlices) {
      const total = readKeyed(`${slice.dir}/memory.events`, "oom_kill");
      if (total === undefined) continue;
      slicesRead.add(slice.serviceClass);
      const kills = counted(`${slice.dir}.oom_kill`, total);
      if (kills === undefined || kills <= 0) continue;
      options.emit("resource.oom_kills", kills, {
        class: slice.serviceClass,
        instance: `${slice.serviceClass}-slice`,
      });
      options.onMemoryKills?.(slice.serviceClass, kills);
    }
  };

  /** Every 15 seconds: what is open at once, and the slices' kills. */
  const sample = async () => {
    sliceKills();
    void Promise.resolve()
      .then(() => options.onLook?.())
      .catch(failed("look"));
    const [load, browser] = await Promise.all([
      options.readings.load(now()).catch(failed("load")),
      options.readings.browser?.().catch(failed("browser")),
    ]);
    if (load) {
      for (const [market, n] of Object.entries(load.turnsInFlight)) {
        gauges.note("load.turns_in_flight", n, { market });
      }
      for (const task of load.tasksRunning) {
        gauges.note("load.tasks_running", task.running, {
          market: task.market,
          kind: task.kind,
        });
      }
    }
    if (browser) {
      gauges.note("load.browsers_open", browser.browsers);
      gauges.note("browser.open", browser.browsers);
      gauges.note("browser.memory_bytes", browser.memoryBytes, {
        kind: "total",
      });
      gauges.note("browser.memory_bytes", browser.largestBrowserBytes, {
        kind: "largest",
      });
    }
    return browser;
  };

  /** Once a minute: the gauges' highest, and everything read once a minute. */
  const minute = async () => {
    const browser = await sample();
    gauges.drain(options.emit);
    const [database, queue] = await Promise.all([
      options.readings.database().catch(failed("database")),
      options.readings.queue().catch(failed("queue")),
    ]);
    if (database) {
      for (const [kind, bytes] of Object.entries(database.bytes)) {
        options.emit("db.bytes", bytes, { class: kind });
      }
      for (const [state, n] of Object.entries(database.connections)) {
        options.emit("db.connections", n, { state });
      }
      if (database.cacheHitRatio !== undefined) {
        options.emit("db.cache_hit_ratio", database.cacheHitRatio, {});
      }
      const deadlocks = counted("db.deadlocks", database.deadlocks);
      if (deadlocks !== undefined) options.emit("db.deadlocks", deadlocks, {});
    }
    if (queue) {
      options.emit("queue.due", queue.due, {});
      options.emit("queue.oldest_seconds", queue.oldestSeconds, {});
    }
    const free = diskFree(options.diskPath);
    if (free !== undefined) {
      options.emit("host.disk_free_bytes", free.bytes, {});
      if (free.share !== undefined) {
        options.emit("host.disk_free_share", free.share, {});
      }
    }
    if (browser) {
      for (const [reason, total] of Object.entries(browser.killed)) {
        const kills = counted(`browser.kills.${reason}`, total);
        if (kills !== undefined) {
          options.emit("browser.kills", kills, { kind: reason });
        }
      }
      const own = browser.service;
      if (own) {
        const ownKills = counted(`browser.oom.${own.instance}`, own.oomKills);
        emitMinute(
          options.emit,
          {
            memoryBytes: own.memoryBytes,
            memoryLimitBytes: own.memoryLimitBytes,
            heapBytes: own.heapBytes,
            eventLoopP99Ms: own.eventLoopP99Ms,
            cpuSeconds: counted(`browser.cpu.${own.instance}`, own.cpuSeconds),
            // Its slice holds every kill in it, the container's own counter's too (RLY42).
            oomKills: slicesRead.has("browser") ? undefined : ownKills,
            rxBytes: counted(`browser.rx.${own.instance}`, own.networkRxBytes),
            txBytes: counted(`browser.tx.${own.instance}`, own.networkTxBytes),
          },
          { class: "browser", instance: own.instance }
        );
      }
    }
    for (const slice of slices) {
      const reading = readCgroup(slice.dir);
      if (reading.memoryBytes === undefined) continue;
      emitMinute(
        options.emit,
        {
          memoryBytes: reading.memoryBytes,
          memoryLimitBytes: reading.memoryLimitBytes,
          cpuSeconds: counted(`${slice.dir}.cpu`, reading.cpuSeconds),
          oomKills: counted(`${slice.dir}.oom`, reading.oomKills),
        },
        { class: slice.serviceClass, instance: slice.instance }
      );
    }
  };

  const timers: ReturnType<typeof setInterval>[] = [];
  if (options.timers !== false) {
    let lastMinute = now();
    const sampling = setInterval(() => {
      if (now() - lastMinute >= writeEveryMs) {
        lastMinute = now();
        void minute();
      } else {
        void sample();
      }
    }, sampleEveryMs);
    sampling.unref();
    timers.push(sampling);
  }
  return {
    sample,
    minute,
    stop: () => {
      for (const timer of timers) clearInterval(timer);
    },
  };
}
