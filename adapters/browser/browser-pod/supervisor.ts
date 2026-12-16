/**
 * The browser service's supervisor (stress-test readiness, decision ST2): a check from outside every
 * port call, on the host's own process table, that kills a Chromium whose whole process tree holds
 * more memory than its cap, or that has run one CPU flat out for a minute, or that a dead service
 * left behind. Nothing a page does and nothing a model asks reaches it: it reads process ids, parent
 * ids, memory and CPU time, and the profile folder in a browser's command line, and it never reads
 * a page, a title, an address or a person's anything. What it reports is counts and bytes.
 *
 * A killed browser's context closes, local-chromium forgets it and deletes its profile, and the
 * next call on it says it is gone, as for any browser that crashed. The container's own memory and
 * process caps (compose.yaml) are the hard floor under this one: the kernel ends a renderer there
 * first, because Chromium marks its renderers as the first to go.
 *
 * On Linux it reads `/proc`, and proportional memory (`Pss`, which counts a page shared by several
 * of a browser's processes once) where `smaps_rollup` is there, else resident memory. Elsewhere it
 * reads `ps`, and on macOS each process's own footprint from `top`, because a resident size there
 * counts every shared framework page again in each of a browser's processes.
 */
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { RpcRequest } from "./wire";

/** One process, as the host's table shows it. */
export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  memoryBytes: number;
  /** User and system time used so far. */
  readonly cpuMs: number;
  readonly args: string;
}

export type ReadProcesses = () => Promise<readonly ProcessRow[]>;

export interface SupervisorLimits {
  /** What one browser's whole process tree may hold. Past it, the tree is killed. */
  readonly browserMemoryBytes: number;
  /** A tree over this share of one CPU, in percent, for `cpuStrikes` checks running, is killed. */
  readonly cpuPercent: number;
  readonly cpuStrikes: number;
  /**
   * Kill a Chromium whose parent died (now the init process's), with a profile folder of ours.
   * On in a container, where nothing else runs Chromium. Off on a laptop, where a browser left by
   * someone else's run is theirs to close.
   */
  readonly reapOrphans: boolean;
  /** Where local-chromium makes profile folders: `<tmpdir>/browser-`. */
  readonly profilePrefix: string;
}

type KillReason = "memory" | "cpu" | "orphan";

/** What the health route shows: counts, bytes and percentages, and nothing about whose. */
export interface SupervisorSample {
  readonly at: number;
  readonly browsers: number;
  readonly processes: number;
  readonly memoryBytes: number;
  readonly largestBrowserBytes: number;
  readonly cpuPercent: number;
  readonly killed: Readonly<Record<KillReason, number>>;
}

export interface Supervisor {
  /** One look at the process table, and whatever has to be killed killed. */
  check(): Promise<SupervisorSample>;
  latest(): SupervisorSample;
}

const profileFlag = "--user-data-dir=";

/** The profile folder a browser process was started with, if it is a browser and not a helper. */
function profileOf(args: string) {
  // A renderer, a GPU process, a zygote or a utility names its type; the browser itself does not.
  if (/(?:^|\s)--type=/u.test(args)) return undefined;
  const at = args.indexOf(profileFlag);
  if (at === -1) return undefined;
  const rest = args.slice(at + profileFlag.length);
  const quoted = /^"([^"]*)"/u.exec(rest);
  return quoted ? quoted[1] : rest.split(/\s/u)[0];
}

/** Every process under each root, the root included, so a tree is killed and counted whole. */
function treeOf(rootPid: number, children: ReadonlyMap<number, number[]>) {
  const tree: number[] = [];
  const queue = [rootPid];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const pid = queue.shift();
    if (pid === undefined || seen.has(pid)) continue;
    seen.add(pid);
    tree.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return tree;
}

