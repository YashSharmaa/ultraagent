/**
 * The browser service's own composition (decision BW15): local-chromium, served to the agent copies
 * by the pod adapter's service. It is the one place a production Chromium is made, so a browser one
 * copy opened can be driven from any other. It answers only `/internal/browser/*` with the shared
 * secret, logs no request, and on SIGTERM takes no new browser, ends every live view and closes
 * every browser before it exits.
 *
 * Its supervisor (decision ST2) looks at the process table every 5 seconds, from outside every port
 * call: a browser whose processes hold more than `BROWSER_MEMORY_CAP_MB` together, or that runs one
 * CPU over `BROWSER_CPU_PERCENT` for a minute, is killed, and with `BROWSER_REAP_ORPHANS=1`, as in
 * the container, so is a Chromium a dead service left behind. compose.yaml caps the container's
 * memory and processes beneath that.
 */
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserPort } from "@core/ports/browser";
import { browserPodDefinition } from "@adapters/browser/browser-pod/definition";
import { localChromiumDefinition } from "@adapters/browser/local-chromium/definition";
import { serveBrowserPort } from "@adapters/browser/browser-pod/service";
import {
  createSupervisor,
  procTable,
  psTable,
} from "@adapters/browser/browser-pod/supervisor";
import type { ReadProcesses } from "@adapters/browser/browser-pod/supervisor";

export type { ProcessRow } from "@adapters/browser/browser-pod/supervisor";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";
import { pinnedEgress } from "./egress";
import { readCgroup, startResourceSampler } from "./resources";

/**
 * What one browser may hold when the deployment does not say (decision BR9, revising ST1's 768): a
 * real store's page took more than 768 MB and was killed 2 of 2 times (valisetta.example, wave 3d V),
 * and opened at 2048. The cap stops a runaway browser and reserves nothing; a container's own plan
 * (`pnpm stress:limits`) still sets what fits in it.
 */
const defaultMemoryCapMb = 2048;
const defaultCpuPercent = 90;
const checkEveryMs = 5000;
/** A minute running, at one look every 5 seconds. */
const cpuStrikes = 12;
/** Past local-chromium's longest idle allowance (an hour), so this only catches what it missed. */
const idleMs = 65 * 60 * 1000;

