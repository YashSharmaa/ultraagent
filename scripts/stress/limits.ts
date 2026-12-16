/**
 * What each service in compose.yaml may use on a host of a given size (decision ST1), worked out
 * here so compose.yaml's defaults, `pnpm stress:limits` and the tests all read one plan.
 *
 * Memory: the host keeps a reserve for its own system and Docker (a tenth, and never under 512 MB),
 * and the rest is split by fixed shares, so the limits together never ask for more than the host
 * has and one service's leak ends that service, not the host. Swap is the same as memory, so a full
 * container is killed and restarted rather than left thrashing. A Node service's heap is what its
 * container has left once the memory outside the heap and a margin are taken off (RLY40), so the
 * heap fails with Node's own out-of-memory error, exits and is restarted, before the kernel kills
 * the process without a word. CPU: no container may take more than 90% of the host's CPUs, so the
 * host itself always answers, and under contention the agent and Postgres come first.
 */

export const serviceNames = [
  "postgres",
  "web",
  "agent",
  "scheduler",
  "browser",
  "ingress",
] as const;
export type ServiceName = (typeof serviceNames)[number];

/** compose.yaml's replicas, which the memory split has to cover. */
export const replicas: Readonly<Record<ServiceName, number>> = {
  postgres: 1,
  web: 1,
  agent: 2,
  scheduler: 1,
  browser: 1,
  ingress: 1,
};

/** Each one's share of what the reserve leaves, per replica. Together they are 99.5%. */
const shares: Readonly<Record<ServiceName, number>> = {
  postgres: 0.18,
  web: 0.09,
  agent: 0.145,
  scheduler: 0.125,
  browser: 0.29,
  ingress: 0.02,
};

/** Which run Node, and so get a heap limit. */
const nodeServices: ReadonlySet<ServiceName> = new Set([
  "web",
  "agent",
  "scheduler",
  "browser",
]);

/** Under contention: the agent and Postgres first, the browser after, the pages last. */
const cpuShares: Readonly<Record<ServiceName, number>> = {
  postgres: 1024,
  web: 256,
  agent: 1024,
  scheduler: 512,
  browser: 512,
  ingress: 512,
};

/**
 * Tasks (processes and threads) a container may have, the cgroup's own cap on a fork loop. A
 * Chromium has a dozen processes of 20 to 40 threads each, and the service allows four at once.
 */
const pidsLimits: Readonly<Record<ServiceName, number>> = {
  postgres: 512,
  web: 512,
  agent: 512,
  scheduler: 512,
  browser: 2048,
  ingress: 256,
};

/** The two sizes the founders stress first. Two and four CPUs is what such hosts come with. */
export const hostProfiles = {
  "4g": { memoryMb: 4096, cpus: 2 },
  "8g": { memoryMb: 8192, cpus: 4 },
} as const;

export interface Host {
  readonly memoryMb: number;
  readonly cpus: number;
}

interface ServiceLimits {
  readonly memoryMb: number;
  readonly cpus: number;
  readonly cpuShares: number;
  readonly pidsLimit: number;
  /** For a Node service, `--max-old-space-size`. */
  readonly heapMb?: number | undefined;
}

export interface LimitsPlan {
  readonly host: Host;
  readonly reserveMb: number;
  readonly services: Readonly<Record<ServiceName, ServiceLimits>>;
  /** What one browser's processes may hold together before the supervisor kills it. */
  readonly browserCapMb: number;
  /** How many browsers the service holds at once, so the container never meets its limit (VA10). */
  readonly browsersAtOnce: number;
  /**
   * Whether a browser here can hold a real store page (BR9's 2,048 MB, decision RH9). A host too
   * small for one keeps the plan it had, and `pnpm stress:limits` says it cannot browse real sites.
   */
  readonly storePages: boolean;
  /** Every replica of every service at its limit. */
  readonly totalMb: number;
}

/** What the browser service's own Node process needs, beside its browsers. */
const browserServiceOwnMb = 160;
/**
 * What one open browser holds in its container, with room for a heavier page than the one
 * measured: under Docker (2026-11-08) one browser on a made-up 300-row page took the browser
 * container from about 150 MB to 539 MB, and three took it to 934 MB (VA10).
 */
const browserOpenMb = 400;
/** Never less than a browser with one heavy page needs. */
const smallestBrowserCapMb = 384;
/**
 * What one browser needs for a real store page (decision BR9): a product page on a large Indian
 * store went past 432 MB, and past 976 MB, before it finished. The droplet path sizes for this.
 */
export const storePageMb = 2048;
/** The most real-store browsers one host's plan holds at once. */
const mostStoreBrowsers = 4;
/**
 * What every other service ran healthy on, idle, on the 4 GB plan under Docker (VA10): never less
 * than this, whatever the browser takes.
 */