export function createSupervisor(deps: {
  readonly readProcesses: ReadProcesses;
  readonly kill: (pid: number) => void;
  /**
   * Deletes a reaped orphan's profile folder, which its own browser can no longer delete (cold
   * audit 11). Left out, the folder stays for the service's start to clear.
   */
  readonly removeProfile?: ((path: string) => Promise<void>) | undefined;
  /** This service's own process id: a browser it started is its child. */
  readonly ownPid: number;
  readonly now: () => number;
  readonly limits: SupervisorLimits;
}): Supervisor {
  const { limits } = deps;
  const killed: Record<KillReason, number> = { memory: 0, cpu: 0, orphan: 0 };
  /** Each browser's CPU time at the last check, and how many checks running it was over. */
  const lastCpu = new Map<
    number,
    { readonly at: number; readonly cpuMs: number }
  >();
  const strikes = new Map<number, number>();
  let latest: SupervisorSample = {
    at: deps.now(),
    browsers: 0,
    processes: 0,
    memoryBytes: 0,
    largestBrowserBytes: 0,
    cpuPercent: 0,
    killed: { ...killed },
  };

  const killTree = (tree: readonly number[], reason: KillReason) => {
    for (const pid of tree) {
      try {
        deps.kill(pid);
      } catch {
        // Already gone, which is what was wanted.
      }
    }
    killed[reason] += 1;
  };

  return {
    latest: () => latest,
    async check() {
      const at = deps.now();
      const rows = await deps.readProcesses();
      const byPid = new Map(rows.map((row) => [row.pid, row]));
      const children = new Map<number, number[]>();
      for (const row of rows) {
        const siblings = children.get(row.ppid) ?? [];
        siblings.push(row.pid);
        children.set(row.ppid, siblings);
      }
      let browsers = 0;
      let processes = 0;
      let memoryBytes = 0;
      let largestBrowserBytes = 0;
      let cpuPercent = 0;
      const live = new Set<number>();
      // A reaped orphan's profile folder, deleted once the look is done (cold audit 11).
      const removals: Promise<void>[] = [];
      for (const row of rows) {
        const profile = profileOf(row.args);
        if (profile === undefined) continue;
        const ours = row.ppid === deps.ownPid;
        const orphan =
          limits.reapOrphans &&
          row.ppid === 1 &&
          profile.startsWith(limits.profilePrefix);
        if (!ours && !orphan) continue;
        const tree = treeOf(row.pid, children);
        if (orphan) {
          killTree(tree, "orphan");
          if (deps.removeProfile) {
            removals.push(deps.removeProfile(profile).catch(() => undefined));
          }
          continue;
        }
        const members = tree.flatMap((pid) => {
          const found = byPid.get(pid);
          return found ? [found] : [];
        });
        const treeBytes = members.reduce(
          (sum, one) => sum + one.memoryBytes,
          0
        );
        const treeCpuMs = members.reduce((sum, one) => sum + one.cpuMs, 0);
        const before = lastCpu.get(row.pid);
        const percent =
          before && at > before.at
            ? (Math.max(0, treeCpuMs - before.cpuMs) / (at - before.at)) * 100
            : 0;
        lastCpu.set(row.pid, { at, cpuMs: treeCpuMs });
        const over = percent > limits.cpuPercent;
        const struck = over ? (strikes.get(row.pid) ?? 0) + 1 : 0;
        strikes.set(row.pid, struck);
        if (treeBytes > limits.browserMemoryBytes) {
          killTree(tree, "memory");
          continue;
        }
        if (struck >= limits.cpuStrikes) {
          killTree(tree, "cpu");
          continue;
        }
        live.add(row.pid);
        browsers += 1;
        processes += members.length;
        memoryBytes += treeBytes;
        largestBrowserBytes = Math.max(largestBrowserBytes, treeBytes);
        cpuPercent += percent;
      }
      for (const pid of lastCpu.keys()) {
        if (!live.has(pid)) {
          lastCpu.delete(pid);
          strikes.delete(pid);
        }
      }
      await Promise.all(removals);
      latest = {
        at,
        browsers,
        processes,
        memoryBytes,
        largestBrowserBytes,
        cpuPercent: Math.round(cpuPercent * 10) / 10,
        killed: { ...killed },
      };
      return latest;
    },
  };
}