function numberFrom(name: string, fallback: number) {
  const value = Number(readEnvironmentVariable(name) ?? fallback);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * How many browsers this service holds at once: `BROWSER_MAX_OPEN`, or what its container's memory
 * holds at about 400 MB a browser, with the service's own share kept back (decision VA10). Under
 * Docker a 1 GiB container held 3 browsers on a made-up 300-row page and was killed at the 4th.
 */
function browsersAtOnce() {
  const set = Number(readEnvironmentVariable("BROWSER_MAX_OPEN"));
  if (Number.isInteger(set) && set > 0) return set;
  const limitMb = containerMemoryMb();
  if (limitMb === undefined) return undefined;
  return Math.max(1, Math.floor((limitMb - serviceOwnMb) / browserOpenMb));
}

/** What the browser service's own Node process holds beside its browsers. */
const serviceOwnMb = 160;
/** What one open browser holds, with room to spare, as `scripts/stress/limits.ts` plans it. */
const browserOpenMb = 400;

/** This container's memory limit, from cgroup v2 through the shared reader, or none outside one. */
function containerMemoryMb() {
  const bytes = readCgroup().memoryLimitBytes;
  return bytes === undefined ? undefined : Math.floor(bytes / 1024 / 1024);
}

/** The supervisor's limits, as this process's environment sets them. */
function supervisionLimits() {
  return {
    browserMemoryBytes:
      numberFrom("BROWSER_MEMORY_CAP_MB", defaultMemoryCapMb) * 1024 * 1024,
    cpuPercent: numberFrom("BROWSER_CPU_PERCENT", defaultCpuPercent),
    cpuStrikes,
    reapOrphans: readEnvironmentVariable("BROWSER_REAP_ORPHANS") === "1",
    profilePrefix: join(tmpdir(), profileStart),
  };
}

/** Where each browser's profile folder is made, and the start of its name (`local-chromium`). */
const profileStart = "browser-";

/**
 * Deletes every browser profile folder in this folder (cold audit 11): at the service's start no
 * browser of it exists yet, so a folder there was left by a crash or a kill, with its cookies.
 * Run only where nothing else on the host runs Chromium (`BROWSER_REAP_ORPHANS`, the container).
 */
export async function sweepStaleProfiles(dir: string) {
  const names = await readdir(dir).catch(() => []);
  await Promise.all(
    names
      .filter((name) => name.startsWith(profileStart))
      .map((name) =>
        rm(join(dir, name), { recursive: true, force: true }).catch(
          () => undefined
        )
      )
  );
}

/** This host's process table: `/proc` on Linux, `ps` elsewhere. For `pnpm stress:run` too. */
export function hostProcessTable(): ReadProcesses {
  return existsSync("/proc/self/stat")
    ? procTable()
    : psTable(process.platform);
}

/** An agent copy's way to a browser service, for a script that stands in for one. */
export function browserPodClient(url: string, secret: string): BrowserPort {
  return browserPodDefinition.create({
    env: { BROWSER_POD_URL: url, BROWSER_POD_SECRET: secret },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });
}

export async function startBrowserService() {
  const secret = readEnvironmentVariable("BROWSER_POD_SECRET");
  const chromiumPath = readEnvironmentVariable("CHROMIUM_PATH");
  if (!secret || !chromiumPath) {
    throw new Error(
      "The browser service needs BROWSER_POD_SECRET and CHROMIUM_PATH."
    );
  }
  const production = isProductionEnvironment();
  const limits = supervisionLimits();
  // Profile folders a crash left, cookies and all, go before anyone is served (cold audit 11).
  if (limits.reapOrphans) await sweepStaleProfiles(tmpdir());
  // A market's way-out login goes to the adapter by its declared name and nowhere else (RR10).
  const logins = Object.fromEntries(
    localChromiumDefinition.optionalEnv.flatMap((name) => {
      const value = readEnvironmentVariable(name);
      return value === undefined ? [] : [[name, value]];
    })
  );
  const port = localChromiumDefinition.create({
    env: { ...logins, CHROMIUM_PATH: chromiumPath },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
    pinnedEgress: pinnedEgress({
      production,
      traceProxy: readEnvironmentVariable("EGRESS_TRACE_PROXY"),
      fetch,
    }),
  });
  const supervisor = createSupervisor({
    readProcesses: hostProcessTable(),
    kill: (pid) => {
      process.kill(pid, "SIGKILL");
    },
    ownPid: process.pid,
    now: Date.now,
    limits,
    removeProfile: (path) => rm(path, { recursive: true, force: true }),
  });
  // Its own memory, CPU, heap and event loop, every 15 seconds (3.6). It has no hub of its own,
  // so the scheduler reads the figures through the health route and writes them.
  const resources = startResourceSampler({ serviceClass: "browser" });
  const service = await serveBrowserPort({
    port,
    secret,
    resources: () => resources.latest(),
    maxOpen: browsersAtOnce(),
    supervision: { supervisor, everyMs: checkEveryMs, idleMs, now: Date.now },
    host: readEnvironmentVariable("BROWSER_SERVICE_HOST") ?? "0.0.0.0",
    listenPort: Number(
      readEnvironmentVariable("BROWSER_SERVICE_PORT") ?? "3200"
    ),
  });
  const stop = async () => {
    resources.stop();
    await service.drain();
    const ctl = { market: "us", signal: AbortSignal.timeout(10_000) };
    await Promise.all(
      [...service.open].map((id) =>
        port.destroy(id, ctl).catch(() => undefined)
      )
    );
    await service.close();
  };
  return { service, stop };
}