/** Every service but the browser, which the plan sizes for a real store page. */
const otherServices = [
  "postgres",
  "web",
  "agent",
  "scheduler",
  "ingress",
] as const satisfies readonly Exclude<ServiceName, "browser">[];

const othersFloorMb: Readonly<Record<Exclude<ServiceName, "browser">, number>> =
  {
    postgres: 640,
    web: 320,
    agent: 512,
    scheduler: 448,
    ingress: 64,
  };

const roundDown = (value: number, step: number) =>
  Math.floor(value / step) * step;

/**
 * Each young-generation semi-space, pinned in every Node service's `NODE_OPTIONS` (RLY40). V8's
 * whole heap limit is the old space (`--max-old-space-size`) plus the young generation, three
 * semi-spaces (two, and the new large-object space of the same size). Left to itself, Node 24 picks
 * the semi-space from the memory it sees: measured in the image's `node:24-bookworm-slim` (Node
 * 24.22.3, 2026-12-04), `--max-old-space-size=912` gave a heap limit of 1,008 MB under a 1,312 MB
 * cgroup and 1,104 MB on an 8 GB machine. Pinned at 16 MB it is 960 MB on both.
 */
export const semiSpaceMb = 16;
/** What the young generation adds to the heap's limit, for the pinned semi-space. */
export const youngGenerationMb = 3 * semiSpaceMb;

/** `NODE_OPTIONS` for a Node service with this old-space ceiling. */
export function nodeOptionsOf(heapMb: number) {
  return `--max-old-space-size=${String(heapMb)} --max-semi-space-size=${String(semiSpaceMb)}`;
}

/** The Node services the outside-the-heap rule sizes (RLY40). The browser's is its own (below). */
const heapRuled = ["web", "agent", "scheduler"] as const;
type HeapRuled = (typeof heapRuled)[number];

/**
 * Memory a Node service holds outside its counted heap: code, Buffers, native memory, stacks and
 * the page cache the container is charged for. Measured on the live agent on 2026-12-04 as memory
 * minus heap used: 288 MB on a fresh process and 305 MB on the one the kernel killed. The scheduler
 * runs the same server and the same jobs; web is given the same until its own is read from
 * `resource.memory_bytes` less `resource.heap_bytes`, and raised only from a measurement.
 */
export const outsideHeapMb: Readonly<Record<HeapRuled, number>> = {
  web: 320,
  agent: 320,
  scheduler: 320,
};

/**
 * Room left between the heap's whole limit plus what is outside it and the container's limit: what
 * outside memory can grow by (Buffers of a large answer, held as text and parsed at once) while V8
 * runs its last-resort collection and fails with its own error.
 */
export const heapMarginMb = 192;

/**
 * The process's media workers at their ceiling (RLY56), outside the main heap and not in the 320
 * MB measured above, which was read on agents decoding no file: `mediaWorkersAtOnce` (2) workers
 * of every kind, each an old space of `maxWorkerHeapMb` (256), its pinned young space
 * (`workerYoungMb`, 16) and about 16 MB of its own isolate, in `adapters/media/local-media/worker.ts`
 * (`scripts/stress/tests/limits.test.ts` holds the two to the same figures). A decoder's own
 * buffers and the file's copy come on top, bounded by the media limits alone. Before RLY56 each
 * kind counted on its own, up to seven at once: about 2,000 MB.
 */
export const mediaWorkersMb = 2 * (256 + 16 + 16);

/** The services that run the media adapter's workers: the agents, and the scheduler's jobs. */
const mediaRunning = ["agent", "scheduler"] as const;

/**
 * The services whose heap at its whole limit, what is outside it and every media worker at its own
 * ceiling, together, are more than their container (RLY56): there, two hostile files decoded while
 * the heap is full can still have the kernel kill the process before Node fails by itself.
 */
export function mediaShort(plan: LimitsPlan) {
  return mediaRunning.filter((name) => {
    const limits = plan.services[name];
    return (
      limits.heapMb === undefined ||
      heapLimitMb(limits.heapMb) + outsideHeapMb[name] + mediaWorkersMb >
        limits.memoryMb
    );
  });
}

/**
 * The least heap each needs to run at all, what each ran healthy on, idle, on the 4 GB plan (VA10):
 * a container too small for the rule keeps it, and the plan names the service (`heapShort`).
 */
const heapFloorMb: Readonly<Record<HeapRuled, number>> = {
  web: 224,
  agent: 352,
  scheduler: 304,
};

/** A service's heap under the rule: its limit less what is outside, the margin and the young space. */
function ruledHeapMb(name: HeapRuled, memoryMb: number) {
  return Math.max(
    heapFloorMb[name],
    roundDown(
      memoryMb - outsideHeapMb[name] - heapMarginMb - youngGenerationMb,
      16
    )
  );
}