// The host's process table ---------------------------------------------------------------------

/**
 * `/proc/<pid>/stat`: the name in brackets can hold spaces and brackets of its own, so the fields
 * are counted from the last closing bracket. Field 4 is the parent, 14 and 15 the user and system
 * time in clock ticks.
 */
export function parseProcStat(stat: string, ticksPerSecond = 100) {
  const close = stat.lastIndexOf(")");
  if (close === -1) return undefined;
  const pid = Number.parseInt(stat, 10);
  const fields = stat
    .slice(close + 2)
    .trim()
    .split(/\s+/u);
  // fields[0] is field 3, the state.
  const ppid = Number(fields[1]);
  const ticks = Number(fields[11]) + Number(fields[12]);
  if (![pid, ppid, ticks].every(Number.isFinite)) return undefined;
  return { pid, ppid, cpuMs: (ticks * 1000) / ticksPerSecond };
}

/** Kilobytes on the first line that starts with this name, as `smaps_rollup` and `status` write it. */
export function kilobytesOn(text: string, name: string) {
  const line = new RegExp(`^${name}:\\s+(\\d+)\\s+kB`, "mu").exec(text);
  return line?.[1] === undefined ? undefined : Number(line[1]) * 1024;
}

/** Linux: every process this user can see, from `/proc`. One that ends while it is read is left out. */
export function procTable(root = "/proc", ticksPerSecond = 100): ReadProcesses {
  return async () => {
    const names = await readdir(root);
    const rows = await Promise.all(
      names
        .filter((name) => /^\d+$/u.test(name))
        .map(async (name): Promise<ProcessRow | undefined> => {
          try {
            const directory = join(root, name);
            const [stat, cmdline] = await Promise.all([
              readFile(join(directory, "stat"), "utf8"),
              readFile(join(directory, "cmdline"), "utf8"),
            ]);
            const parsed = parseProcStat(stat, ticksPerSecond);
            if (!parsed) return undefined;
            const args = cmdline.replaceAll("\0", " ").trim();
            // Only a Chromium's memory is worth the second read.
            const memoryBytes = /--user-data-dir=|--type=/u.test(args)
              ? await memoryOf(directory)
              : 0;
            return {
              pid: parsed.pid,
              ppid: parsed.ppid,
              cpuMs: parsed.cpuMs,
              memoryBytes,
              args,
            };
          } catch {
            return undefined;
          }
        })
    );
    return rows.filter((row) => row !== undefined);
  };
}

async function memoryOf(directory: string) {
  const rollup = await readFile(join(directory, "smaps_rollup"), "utf8").catch(
    () => ""
  );
  const pss = kilobytesOn(rollup, "Pss");
  if (pss !== undefined) return pss;
  const status = await readFile(join(directory, "status"), "utf8").catch(
    () => ""
  );
  return kilobytesOn(status, "VmRSS") ?? 0;
}

/** `ps` CPU time: `[[dd-]hh:]mm:ss[.ss]`. */
export function cpuTimeMs(time: string) {
  const [days, clock] = time.includes("-")
    ? [Number(time.split("-")[0]), time.split("-")[1] ?? ""]
    : [0, time];
  const parts = clock.split(":").map(Number);
  const seconds = parts.reduce((sum, part) => sum * 60 + part, 0);
  return Math.round((days * 86_400 + seconds) * 1000);
}

/** Lines of `ps -axww -o pid=,ppid=,rss=,time=,command=`, resident size in kilobytes. */
export function parsePs(output: string): ProcessRow[] {
  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(line);
    if (!match) return [];
    const [, pid, ppid, rss, time, args] = match;
    return [
      {
        pid: Number(pid),
        ppid: Number(ppid),
        memoryBytes: Number(rss) * 1024,
        cpuMs: cpuTimeMs(time ?? "0"),
        args: args ?? "",
      },
    ];
  });
}

