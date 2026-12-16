/**
 * The machine-wide gate lock (S5, decision B2T1). Three gate runs of the fallback
 * round were lost to 5-second test timeouts while another round's tests ran on the same Mac (load
 * 12 to 22; each lost test passed alone). So:
 *
 * - a gate, a whole test run (`pnpm check`'s test task), holds the lock alone: it waits until
 *   nothing else holds it;
 * - a lane, a real-stack `pnpm test:e2e-*` script, holds it beside other lanes (they run in
 *   parallel on clones of their own) but never beside a gate, and a new lane waits behind a gate
 *   that is waiting, so lanes cannot starve a gate;
 * - a builder's run of a few files takes nothing (`takesTheLock`), so it is never serialised.
 *
 * The lock is a folder under the user's cache folder, one file a holder or waiter naming its kind,
 * process, command, folder and since when. A file whose process is gone is stale: it is shown as
 * such, never waited on, and `clearStale` removes it. Only a short check-and-write is guarded, by
 * an atomic `mkdir`; nothing waits inside it.
 *
 *   node --experimental-strip-types scripts/gate-lock.ts status|clear|gate -- <command>|lane -- <command>
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";

export type LockKind = "gate" | "lane";

const lockEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(["gate", "lane"]),
  /** `waits` until it may run, then `holds` for as long as it runs. */
  state: z.enum(["waits", "holds"]),
  pid: z.number().int(),
  /** The process's start time as `ps` gives it, so a reused process id is not taken for it. */
  started: z.string(),
  command: z.string(),
  cwd: z.string(),
  since: z.string(),
  /**
   * The command the wrapper started, once it runs: it holds the lock as long as either runs, so a
   * wrapper killed with -9, which forwards nothing, still holds it while its tests go on (B2V15).
   * Absent on an entry written before it, or while the command starts: the wrapper alone then.
   */
  child: z.object({ pid: z.number().int(), started: z.string() }).optional(),
});
type LockEntry = z.infer<typeof lockEntrySchema>;

/**
 * How long an entry whose start time `ps` could not give is taken for its process: a whole gate
 * runs about an hour here, so past this its process id is taken for one reused since (B2V15).
 */
const unreadStartHoldsMs = 12 * 60 * 60 * 1000;

/** Where the lock lives: the user's cache folder, which every builder on this machine shares. */
export function lockFolder(home: string, platform: NodeJS.Platform) {
  return platform === "darwin"
    ? join(home, "Library", "Caches", "agent-gate-lock")
    : join(home, ".cache", "agent-gate-lock");
}

function startedAt(pid: number) {
  const ps = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
  });
  return ps.status === 0 ? ps.stdout.trim() : "";
}

/** Whether this process still runs: alive, and the same process, by its start time. */
function alive(pid: number, started: string, since: string) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM: it runs, as someone else. Anything else: it is gone.
    if (
      !(error instanceof Error && "code" in error && error.code === "EPERM")
    ) {
      return false;
    }
  }
  // A start `ps` could not give cannot tell a reused id apart: taken for it for a gate's length.
  if (started === "") {
    return Date.now() - Date.parse(since) < unreadStartHoldsMs;
  }
  return startedAt(pid) === started;
}

/** Whether what wrote an entry still runs: the wrapper, or the command it started (B2V15). */
function running(entry: LockEntry) {
  return (
    alive(entry.pid, entry.started, entry.since) ||
    (entry.child !== undefined &&
      alive(entry.child.pid, entry.child.started, entry.since))
  );
}

function holdersOf(folder: string) {
  return join(folder, "holders");
}

function readEntries(folder: string) {
  const holders = holdersOf(folder);
  mkdirSync(holders, { recursive: true });
  const entries: LockEntry[] = [];
  for (const name of readdirSync(holders)) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = lockEntrySchema.safeParse(
        JSON.parse(readFileSync(join(holders, name), "utf8"))
      );
      // A file of another shape is not a holder.
      if (parsed.success) entries.push(parsed.data);
    } catch {
      // A file half written by a holder this moment, or removed since the listing: not a holder.
    }
  }
  return entries;
}

/** Every holder and waiter, and whether its process is gone. */
export function lockStatus(folder: string) {
  return readEntries(folder).map((entry) => ({
    entry,
    stale: !running(entry),
  }));
}

/** Removes the entries whose process is gone, never a running one, and returns them. */
export function clearStale(folder: string) {
  const cleared: LockEntry[] = [];
  for (const { entry, stale } of lockStatus(folder)) {
    if (!stale) continue;
    rmSync(join(holdersOf(folder), `${entry.id}.json`), { force: true });
    cleared.push(entry);
  }
  return cleared;
}