/** V8's whole heap limit for this old-space ceiling, with the pinned semi-space. */
export function heapLimitMb(heapMb: number) {
  return heapMb + youngGenerationMb;
}

/**
 * The Node services whose heap, at its limit, with what is outside it and the margin, does not fit
 * their container, so the kernel can kill them before Node fails by itself. A plan that names one
 * is too small for that service; the browser's own process is measured against the room the plan
 * keeps beside its browsers, which the kernel kills first (RLY41).
 */
export function heapShort(plan: LimitsPlan) {
  return heapRuled.filter((name) => {
    const limits = plan.services[name];
    return (
      limits.heapMb === undefined ||
      heapLimitMb(limits.heapMb) + outsideHeapMb[name] + heapMarginMb >
        limits.memoryMb
    );
  });
}

/**
 * What each service held at its highest under the beta gate's soak (20 made-up people for 30
 * minutes, its faults included) on a 4-vCPU Linux VM, read from `docker stats` every 5 s, with
 * limits large enough that nothing was killed (decision HS15; the 16 GB plan's for the agents and
 * the scheduler): the higher of two such soaks. The browser is people's looks and a held browser
 * on a light page, not a real store page, which the plan sizes for on its own (RH9). Under the
 * 8 GB plan's 640 MB agents and 544 MB scheduler the same load had the kernel kill them for memory
 * 65 times in 30 minutes.
 */
export const soakWorkingSetMb: Readonly<Record<ServiceName, number>> = {
  postgres: 664,
  web: 303,
  agent: 1032,
  scheduler: 1064,
  browser: 862,
  ingress: 48,
};

/** The services a plan gives less than the soak's load held, which that load would kill. */
export function belowSoakWorkingSet(plan: LimitsPlan) {
  return serviceNames.filter(
    (name) => plan.services[name].memoryMb < soakWorkingSetMb[name]
  );
}

/**
 * Room above the soak's working set that a Node service keeps wherever Postgres can spare it: a
 * quarter, the agents' own margin on the 16 GB plan (1,312 MB against 1,032). By shares alone the
 * scheduler kept 5% there (1,120 against 1,064) while Postgres held 664 of its 1,632, so the
 * difference moves from Postgres, which keeps at least twice its own working set (decision HX202).
 * On a smaller plan Postgres cannot spare it, and nothing moves.
 */
const soakHeadroom = 1.25;
const postgresKeepsTimes = 2;
const nodeServicesAboveSoak = ["agent", "scheduler", "web"] as const;

const roundUp = (value: number, step: number) => Math.ceil(value / step) * step;

/**
 * A service's heap: the rule's for the app's own servers; for the browser service, whose container
 * is sized for its browsers and where the kernel kills a Chromium before Node, 70% as before (RLY41).
 */
function heapOf(name: ServiceName, memoryMb: number) {
  if (!nodeServices.has(name)) return undefined;
  const ruled = heapRuled.find((one) => one === name);
  return ruled === undefined
    ? roundDown(memoryMb * 0.7, 16)
    : ruledHeapMb(ruled, memoryMb);
}

