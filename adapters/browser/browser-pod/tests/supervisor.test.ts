/**
 * The supervisor on a made-up process table: what is a browser, what is ours, what it kills and
 * why, and what it reports. Real Chromium is `compose/tests/browser-supervisor.test.ts`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  cpuTimeMs,
  createSupervisor,
  createUseBook,
  kilobytesOn,
  parseProcStat,
  parsePs,
  parseTopMemory,
  procTable,
} from "../supervisor";
import type { ProcessRow, SupervisorLimits } from "../supervisor";

const megabyte = 1024 * 1024;
const ownPid = 100;
const limits: SupervisorLimits = {
  browserMemoryBytes: 500 * megabyte,
  cpuPercent: 90,
  cpuStrikes: 3,
  reapOrphans: false,
  profilePrefix: "/tmp/browser-",
};

function browser(
  pid: number,
  options: {
    readonly parent?: number;
    readonly profile?: string;
    readonly megabytes?: number;
    readonly cpuMs?: number;
  } = {}
): ProcessRow {
  return {
    pid,
    ppid: options.parent ?? ownPid,
    memoryBytes: (options.megabytes ?? 100) * megabyte,
    cpuMs: options.cpuMs ?? 0,
    args: `/usr/bin/chromium --headless --user-data-dir=${options.profile ?? `/tmp/browser-${String(pid)}`} --remote-debugging-port=0`,
  };
}

function helper(
  pid: number,
  parent: number,
  type: string,
  megabytes = 50,
  cpuMs = 0
): ProcessRow {
  return {
    pid,
    ppid: parent,
    memoryBytes: megabytes * megabyte,
    cpuMs,
    args: `/usr/bin/chromium --type=${type} --lang=en-US`,
  };
}

function harness(table: () => readonly ProcessRow[], given = limits) {
  const killed: number[] = [];
  let at = 0;
  const supervisor = createSupervisor({
    readProcesses: () => Promise.resolve(table()),
    kill: (pid) => {
      killed.push(pid);
    },
    ownPid,
    now: () => at,
    limits: given,
  });
  return {
    supervisor,
    killed,
    advance: (ms: number) => {
      at += ms;
    },
  };
}

describe("the supervisor", () => {
  it("counts each browser's whole tree, and kills none under their caps", async () => {
    const { supervisor, killed } = harness(() => [
      browser(200),
      helper(201, 200, "zygote", 20),
      helper(202, 201, "renderer", 120),
      helper(203, 200, "gpu-process", 30),
      browser(300, { megabytes: 80 }),
      helper(301, 300, "renderer", 90),
      // Not ours, and not a browser.
      {
        pid: 400,
        ppid: 1,
        memoryBytes: 900 * megabyte,
        cpuMs: 0,
        args: "node server.js",
      },
    ]);
    const sample = await supervisor.check();
    expect(killed).toEqual([]);
    expect(sample).toMatchObject({
      browsers: 2,
      processes: 6,
      memoryBytes: (100 + 20 + 120 + 30 + 80 + 90) * megabyte,
      largestBrowserBytes: 270 * megabyte,
      killed: { memory: 0, cpu: 0, orphan: 0 },
    });
  });

  it("kills every process of a browser over its memory cap, and only that browser", async () => {
    const { supervisor, killed } = harness(() => [
      browser(200),
      helper(201, 200, "renderer", 450),
      helper(202, 201, "utility", 10),
      browser(300),
    ]);
    const sample = await supervisor.check();
    expect(killed.toSorted((a, b) => a - b)).toEqual([200, 201, 202]);
    expect(sample.browsers).toBe(1);
    expect(sample.killed.memory).toBe(1);
  });

  it("kills a browser that runs one CPU flat out for its strikes running, and not one that rests between", async () => {
    let busy = 0;
    let resting = 0;
    const { supervisor, killed, advance } = harness(() => [
      browser(200, { cpuMs: busy }),
      browser(300, { cpuMs: resting }),
    ]);
    await supervisor.check();
    for (let round = 1; round <= 4; round += 1) {
      advance(5000);
      busy += 5000;
      // Over the line on every other look only.
      resting += round % 2 === 0 ? 5000 : 100;
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each look follows the clock.
      await supervisor.check();
    }
    expect(killed).toEqual([200]);
    expect(supervisor.latest().killed.cpu).toBe(1);
  });

  it("leaves another run's Chromium alone, and reaps an orphan of ours only where told to", async () => {
    const table = () => [
      browser(200, { parent: 1, profile: "/tmp/browser-left" }),
      helper(201, 200, "renderer"),
      browser(300, { parent: 1, profile: "/home/someone/.config/chromium" }),
      browser(400, { parent: 4242 }),
    ];
    const off = harness(table);
    expect((await off.supervisor.check()).browsers).toBe(0);
    expect(off.killed).toEqual([]);
    const on = harness(table, { ...limits, reapOrphans: true });
    const sample = await on.supervisor.check();
    expect(on.killed.toSorted((a, b) => a - b)).toEqual([200, 201]);
    expect(sample.killed.orphan).toBe(1);
  });

  it("keeps counting when a kill finds the process already gone", async () => {
    const supervisor = createSupervisor({
      readProcesses: () => Promise.resolve([browser(200, { megabytes: 900 })]),
      kill: () => {
        throw new Error("ESRCH");
      },
      ownPid,
      now: () => 0,
      limits,
    });
    await expect(supervisor.check()).resolves.toMatchObject({
      killed: { memory: 1 },
    });
  });

  it("reports counts and bytes, and nothing from a command line", async () => {
    const { supervisor } = harness(() => [
      browser(200, { profile: "/tmp/browser-secret-words" }),
    ]);
    const shown = JSON.stringify(await supervisor.check());
    expect(shown).not.toContain("browser-secret-words");
    expect(shown).not.toContain("chromium");
  });
});

describe("reading the process table", () => {
  it("reads /proc's stat past a name with spaces and brackets", () => {
    expect(
      parseProcStat(
        "4242 (Chrome (x) Helper) S 4200 4242 4242 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 9 0 12345 1000000 2500 18446744073709551615"
      )
    ).toEqual({ pid: 4242, ppid: 4200, cpuMs: 3000 });
    expect(parseProcStat("nonsense")).toBeUndefined();
  });

  it("reads kilobytes off smaps_rollup and status", () => {
    expect(kilobytesOn("Rss:  2048 kB\nPss:   1024 kB\n", "Pss")).toBe(
      1024 * 1024
    );
    expect(kilobytesOn("Name: chromium\nVmRSS:\t  300 kB\n", "VmRSS")).toBe(
      300 * 1024
    );
    expect(kilobytesOn("Name: x\n", "Pss")).toBeUndefined();
  });

  it("reads ps's lines and its CPU times", () => {
    expect(cpuTimeMs("0:01.50")).toBe(1500);
    expect(cpuTimeMs("1:02:03")).toBe(3_723_000);
    expect(cpuTimeMs("2-00:00:01")).toBe(172_801_000);
    expect(
      parsePs(
        "  200   100 204800   0:12.25 /usr/bin/chromium --user-data-dir=/tmp/browser-a\n  201   200  1024   0:00.01 /usr/bin/chromium --type=renderer\n"
      )
    ).toEqual([
      {
        pid: 200,
        ppid: 100,
        memoryBytes: 204_800 * 1024,
        cpuMs: 12_250,
        args: "/usr/bin/chromium --user-data-dir=/tmp/browser-a",
      },
      {
        pid: 201,
        ppid: 200,
        memoryBytes: 1024 * 1024,
        cpuMs: 10,
        args: "/usr/bin/chromium --type=renderer",
      },
    ]);
  });

  it("reads macOS's own footprint off top, past its header and its trend marks", () => {
    expect(
      parseTopMemory(
        "Processes: 700 total\nPID    MEM\n99623  12M\n97635  3232K+\n9   1.5G-\n8  512B\nnot a line\n"
      )
    ).toEqual(
      new Map([
        [99_623, 12 * megabyte],
        [97_635, 3232 * 1024],
        [9, 1.5 * 1024 * megabyte],
        [8, 512],
      ])
    );
  });

  const root = mkdtempSync(join(tmpdir(), "proc-"));
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("reads a /proc tree: proportional memory where it can, resident where not, and leaves a process that ended", async () => {
    const write = (pid: number, files: Readonly<Record<string, string>>) => {
      mkdirSync(join(root, String(pid)));
      for (const [name, text] of Object.entries(files)) {
        writeFileSync(join(root, String(pid), name), text);
      }
    };
    write(200, {
      stat: "200 (chromium) S 100 200 200 0 -1 0 0 0 0 0 100 100 0 0 20 0 1 0 1 1 1",
      cmdline: "/usr/bin/chromium\0--user-data-dir=/tmp/browser-a\0",
      smaps_rollup: "Rss: 4096 kB\nPss: 3072 kB\n",
    });
    write(201, {
      stat: "201 (chromium) S 200 200 200 0 -1 0 0 0 0 0 50 0 0 0 20 0 1 0 1 1 1",
      cmdline: "/usr/bin/chromium\0--type=renderer\0",
      status: "Name: chromium\nVmRSS: 2048 kB\n",
    });
    write(300, {
      stat: "300 (node) S 1 300 300 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 1 1 1",
      cmdline: "node\0server.js\0",
    });
    // Gone between listing and reading.
    mkdirSync(join(root, "400"));
    mkdirSync(join(root, "self"));
    const rows = await procTable(root)();
    expect(rows.toSorted((a, b) => a.pid - b.pid)).toEqual([
      {
        pid: 200,
        ppid: 100,
        cpuMs: 2000,
        memoryBytes: 3072 * 1024,
        args: "/usr/bin/chromium --user-data-dir=/tmp/browser-a",
      },
      {
        pid: 201,
        ppid: 200,
        cpuMs: 500,
        memoryBytes: 2048 * 1024,
        args: "/usr/bin/chromium --type=renderer",
      },
      { pid: 300, ppid: 1, cpuMs: 0, memoryBytes: 0, args: "node server.js" },
    ]);
  });
});

describe("what the service counts as in use", () => {
  it("is a call, a hold until its time, or a live view open, and idle past its bound otherwise", () => {
    let at = 0;
    const book = createUseBook(() => at);
    book.made("a");
    book.made("b");
    book.made("c");
    book.made("d");
    book.touch({ method: "hold", args: ["b", 50_000], market: "us" });
    book.viewOpened("stream-1", "c");
    at = 20_000;
    book.touch({ method: "observe", args: ["d"], market: "us" });
    at = 30_000;
    expect(book.idle(["a", "b", "c", "d"], 15_000)).toEqual(["a"]);
    at = 60_000;
    expect(book.idle(["a", "b", "c", "d"], 15_000)).toEqual(["a", "b", "d"]);
    book.viewClosed("stream-1");
    at = 70_000;
    expect(book.idle(["c"], 15_000)).toEqual([]);
    at = 80_000;
    expect(book.idle(["c"], 15_000)).toEqual(["c"]);
    book.touch({ method: "capabilities", args: [], market: "us" });
    book.touch({ method: "get", args: ["c"], market: "us" });
    expect(book.idle(["c"], 15_000)).toEqual(["c"]);
    book.forget("a");
    expect(book.idle(["a"], 15_000)).toEqual([]);
  });
});
