/**
 * The gate's sweep of stale lane databases (decision GTM56): every lane's Postgres has launchd for
 * its parent while it runs, since pg_ctl detaches it, so the old sweep stopped another live pool's
 * lane databases as it started (a fixer lost twelve scenarios to 503s, 5 December). Real databases,
 * started through `scripts/local-postgres.ts` as every lane starts its own, on ports of this test's
 * own: one whose lane is still running is left alone, even on this run's ports; one whose lane is
 * gone is stopped, on any port; one that names no lane is stopped on this run's ports and left alone
 * on any other. Skipped where there is no zsh or no Postgres (CI's image has neither tool here).
 * The databases live in a short folder under the system's temp folder, whatever the checkout's path
 * or LOCAL_STATE_DIR (the sweep reads each one's folder off its command line, which a deep path can
 * cut), and on a block of ports free when the test starts, so a run beside it or a database an
 * earlier run left on a port never stops one from starting.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { processEnvironment } from "../../../shared/environment/process.ts";
import {
  findPostgresBin,
  startLocalPostgres,
  stopLocalPostgres,
} from "../../local-postgres.ts";

const sweep = resolve(
  import.meta.dirname,
  "../../gate/sweep-lane-databases.sh"
);
const environment = processEnvironment();
const bin = findPostgresBin(environment);
const zsh = spawnSync("zsh", ["-c", "true"]).status === 0;
const work = mkdtempSync(join(tmpdir(), "sweep-"));
const started: string[] = [];
afterAll(() => {
  for (const folder of started) stopLocalPostgres(folder, environment);
  rmSync(work, { recursive: true, force: true });
});

/** The ports a run takes (as parallel-gate.sh hands them over), and the three past it used here. */
const runSize = 20;
const blockSize = runSize + 14;

/** Whether nothing listens on the port on loopback now. */
function portFree(port: number) {
  return new Promise<boolean>((done) => {
    const server = createServer();
    server.once("error", () => {
      done(false);
    });
    server.listen(port, "127.0.0.1", () => {
      server.close(() => {
        done(true);
      });
    });
  });
}

/**
 * This run's first port: a block under 49152 where nothing listens, so none of any pool's and none
 * an earlier run's database still holds. 48930 first, as before, then others.
 */
async function freeRunFrom() {
  for (let from = 48_930; from > 40_000; from -= blockSize) {
    let free = true;
    for (let port = from; port < from + blockSize && free; port += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One port at a time, stopping at the first taken.
      free = await portFree(port);
    }
    if (free) return from;
  }
  throw new Error("No block of free ports under 49152 for the sweep's test.");
}

/** A lane's database, as a lane starts one: its data in a temp e2e-*\/pg folder, on its port. */
function laneDatabase(name: string, port: number) {
  const folder = join(mkdtempSync(join(work, `e2e-${name}-`)), "pg");
  startLocalPostgres({
    dataDirectory: folder,
    port,
    database: "sweep",
    environment,
  });
  started.push(folder);
  return folder;
}

/** A process id that has finished, so nothing holds it now. */
function goneProcess() {
  return spawnSync("true").pid;
}

function isRunning(folder: string) {
  if (bin === undefined) return false;
  return spawnSync(join(bin, "pg_ctl"), ["status", "-D", folder]).status === 0;
}

describe.skipIf(!zsh || bin === undefined)(
  "the sweep of stale lane databases (GTM56)",
  () => {
    it("leaves a live run's database alone and stops this run's stale ones", async () => {
      const runFrom = await freeRunFrom();
      const runTo = runFrom + runSize;
      // Another pool's lane, still running (this process wrote itself as its owner), on this run's
      // ports and on its own.
      const liveHere = laneDatabase("live-here", runFrom + 1);
      const liveThere = laneDatabase("live-there", runTo + 11);
      // A lane from before lane.owner, on another run's ports: nothing shows its run is gone.
      const unnamedThere = laneDatabase("unnamed-there", runTo + 12);
      rmSync(join(unnamedThere, "lane.owner"));
      // This run's stale ones: its lane is gone, or it names none and holds this run's port.
      const goneHere = laneDatabase("gone-here", runFrom + 2);
      writeFileSync(join(goneHere, "lane.owner"), `${String(goneProcess())}\n`);
      const unnamedHere = laneDatabase("unnamed-here", runFrom + 3);
      rmSync(join(unnamedHere, "lane.owner"));
      // A stopped run's, on another port: its lane is gone, so it holds that port for nobody.
      const goneThere = laneDatabase("gone-there", runTo + 13);
      writeFileSync(
        join(goneThere, "lane.owner"),
        `${String(goneProcess())}\n`
      );
      for (const folder of started) expect(isRunning(folder)).toBe(true);

      const swept = spawnSync("zsh", [sweep, String(runFrom), String(runTo)], {
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(swept.status).toBe(0);

      expect(isRunning(liveHere)).toBe(true);
      expect(isRunning(liveThere)).toBe(true);
      expect(isRunning(unnamedThere)).toBe(true);
      expect(isRunning(goneHere)).toBe(false);
      expect(isRunning(unnamedHere)).toBe(false);
      expect(isRunning(goneThere)).toBe(false);
      expect(swept.stdout).toContain(
        `left alone: a lane database whose run is still going (pid ${String(process.pid)}, port ${String(runFrom + 1)}): ${liveHere}`
      );
      expect(swept.stdout).toContain(
        `left alone: a lane database that names no run, on port ${String(runTo + 12)}, not this run's: ${unnamedThere}`
      );
      expect(swept.stdout).toContain(
        `stopped an orphaned lane database (it names no run and holds this run's port ${String(runFrom + 3)}): ${unnamedHere}`
      );
      expect(swept.stdout).toMatch(
        /stopped an orphaned lane database \(its run \(pid \d+\) is gone\)/u
      );
    }, 120_000);
  }
);