export function planLimits(host: Host): LimitsPlan {
  if (!(host.memoryMb >= 2048) || !(host.cpus >= 1)) {
    throw new Error("A host needs at least 2 GB of memory and one CPU.");
  }
  const reserveMb = Math.max(512, Math.ceil(host.memoryMb * 0.1));
  const budget = host.memoryMb - reserveMb;
  const cpus = Math.floor(host.cpus * 0.9 * 100) / 100;
  // A real store page first (decision RH9): as many 2 GB browsers as fit while every other
  // service keeps what it ran on, and the rest split by the same shares as before.
  const floorMb = otherServices.reduce(
    (sum, name) => sum + othersFloorMb[name] * replicas[name],
    0
  );
  const storeBrowsers = Math.min(
    mostStoreBrowsers,
    Math.floor((budget - floorMb - browserServiceOwnMb) / storePageMb)
  );
  const browserMb =
    storeBrowsers >= 1
      ? browserServiceOwnMb + storeBrowsers * storePageMb
      : undefined;
  const otherShares = 1 - shares.browser - 0.005;
  const limitsOf = (name: ServiceName): ServiceLimits => {
    const memoryMb =
      browserMb === undefined
        ? roundDown(budget * shares[name], 16)
        : name === "browser"
          ? browserMb
          : roundDown(((budget - browserMb) * shares[name]) / otherShares, 16);
    return {
      memoryMb,
      cpus,
      cpuShares: cpuShares[name],
      pidsLimit: pidsLimits[name],
      heapMb: heapOf(name, memoryMb),
    };
  };
  const services: Record<ServiceName, ServiceLimits> = {
    postgres: limitsOf("postgres"),
    web: limitsOf("web"),
    agent: limitsOf("agent"),
    scheduler: limitsOf("scheduler"),
    browser: limitsOf("browser"),
    ingress: limitsOf("ingress"),
  };
  for (const name of nodeServicesAboveSoak) {
    const wantedMb = roundUp(soakWorkingSetMb[name] * soakHeadroom, 16);
    const moreMb = (wantedMb - services[name].memoryMb) * replicas[name];
    const postgresMb = services.postgres.memoryMb - moreMb;
    if (
      moreMb <= 0 ||
      postgresMb < soakWorkingSetMb.postgres * postgresKeepsTimes
    ) {
      continue;
    }
    services.postgres = { ...services.postgres, memoryMb: postgresMb };
    services[name] = {
      ...services[name],
      memoryMb: wantedMb,
      heapMb: heapOf(name, wantedMb),
    };
  }
  const browserCapMb =
    browserMb === undefined
      ? Math.max(
          smallestBrowserCapMb,
          roundDown((services.browser.memoryMb - browserServiceOwnMb) / 2, 16)
        )
      : storePageMb;
  const totalMb = serviceNames.reduce(
    (sum, name) => sum + services[name].memoryMb * replicas[name],
    0
  );
  const browsersAtOnce =
    browserMb === undefined
      ? Math.max(
          1,
          Math.floor(
            (services.browser.memoryMb - browserServiceOwnMb) / browserOpenMb
          )
        )
      : storeBrowsers;
  return {
    host,
    reserveMb,
    services,
    browserCapMb,
    browsersAtOnce,
    totalMb,
    storePages: browserMb !== undefined,
  };
}

/** The variable compose.yaml reads for one limit of one service. */
function variableOf(name: ServiceName, limit: "MEMORY" | "CPUS" | "HEAP_MB") {
  return `${name.toUpperCase()}_${limit}`;
}

/** Lines for `.env`, so compose.yaml runs this plan. */
export function envLines(plan: LimitsPlan) {
  const lines: string[] = [];
  for (const name of serviceNames) {
    const limits = plan.services[name];
    lines.push(
      `${variableOf(name, "MEMORY")}=${String(limits.memoryMb)}m`,
      `${variableOf(name, "CPUS")}=${String(limits.cpus)}`
    );
    if (limits.heapMb !== undefined) {
      lines.push(`${variableOf(name, "HEAP_MB")}=${String(limits.heapMb)}`);
    }
  }
  lines.push(
    `BROWSER_MEMORY_CAP_MB=${String(plan.browserCapMb)}`,
    `BROWSER_MAX_OPEN=${String(plan.browsersAtOnce)}`
  );
  return lines;
}

/**
 * The same limits on one container started by hand with `docker run`, as a rehearsal of one
 * service would be. `--restart on-failure` brings it back after any exit but a clean one, the
 * kernel's out-of-memory kill (exit 137) included, and cannot go with `--rm`.
 */
export function dockerRunFlags(plan: LimitsPlan, name: ServiceName) {
  const limits = plan.services[name];
  return [
    `--memory=${String(limits.memoryMb)}m`,
    `--memory-swap=${String(limits.memoryMb)}m`,
    `--cpus=${String(limits.cpus)}`,
    `--cpu-shares=${String(limits.cpuShares)}`,
    `--pids-limit=${String(limits.pidsLimit)}`,
    "--restart=on-failure",
    "--ulimit=core=0",
    ...(limits.heapMb === undefined
      ? []
      : [`--env=NODE_OPTIONS=${nodeOptionsOf(limits.heapMb)}`]),
    ...(name === "browser"
      ? [
          "--shm-size=1g",
          `--env=BROWSER_MEMORY_CAP_MB=${String(plan.browserCapMb)}`,
          `--env=BROWSER_MAX_OPEN=${String(plan.browsersAtOnce)}`,
          "--env=BROWSER_REAP_ORPHANS=1",
          "--cap-drop=ALL",
          "--cap-add=SYS_CHROOT",
          // Under Docker Engine's default seccomp no browser starts its sandbox; compose.yaml's
          // browser runs under this profile (decisions HS11, RN11). Run from the repository root.
          "--security-opt=seccomp=deploy/seccomp/chromium.json",
        ]
      : []),
  ];
}

/** "4g", "8g", "6144m" or "6", as a number of megabytes. */
export function memoryMbOf(text: string) {
  const match = /^(\d+(?:\.\d+)?)\s*([gm]?)b?$/iu.exec(text.trim());
  if (!match) throw new Error(`Not a size: ${text}`);
  const value = Number(match[1]);
  return match[2]?.toLowerCase() === "m" ? value : value * 1024;
}
