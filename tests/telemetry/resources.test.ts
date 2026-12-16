/**
 * Resources per service (observability plan 3.6, 3.7; OV28, OV30): one figure a minute per
 * series from 15-second samples, a gauge at its highest and a counter as its change; a crash
 * counted from the next start; the scheduler's readings of the database, the queue, the load,
 * the browser service and the slices; and no read of a query's text or a job's payload.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createMemoryEndMarker,
  emitMinute,
  highWaterOf,
  instanceCodeOf,
  minuteOf,
  readCgroup,
  readNetwork,
  startClusterSampler,
  startResourceSampler,
} from "@compose/resources";
import type { LookRatios } from "@compose/resources";
import {
  crashesSince,
  markMemoryEnds,
  noteAlive,
  noteStopped,
  readDatabase,
  readQueue,
  recordBoot,
  tableClassOf,
} from "@db/services/resources";
import type { TelemetryFields } from "@core/ports/telemetry";
import { applyTreeSchema } from "../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const scratch = mkdtempSync(join(tmpdir(), "resources-"));

beforeAll(async () => {
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
  rmSync(scratch, { recursive: true, force: true });
});

function fakeCgroup(name: string, files: Record<string, string>) {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

describe("reading a container", () => {
  it("reads memory, its limit, out-of-memory kills and CPU from cgroup v2", () => {
    const dir = fakeCgroup("agent", {
      "memory.current": "104857600\n",
      "memory.max": "536870912\n",
      "memory.events": "low 0\nhigh 0\nmax 2\noom 1\noom_kill 1\n",
      "cpu.stat": "usage_usec 2500000\nuser_usec 2000000\n",
    });
    expect(readCgroup(dir)).toEqual({
      memoryBytes: 104_857_600,
      memoryLimitBytes: 536_870_912,
      oomKills: 1,
      cpuSeconds: 2.5,
    });
  });

  it("says nothing for a limit of max, or outside a container", () => {
    const dir = fakeCgroup("unlimited", { "memory.max": "max\n" });
    expect(readCgroup(dir).memoryLimitBytes).toBeUndefined();
    expect(readCgroup(join(scratch, "nowhere"))).toEqual({
      memoryBytes: undefined,
      memoryLimitBytes: undefined,
      oomKills: undefined,
      cpuSeconds: undefined,
    });
  });

  it("adds the bytes through every interface but loopback", () => {
    const path = join(scratch, "net-dev");
    writeFileSync(
      path,
      [
        "Inter-|   Receive                                                |  Transmit",
        " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
        "    lo:  9999       1    0    0    0     0          0         0     9999       1    0    0    0     0       0          0",
        "  eth0:  1000      10    0    0    0     0          0         0      300       3    0    0    0     0       0          0",
        "  eth1:   500       5    0    0    0     0          0         0      200       2    0    0    0     0       0          0",
      ].join("\n")
    );
    expect(readNetwork(path)).toEqual({ rx: 1500, tx: 500 });
  });

  it("names a replica by its class and host, never a person", () => {
    expect(instanceCodeOf("agent", "3f2a9c1b8d7e")).toBe("agent-3f2a9c1b8d7e");
    expect(instanceCodeOf("scheduler", "Scheduler-1")).toBe("scheduler-1");
    expect(instanceCodeOf("web", "")).toBe("web-1");
  });
});

describe("one point a minute", () => {
  it("keeps a gauge's highest and a counter's change", () => {
    const before = { cpuSeconds: 10, oomKills: 1, rxBytes: 100, txBytes: 50 };
    const figures = minuteOf(
      [
        {
          memoryBytes: 300,
          memoryLimitBytes: 1000,
          heapBytes: 50,
          heapLimitBytes: 100,
          cpuSeconds: 11,
          eventLoopP99Ms: 4,
        },
        {
          memoryBytes: 950,
          memoryLimitBytes: 1000,
          heapBytes: 92,
          heapLimitBytes: 100,
          cpuSeconds: 13,
          eventLoopP99Ms: 12,
        },
        {
          memoryBytes: 400,
          memoryLimitBytes: 1000,
          heapBytes: 60,
          heapLimitBytes: 100,
          cpuSeconds: 14,
          oomKills: 2,
          rxBytes: 400,
          txBytes: 80,
          eventLoopP99Ms: 2,
        },
      ],
      before
    );
    expect(figures).toMatchObject({
      memoryBytes: 950,
      heapBytes: 92,
      eventLoopP99Ms: 12,
      cpuSeconds: 4,
      oomKills: 1,
      rxBytes: 300,
      txBytes: 30,
      heapRatio: 0.92,
      memoryRatio: 0.95,
    });
    // The first minute has no change to say.
    expect(minuteOf([{ cpuSeconds: 5 }], undefined).cpuSeconds).toBeUndefined();
  });

  it("writes each series once, labelled by class and replica only", () => {
    const points: { name: string; value: number; labels: object }[] = [];
    emitMinute(
      (name, value, labels) => points.push({ name, value, labels }),
      { memoryBytes: 10, cpuSeconds: 2, rxBytes: 5, txBytes: 6 },
      { class: "agent", instance: "agent-1" }
    );
    expect(points).toEqual([
      {
        name: "resource.memory_bytes",
        value: 10,
        labels: { class: "agent", instance: "agent-1", kind: undefined },
      },
      {
        name: "resource.cpu_seconds",
        value: 2,
        labels: { class: "agent", instance: "agent-1", kind: undefined },
      },
      {
        name: "network.bytes",
        value: 5,
        labels: { class: "agent", instance: "agent-1", kind: "rx" },
      },
      {
        name: "network.bytes",
        value: 6,
        labels: { class: "agent", instance: "agent-1", kind: "tx" },
      },
    ]);
  });
});

describe("the scheduler's view of everything shared", () => {
  it("writes load at its highest, the database, the queue, the browser service and the slices", async () => {
    const postgres = fakeCgroup("oi-postgres.slice", {
      "memory.current": "2000\n",
      "memory.max": "8000\n",
      "memory.events": "oom_kill 0\n",
      "cpu.stat": "usage_usec 1000000\n",
    });
    const points: { name: string; value: number; labels: TelemetryFields }[] =
      [];
    let inFlight = 3;
    let killed = 1;
    let deadlocks = 4;
    const sampler = startClusterSampler({
      timers: false,
      emit: (name, value, labels) => points.push({ name, value, labels }),
      slices: [
        { serviceClass: "postgres", instance: "postgres-1", dir: postgres },
        {
          serviceClass: "ingress",
          instance: "ingress-1",
          dir: join(scratch, "no-slice"),
        },
      ],
      diskPath: scratch,
      readings: {
        load: () =>
          Promise.resolve({
            turnsInFlight: { in: inFlight },
            tasksRunning: [{ market: "in", kind: "research", running: 2 }],
          }),
        database: () =>
          Promise.resolve({
            bytes: { telemetry: 100, ledger: 50 },
            totalBytes: 150,
            connections: { active: 2, idle: 5 },
            cacheHitRatio: 0.99,
            deadlocks,
          }),
        queue: () => Promise.resolve({ due: 7, oldestSeconds: 42 }),
        browser: () =>
          Promise.resolve({
            browsers: 2,
            memoryBytes: 900,
            largestBrowserBytes: 600,
            killed: { memory: killed, cpu: 0, orphan: 0 },
            service: {
              instance: "browser-1",
              memoryBytes: 1200,
              cpuSeconds: 30,
            },
          }),
      },
    });
    await sampler.sample();
    inFlight = 6;
    await sampler.sample();
    inFlight = 1;
    await sampler.minute();
    const value = (name: string, labels: TelemetryFields = {}) =>
      points.find(
        (point) =>
          point.name === name &&
          Object.entries(labels).every(
            ([key, want]) => point.labels[key] === want
          )
      )?.value;
    expect(value("load.turns_in_flight", { market: "in" })).toBe(6);
    expect(value("load.tasks_running", { kind: "research" })).toBe(2);
    expect(value("db.bytes", { class: "telemetry" })).toBe(100);
    expect(value("db.connections", { state: "idle" })).toBe(5);
    expect(value("db.cache_hit_ratio")).toBe(0.99);
    expect(value("queue.oldest_seconds")).toBe(42);
    expect(value("host.disk_free_bytes")).toBeGreaterThan(0);
    expect(value("browser.memory_bytes", { kind: "largest" })).toBe(600);
    expect(value("resource.memory_bytes", { class: "browser" })).toBe(1200);
    expect(value("resource.memory_bytes", { class: "postgres" })).toBe(2000);
    // The ingress slice isn't there: not measured, so nothing is written for it.
    expect(points.some((point) => point.labels.class === "ingress")).toBe(
      false
    );
    // Counters say their change: nothing the first minute, then the difference.
    expect(value("db.deadlocks")).toBeUndefined();
    points.length = 0;
    killed = 3;
    deadlocks = 5;
    await sampler.minute();
    expect(value("browser.kills", { kind: "memory" })).toBe(2);
    expect(value("db.deadlocks")).toBe(1);
  });
});

const at = (minutes: number) =>
  new Date(Date.parse("2026-11-10T10:00:00Z") + minutes * 60_000);

describe("the boot row", () => {
  it("reads the start before it: first, clean, a crash, or out of memory", async () => {
    const replica = { serviceClass: "agent", instance: "agent-test" };
    const first = await recordBoot(database, { ...replica, at: at(0) });
    expect(first.previousEnd).toBe("first");
    await noteStopped(database, first.id, at(1));
    const second = await recordBoot(database, { ...replica, at: at(2) });
    expect(second.previousEnd).toBe("clean");
    await noteAlive(database, second.id, {
      at: at(3),
      heapRatio: 0.4,
      memoryRatio: 0.5,
    });
    const third = await recordBoot(database, { ...replica, at: at(4) });
    expect(third.previousEnd).toBe("crash");
    await noteAlive(database, third.id, {
      at: at(5),
      heapRatio: 0.93,
      memoryRatio: 0.6,
    });
    const fourth = await recordBoot(database, { ...replica, at: at(6) });
    expect(fourth.previousEnd).toBe("memory");
    const crashes = await crashesSince(database, at(0));
    expect(
      crashes.toSorted((a, b) => a.previousEnd.localeCompare(b.previousEnd))
    ).toEqual([
      { serviceClass: "agent", previousEnd: "crash", n: 1 },
      { serviceClass: "agent", previousEnd: "memory", n: 1 },
    ]);
  });
});

const mb = (n: number) => String(n * 1024 * 1024);

describe("a spike between two looks, and a kill that took the container (RLY42, RLY43)", () => {
  it("reads the cgroup's high-water mark, and counts it only where it rose since the look before", () => {
    const dir = fakeCgroup("peaked", {
      "memory.current": `${mb(600)}\n`,
      "memory.peak": `${mb(1300)}\n`,
    });
    expect(readCgroup(dir).memoryPeakBytes).toBe(1300 * 1024 * 1024);
    // The first look takes the mark; one that did not rise says nothing of this interval.
    expect(highWaterOf(600, 1300, undefined)).toBe(1300);
    expect(highWaterOf(600, 1300, 1300)).toBe(600);
    expect(highWaterOf(600, 1310, 1300)).toBe(1310);
    // A kernel without memory.peak: the memory now, as before.
    expect(highWaterOf(600, undefined, undefined)).toBe(600);
  });

  it("puts every look's nearness to the limits on the boot row's heartbeat, the spike's included", () => {
    // The incident's shape: 666 MB of 1,312 at one look, 646 MB more within 18 seconds.
    const dir = fakeCgroup("agent-look", {
      "memory.current": `${mb(666)}\n`,
      "memory.max": `${mb(1312)}\n`,
      "memory.peak": `${mb(700)}\n`,
    });
    const looks: LookRatios[] = [];
    const sampler = startResourceSampler({
      serviceClass: "agent",
      instance: "agent-test",
      cgroupDir: dir,
      netDevPath: join(scratch, "no-net"),
      timers: false,
      onLook: (ratios) => looks.push(ratios),
    });
    try {
      sampler.look();
      writeFileSync(join(dir, "memory.peak"), `${mb(1300)}\n`);
      writeFileSync(join(dir, "memory.current"), `${mb(640)}\n`);
      sampler.look();
      sampler.look();
    } finally {
      sampler.stop();
    }
    const memory = looks.map((look) =>
      Math.round((look.memoryRatio ?? 0) * 1000)
    );
    // The first look reads the mark (700); the spike to 1,300 MB counts at the look after it,
    // though the memory now is 640; the look after that sees the memory now again.
    expect(memory).toEqual([534, 991, 488]);
    expect(looks.every((look) => (look.heapRatio ?? 0) > 0)).toBe(true);
  });

  it("counts a kill on a Node service's slice, where its container's own counter died with it", async () => {
    const agents = fakeCgroup("oi-agent.slice", {
      "memory.events": "low 0\nhigh 0\nmax 9\noom 1\noom_kill 1\n",
    });
    const browsers = fakeCgroup("oi-browser.slice", {
      "memory.events": "oom_kill 4\n",
    });
    const points: { name: string; value: number; labels: TelemetryFields }[] =
      [];
    const killed: [string, number][] = [];
    let looks = 0;
    let ownKills = 2;
    const sampler = startClusterSampler({
      timers: false,
      emit: (name, value, labels) => points.push({ name, value, labels }),
      slices: [],
      nodeSlices: [
        { serviceClass: "agent", dir: agents },
        { serviceClass: "browser", dir: browsers },
        { serviceClass: "web", dir: join(scratch, "no-web-slice") },
      ],
      onMemoryKills: (serviceClass, kills) =>
        killed.push([serviceClass, kills]),
      onLook: () => {
        looks += 1;
        return Promise.resolve();
      },
      diskPath: scratch,
      readings: {
        load: () => Promise.resolve({ turnsInFlight: {}, tasksRunning: [] }),
        database: () => Promise.reject(new Error("not here")),
        queue: () => Promise.resolve(undefined),
        browser: () =>
          Promise.resolve({
            browsers: 0,
            memoryBytes: 0,
            largestBrowserBytes: 0,
            killed: { memory: 0, cpu: 0, orphan: 0 },
            service: { instance: "browser-1", oomKills: ownKills },
          }),
      },
    });
    const kills = () =>
      points.filter((point) => point.name === "resource.oom_kills");
    // The first look has nothing to compare with: a kill before the scheduler started says nothing.
    await sampler.minute();
    expect(kills()).toEqual([]);
    // One agent killed, so its container restarted with a counter of 0: the slice still has it.
    writeFileSync(join(agents, "memory.events"), "oom 2\noom_kill 2\n");
    ownKills = 3;
    writeFileSync(join(browsers, "memory.events"), "oom_kill 5\n");
    await sampler.sample();
    expect(kills()).toEqual([
      {
        name: "resource.oom_kills",
        value: 1,
        labels: { class: "agent", instance: "agent-slice" },
      },
      {
        name: "resource.oom_kills",
        value: 1,
        labels: { class: "browser", instance: "browser-slice" },
      },
    ]);
    expect(killed).toEqual([
      ["agent", 1],
      ["browser", 1],
    ]);
    // The browser container's own counter is in its slice's, so it is not counted twice.
    points.length = 0;
    ownKills = 4;
    await sampler.minute();
    expect(kills()).toEqual([]);
    expect(looks).toBe(3);
  });

  it("classes the start after a slice's kill as a memory end, whether its row came first or after", async () => {
    const replica = { serviceClass: "agent", instance: "agent-killed" };
    const first = await recordBoot(database, { ...replica, at: at(100) });
    // Its last look was low: the spike came between two looks, and the process died in it.
    await noteAlive(database, first.id, {
      at: at(101),
      heapRatio: 0.36,
      memoryRatio: 0.51,
    });
    let clock = at(102).getTime();
    const marker = createMemoryEndMarker({
      mark: (input) => markMemoryEnds(database, input),
      now: () => clock,
    });
    // Seen before the restarted replica wrote its row: nothing to class yet, so it waits.
    marker.noteKills("agent", 1);
    await marker.settle();
    expect(marker.waiting()).toBe(1);
    clock += 20_000;
    const second = await recordBoot(database, {
      ...replica,
      at: new Date(clock),
    });
    expect(second.previousEnd).toBe("crash");
    await marker.settle();
    expect(marker.waiting()).toBe(0);
    const ends = await crashesSince(database, at(100));
    expect(ends).toContainEqual({
      serviceClass: "agent",
      previousEnd: "memory",
      n: 1,
    });
    expect(
      ends.some(
        (row) => row.serviceClass === "agent" && row.previousEnd === "crash"
      )
    ).toBe(false);
    // A kill no start ever follows is let go after five minutes, never matched to a later crash.
    marker.noteKills("scheduler", 1);
    clock += 6 * 60_000;
    await marker.settle();
    expect(marker.waiting()).toBe(0);
  });

  it("classes both restarts when two agents are killed a look apart, never one start for two kills", async () => {
    const base = Date.parse("2026-11-10T12:00:00Z");
    const second = (n: number) => new Date(base + n * 1000);
    const a = { serviceClass: "agent", instance: "agent-twice-a" };
    const b = { serviceClass: "agent", instance: "agent-twice-b" };
    await Promise.all(
      [a, b].map(async (replica) => {
        const boot = await recordBoot(database, {
          ...replica,
          at: second(-600),
        });
        await noteAlive(database, boot.id, {
          at: second(-5),
          heapRatio: 0.3,
          memoryRatio: 0.5,
        });
      })
    );
    let clock = second(0).getTime();
    const marker = createMemoryEndMarker({
      mark: (input) => markMemoryEnds(database, input),
      now: () => clock,
    });
    // a is killed at 0 and restarts at 3 s; the kill is seen at 15 s. b, given the same re-run
    // read, is killed at 20 s and restarts at 23 s; that kill is seen at 30 s.
    await recordBoot(database, { ...a, at: second(3) });
    clock = second(15).getTime();
    marker.noteKills("agent", 1);
    await marker.settle();
    await recordBoot(database, { ...b, at: second(23) });
    clock = second(30).getTime();
    marker.noteKills("agent", 1);
    await marker.settle();
    expect(marker.waiting()).toBe(0);
    expect(await crashesSince(database, second(0))).toEqual([
      { serviceClass: "agent", previousEnd: "memory", n: 2 },
    ]);
  });
});

describe("the database and the queue", () => {
  it("reads sizes by class, connections and cache hits, and no queue where there is none", async () => {
    const reading = await readDatabase(database);
    expect(reading.totalBytes).toBeGreaterThan(0);
    expect(Object.keys(reading.bytes)).toContain("telemetry");
    expect(await readQueue(database)).toBeUndefined();
    expect(tableClassOf("workflow", "workflow_runs")).toBe("workflow");
    expect(tableClassOf("public", "audit_events")).toBe("ledger");
    expect(tableClassOf("public", "span_rollups_hour")).toBe("telemetry");
    expect(tableClassOf("public", "conversation_messages")).toBe("messages");
    expect(tableClassOf("public", "something_new")).toBe("other");
  });

  it("names its columns, and never reads a query's text or a job's payload (D7)", () => {
    const source = readFileSync("db/services/resources.ts", "utf8");
    const reads = source.replaceAll(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, "");
    expect(reads).not.toMatch(/select\s+\*/iu);
    expect(reads).not.toMatch(/\bquery\b/u);
    for (const column of [
      "payload",
      "last_error",
      "input_json",
      "output_json",
      "result",
      "data",
    ]) {
      expect(reads).not.toMatch(new RegExp(`\\b${column}\\b`, "u"));
    }
    expect(reads).toMatch(/run_at/u);
    expect(reads).toMatch(/is_available/u);
  });
});
