/**
 * The machine-wide gate lock's command (S5, decision B2T1; the lock is
 * `scripts/lib/gate-lock.ts`). `pnpm check`'s test task and every real-stack lane start through it.
 *
 *   node --experimental-strip-types scripts/gate-lock.ts gate -- vitest run   a whole run waits alone; a run that names files takes nothing
 *   node --experimental-strip-types scripts/gate-lock.ts lane -- tsx scripts/e2e-groups.ts   beside other lanes, never beside a gate
 *   node --experimental-strip-types scripts/gate-lock.ts status   who holds it, who waits, since when, and which are stale
 *   node --experimental-strip-types scripts/gate-lock.ts clear    removes the stale ones (their process is gone), never a running one
 */
import { spawn } from "node:child_process";
import { constants, homedir } from "node:os";
import { processEnvironment } from "../shared/environment/process.ts";
import {
  clearStale,
  describeStatus,
  lockFolder,
  takeGateLock,
  takesTheLock,
} from "./lib/gate-lock.ts";

const folder = lockFolder(homedir(), process.platform);
const [action, ...rest] = process.argv.slice(2);

async function main() {
  if (action === "status") {
    console.log(describeStatus(folder));
    return 0;
  }
  if (action === "clear") {
    const cleared = clearStale(folder);
    console.log(
      cleared.length === 0
        ? "Nothing stale to clear."
        : cleared
            .map(
              (entry) =>
                `cleared: a ${entry.kind}, pid ${String(entry.pid)}, "${entry.command}"`
            )
            .join("\n")
    );
    return 0;
  }
  if (action !== "gate" && action !== "lane") {
    console.error(
      "Usage: gate-lock.ts status | clear | gate -- <command> | lane -- <command>"
    );
    return 2;
  }
  const command = rest[0] === "--" ? rest.slice(1) : rest;
  const [program, ...args] = command;
  if (program === undefined) {
    console.error(`gate-lock.ts ${action} needs a command after --.`);
    return 2;
  }
  const script = processEnvironment().npm_lifecycle_event;
  const label = `${script === undefined ? "" : `${script}: `}${command.join(" ")}`;
  const lock = (await takesTheLock(action, command))
    ? await takeGateLock({ folder, kind: action, command: label })
    : undefined;
  process.on("exit", () => {
    lock?.();
  });
  const child = spawn(program, args, { stdio: "inherit" });
  // What it started holds the lock too, so a kill -9 of this wrapper leaves it held (B2V15).
  if (child.pid !== undefined) lock?.runs(child.pid);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      child.kill(signal);
    });
  }
  return await new Promise<number>((resolve) => {
    child.on("error", (error) => {
      console.error(
        `gate-lock.ts could not start ${program}: ${error.message}`
      );
      resolve(127);
    });
    child.on("exit", (code, signal) => {
      resolve(code ?? (signal === null ? 1 : 128 + constants.signals[signal]));
    });
  });
}

process.exitCode = await main();