/** The short check-and-write, alone: `mkdir` either makes the folder or finds it there. */
function guarded<T>(folder: string, work: () => T): T | undefined {
  const mutex = join(folder, "mutex");
  try {
    mkdirSync(mutex);
  } catch {
    // Someone is checking this moment. A guard left by a process killed inside it, older than
    // 10 seconds where the work takes milliseconds, is removed; the caller tries again.
    try {
      if (Date.now() - statSync(mutex).mtimeMs > 10_000) {
        rmSync(mutex, { recursive: true, force: true });
      }
    } catch {
      // Gone already.
    }
    return undefined;
  }
  try {
    return work();
  } finally {
    rmSync(mutex, { recursive: true, force: true });
  }
}

function describeEntry(entry: LockEntry) {
  const since = new Date(entry.since);
  const clock = `${String(since.getHours()).padStart(2, "0")}:${String(since.getMinutes()).padStart(2, "0")}`;
  const minutes = Math.round((Date.now() - since.getTime()) / 60_000);
  return `a ${entry.kind}, pid ${String(entry.pid)}, "${entry.command}", since ${clock} (${String(minutes)} min), in ${entry.cwd}`;
}

export function describeStatus(folder: string) {
  const status = lockStatus(folder);
  if (status.length === 0) return "The gate lock is free.";
  return status
    .map(
      ({ entry, stale }) =>
        `${entry.state === "holds" ? "holds" : "waits"}: ${describeEntry(entry)}${stale ? " [stale: its process is gone; `gate-lock clear` removes it]" : ""}`
    )
    .join("\n");
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Waits until this kind may run, then holds the lock; the function it returns lets go. A gate waits
 * for every live holder; a lane waits for a gate that holds or waits. It says who it waits for,
 * once and again whenever that changes, and every minute while it does not.
 */
export async function takeGateLock(options: {
  readonly folder: string;
  readonly kind: LockKind;
  readonly command: string;
  readonly say?: (line: string) => void;
  readonly pollMs?: number;
}) {
  const { folder, kind, command } = options;
  const say =
    options.say ??
    ((line: string) => {
      console.error(line);
    });
  const pollMs = options.pollMs ?? 2000;
  mkdirSync(holdersOf(folder), { recursive: true });
  const id = `${kind}-${String(process.pid)}-${randomUUID()}`;
  const path = join(holdersOf(folder), `${id}.json`);
  const base = {
    id,
    kind,
    pid: process.pid,
    started: startedAt(process.pid),
    command,
    cwd: process.cwd(),
    since: new Date().toISOString(),
  };
  let child: LockEntry["child"];
  let held: LockEntry["state"] = "waits";
  const write = (state: LockEntry["state"]) => {
    held = state;
    const entry: LockEntry = { ...base, state, child };
    writeFileSync(path, JSON.stringify(entry));
  };
  let lastSaid = "";
  let saidAt = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A wait checks, sleeps, then checks again. */
  for (;;) {
    const blockers = guarded(folder, () => {
      const others = lockStatus(folder).filter(
        ({ entry, stale }) => !stale && entry.id !== id
      );
      const blocking = others.filter(({ entry }) =>
        kind === "gate" ? entry.state === "holds" : entry.kind === "gate"
      );
      if (blocking.length === 0) {
        write("holds");
        return [];
      }
      // A gate says it is waiting, so new lanes queue behind it.
      if (kind === "gate") write("waits");
      return blocking.map(({ entry }) => entry);
    });
    if (blockers?.length === 0) break;
    if (blockers !== undefined) {
      const line = `waiting for the gate lock: held by ${blockers.map(describeEntry).join("; and ")}. See it: node --experimental-strip-types scripts/gate-lock.ts status`;
      const now = Date.now();
      const key = blockers.map((entry) => entry.id).join(",");
      if (key !== lastSaid || now - saidAt > 60_000) {
        say(line);
        lastSaid = key;
        saidAt = now;
      }
    }
    await sleep(pollMs);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const release = () => {
    try {
      unlinkSync(path);
    } catch {
      // Cleared already.
    }
  };
  /** The command started under the lock: it holds the lock too, as long as it runs (B2V15). */
  const runs = (pid: number) => {
    child = { pid, started: startedAt(pid) };
    try {
      write(held);
    } catch {
      // Released already.
    }
  };
  return Object.assign(release, { runs });
}

/**
 * Whether a run takes the lock. A lane always does. A test run does only when it is whole: a
 * `vitest` run that names files or folders is a builder's own and takes nothing, read with vitest's
 * own parser so `--maxWorkers 2` is a flag's value and not a file.
 */
export async function takesTheLock(kind: LockKind, command: readonly string[]) {
  if (kind === "lane") return true;
  const [program, ...rest] = command;
  if (program === undefined || basename(program) !== "vitest") return true;
  const { parseCLI } = await import("vitest/node");
  return parseCLI(["vitest", ...rest]).filter.length === 0;
}
