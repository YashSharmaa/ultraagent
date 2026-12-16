/**
 * The machine-wide gate lock (S5, decision B2T1). Three gate runs of one round were
 * lost to 5-second test timeouts while another round's tests ran on the same Mac (load 12 to 22;
 * each lost test passed alone). A whole test run (`pnpm check`'s test task) holds the lock alone; a
 * real-stack lane holds it beside other lanes but never beside a gate's tests; a builder's own run
 * of a few files takes none. A second gate waits and says who holds it and since when.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearStale,
  lockFolder,
  lockStatus,
  takeGateLock,
  takesTheLock,
} from "../gate-lock.ts";
import { processEnvironment } from "../../../shared/environment/process";

const folders: string[] = [];
function freshFolder() {
  const folder = mkdtempSync(join(tmpdir(), "gate-lock-"));
  folders.push(folder);
  return folder;
}
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A process id that has finished, so nothing holds it now. */
function goneProcess() {
  const done = spawnSync("true");
  return done.pid;
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const quick = { pollMs: 20 };

describe("the gate lock (S5, B2T1)", () => {
  it("lives under the user's cache folder, on a Mac and elsewhere", () => {
    expect(lockFolder("/Users/a", "darwin")).toBe(
      "/Users/a/Library/Caches/agent-gate-lock"
    );
    expect(lockFolder("/home/a", "linux")).toBe(
      "/home/a/.cache/agent-gate-lock"
    );
  });

  it("makes a second gate wait, saying who holds it and since when, until the first is done", async () => {
    const folder = freshFolder();
    const first = await takeGateLock({
      folder,
      kind: "gate",
      command: "pnpm check in /tree/one",
      ...quick,
    });
    const said: string[] = [];
    let secondHeld = false;
    const second = takeGateLock({
      folder,
      kind: "gate",
      command: "pnpm check in /tree/two",
      say: (line) => said.push(line),
      ...quick,
    }).then((release) => {
      secondHeld = true;
      return release;
    });
    await sleep(150);
    expect(secondHeld).toBe(false);
    expect(said.join("\n")).toMatch(
      /waiting for the gate lock: held by a gate, pid \d+, "pnpm check in \/tree\/one", since \d\d:\d\d/u
    );
    first();
    const release = await second;
    expect(secondHeld).toBe(true);
    release();
    expect(lockStatus(folder)).toEqual([]);
  });

  it("lets lanes run beside each other, and makes a gate wait for every one of them", async () => {
    const folder = freshFolder();
    const laneOne = await takeGateLock({
      folder,
      kind: "lane",
      command: "e2e-groups",
      ...quick,
    });
    const laneTwo = await takeGateLock({
      folder,
      kind: "lane",
      command: "e2e-gate",
      ...quick,
    });
    let gateHeld = false;
    const gate = takeGateLock({
      folder,
      kind: "gate",
      command: "pnpm check",
      ...quick,
    }).then((release) => {
      gateHeld = true;
      return release;
    });
    await sleep(100);
    laneOne();
    await sleep(100);
    expect(gateHeld).toBe(false);
    laneTwo();
    (await gate)();
    expect(gateHeld).toBe(true);
  });

  it("puts a new lane behind a gate that is waiting, so a gate is never starved by lanes", async () => {
    const folder = freshFolder();
    const lane = await takeGateLock({
      folder,
      kind: "lane",
      command: "e2e-groups",
      ...quick,
    });
    const order: string[] = [];
    const gate = takeGateLock({
      folder,
      kind: "gate",
      command: "pnpm check",
      ...quick,
    }).then((release) => {
      order.push("gate");
      return release;
    });
    await sleep(80);
    const laterLane = takeGateLock({
      folder,
      kind: "lane",
      command: "e2e-telegram",
      ...quick,
    }).then((release) => {
      order.push("later lane");
      return release;
    });
    await sleep(80);
    expect(order).toEqual([]);
    lane();
    const releaseGate = await gate;
    await sleep(80);
    expect(order).toEqual(["gate"]);
    releaseGate();
    (await laterLane)();
    expect(order).toEqual(["gate", "later lane"]);
  });

  it("shows a holder whose process is gone as stale, never waits on it, and clears only that one", async () => {
    const folder = freshFolder();
    const live = await takeGateLock({
      folder,
      kind: "lane",
      command: "e2e-groups",
      ...quick,
    });
    const gone = goneProcess();
    writeFileSync(
      join(folder, "holders", `stale-${String(gone)}.json`),
      JSON.stringify({
        id: `stale-${String(gone)}`,
        kind: "gate",
        state: "holds",
        pid: gone,
        started: "",
        command: "pnpm check, killed",
        cwd: "/tree/old",
        since: new Date(Date.now() - 3_600_000).toISOString(),
      })
    );
    const status = lockStatus(folder);
    expect(
      Object.fromEntries(
        status.map(({ entry, stale }) => [entry.command, stale])
      )
    ).toEqual({ "e2e-groups": false, "pnpm check, killed": true });
    // A lane is not held up by a gate that died holding it.
    (
      await takeGateLock({
        folder,
        kind: "lane",
        command: "e2e-gate",
        ...quick,
      })
    )();
    expect(clearStale(folder).map((entry) => entry.pid)).toEqual([gone]);
    expect(readdirSync(join(folder, "holders"))).toHaveLength(1);
    live();
    expect(readdirSync(join(folder, "holders"))).toHaveLength(0);
  });

  it("keeps a gate whose wrapper was killed with -9 held while the tests it started still run (B2V15)", async () => {
    const folder = freshFolder();
    // The tests a wrapper started: they go on after a SIGKILL of the wrapper, which forwards nothing.
    const tests = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      const testsPid = tests.pid ?? 0;
      const lstart = spawnSync(
        "ps",
        ["-o", "lstart=", "-p", String(testsPid)],
        {
          encoding: "utf8",
        }
      ).stdout.trim();
      const gone = goneProcess();
      lockStatus(folder);
      writeFileSync(
        join(folder, "holders", `killed-${String(gone)}.json`),
        JSON.stringify({
          id: `killed-${String(gone)}`,
          kind: "gate",
          state: "holds",
          pid: gone,
          started: "",
          child: { pid: testsPid, started: lstart },
          command: "pnpm check, wrapper killed",
          cwd: "/tree/killed",
          since: new Date().toISOString(),
        })
      );
      expect(
        lockStatus(folder).map(({ stale }) => stale),
        "a gate's tests still ran after its wrapper was killed, and the lock read stale, so a second gate started beside them"
      ).toEqual([false]);
      expect(clearStale(folder)).toEqual([]);
    } finally {
      tests.kill("SIGKILL");
    }
  });

  // A real wrapper started cold by node, and the tests it starts: 1 to 2 s here, so 30 s is stated.
  it(
    "records the tests it starts on its entry, so they hold the lock as long as they run (B2V15)",
    { timeout: 30_000 },
    async () => {
      const home = freshFolder();
      const wrapper: ChildProcess = spawn(
        process.execPath,
        [
          "--experimental-strip-types",
          "scripts/gate-lock.ts",
          "gate",
          "--",
          "sleep",
          "30",
        ],
        {
          env: {
            PATH: processEnvironment().PATH ?? "",
            HOME: home,
            NODE_ENV: "test",
          },
          stdio: "ignore",
        }
      );
      const folder = lockFolder(home, process.platform);
      try {
        let entries = lockStatus(folder);
        for (let tries = 0; tries < 100 && entries.length === 0; tries += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Waiting for the wrapper to write.
          await sleep(100);
          entries = lockStatus(folder);
        }
        for (
          let tries = 0;
          tries < 100 && !JSON.stringify(entries).includes('"child"');
          tries += 1
        ) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Waiting for it to start the tests.
          await sleep(100);
          entries = lockStatus(folder);
        }
        wrapper.kill("SIGKILL");
        await sleep(200);
        const after = lockStatus(folder);
        expect(
          after.map(({ stale }) => stale),
          "a gate killed with -9 read stale while the tests it started still ran"
        ).toEqual([false]);
        const childPid = after[0]?.entry.child?.pid;
        if (childPid !== undefined) process.kill(childPid, "SIGKILL");
        await sleep(200);
        expect(lockStatus(folder).map(({ stale }) => stale)).toEqual([true]);
      } finally {
        wrapper.kill("SIGKILL");
      }
    }
  );

  it("holds an entry whose start could not be read only for as long as a gate can run (B2V15)", () => {
    const folder = freshFolder();
    // This process runs, so its id exists: a reused id, with no start time to tell it apart.
    lockStatus(folder);
    writeFileSync(
      join(folder, "holders", "unread-start.json"),
      JSON.stringify({
        id: "unread-start",
        kind: "gate",
        state: "holds",
        pid: process.pid,
        started: "",
        command: "pnpm check, ps failed",
        cwd: "/tree/unread",
        since: new Date(Date.now() - 13 * 3_600_000).toISOString(),
      })
    );
    expect(
      lockStatus(folder).map(({ stale }) => stale),
      "an entry whose start could not be read held the lock for good on a reused process id"
    ).toEqual([true]);
  });

  it("is taken by a whole test run, and never by a builder's run of a few files", async () => {
    await expect(takesTheLock("gate", ["vitest", "run"])).resolves.toBe(true);
    await expect(
      takesTheLock("gate", ["vitest", "run", "--maxWorkers", "2"])
    ).resolves.toBe(true);
    await expect(
      takesTheLock("gate", [
        "vitest",
        "run",
        "scripts/lib/tests/gate-lock.test.ts",
        "--maxWorkers=2",
      ])
    ).resolves.toBe(false);
    await expect(
      takesTheLock("gate", ["vitest", "run", "tests/rights"])
    ).resolves.toBe(false);
    // A lane is a lane however it is started.
    await expect(
      takesTheLock("lane", ["tsx", "scripts/e2e-groups.ts", "--no-build"])
    ).resolves.toBe(true);
  });
});