/** `top -l 1 -stats pid,mem` on macOS: each process's own footprint, "12M", "3232K", "1.2G+". */
export function parseTopMemory(output: string) {
  const scale = new Map([
    ["B", 1],
    ["K", 1024],
    ["M", 1024 ** 2],
    ["G", 1024 ** 3],
  ]);
  const found = new Map<number, number>();
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+([\d.]+)([BKMG])[+-]?\s*$/u.exec(line);
    if (!match) continue;
    const [, pid, amount, unit] = match;
    found.set(Number(pid), Number(amount) * (scale.get(unit ?? "B") ?? 1));
  }
  return found;
}

function commandOutput(command: string, args: readonly string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      command,
      args,
      { maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error) reject(new Error(`${command} failed.`, { cause: error }));
        else resolve(stdout);
      }
    );
  });
}

/**
 * Anywhere with `ps`, as on macOS for development. On macOS a process's resident size counts every
 * shared framework page it maps, so one browser of a dozen helpers read as 940 MB; its own
 * footprint, which is what Activity Monitor shows, comes from `top` instead.
 */
export function psTable(platform: string): ReadProcesses {
  return async () => {
    const [table, footprints] = await Promise.all([
      commandOutput("ps", ["-axww", "-o", "pid=,ppid=,rss=,time=,command="]),
      platform === "darwin"
        ? commandOutput("top", [
            "-l",
            "1",
            "-s",
            "0",
            "-stats",
            "pid,mem",
            "-n",
            "5000",
          ])
            .then(parseTopMemory)
            .catch(() => new Map<number, number>())
        : Promise.resolve(new Map<number, number>()),
    ]);
    const rows = parsePs(table);
    for (const row of rows) {
      const footprint = footprints.get(row.pid);
      if (footprint !== undefined) row.memoryBytes = footprint;
    }
    return rows;
  };
}

// Idle, as the service sees it ------------------------------------------------------------------

/**
 * When each browser the service made was last asked for anything, how long a person's hold keeps
 * it, and which have a live view open. local-chromium closes an idle browser itself; this is the
 * check behind that one, for a browser its own reaper missed, so its bound is past the adapter's
 * longest idle allowance.
 */
export function createUseBook(now: () => number) {
  const lastUsed = new Map<string, number>();
  const heldUntil = new Map<string, number>();
  const views = new Map<string, string>();
  return {
    /**
     * A call that names a browser. Asking whether it is still open is not using it, as in
     * local-chromium. A hold is kept until the time it names.
     */
    touch(request: RpcRequest) {
      const id = z.string().safeParse(request.args[0]).data;
      if (id === undefined || request.method === "get") return;
      lastUsed.set(id, now());
      const until = z.number().safeParse(request.args[1]).data;
      if (request.method === "hold" && until !== undefined) {
        heldUntil.set(id, until);
      }
    },
    made(id: string) {
      lastUsed.set(id, now());
    },
    viewOpened(streamId: string, id: string) {
      views.set(streamId, id);
    },
    viewClosed(streamId: string) {
      const id = views.get(streamId);
      views.delete(streamId);
      if (id !== undefined) lastUsed.set(id, now());
    },
    forget(id: string) {
      lastUsed.delete(id);
      heldUntil.delete(id);
    },
    /** Open browsers with no call, no hold and no live view for longer than `idleMs`. */
    idle(open: Iterable<string>, idleMs: number) {
      const at = now();
      const viewing = new Set(views.values());
      return [...open].filter(
        (id) =>
          !viewing.has(id) &&
          at > (heldUntil.get(id) ?? 0) &&
          at - (lastUsed.get(id) ?? at) > idleMs
      );
    },
  };
}
