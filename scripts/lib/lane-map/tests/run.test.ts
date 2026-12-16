/**
 * A gate's lanes into the lane map (AFG49): each lane run's own records and the gate's timing become
 * the lane's measured entry and run time; a failed or silent run writes nothing; a lane the run did
 * not run is never touched; surfaces only accumulate.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { processEnvironment } from "../../../../shared/environment/process.ts";
import { compareLanes } from "../compare.ts";
import { withMeasuredTimes } from "../cost.ts";
import { observedKinds } from "../measured.ts";
import { recordRun } from "../run.ts";
import type { LaneEntry } from "../types.ts";
import type { Universe } from "../universe.ts";

const work = mkdtempSync(
  join(processEnvironment().LOCAL_STATE_DIR ?? tmpdir(), "lane-run-")
);
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

const universe: Universe = {
  tools: new Set(["make_document", "start_task", "web_search"]),
  toolHomes: new Map([["make_document", new Set(["tool:documents"])]]),
  toolPrefixes: [],
  routes: [],
  channels: new Set(["telegram", "task-run"]),
  schedules: new Set(["monitors"]),
  ctl: new Set(),
  notes: [],
};

function record(
  folder: string,
  run: string,
  rc: number,
  seconds: number,
  body: { surfaces: string[]; turns: number; spans: number } | undefined
) {
  writeFileSync(join(folder, `${run}.rc`), `e2e-${run}=${String(rc)}\n`);
  writeFileSync(join(folder, `${run}.seconds`), `${String(seconds)}\n`);
  const records = join(folder, "records", run);
  mkdirSync(records, { recursive: true });
  if (body === undefined) return;
  writeFileSync(
    join(records, `${run}-1.json`),
    JSON.stringify({
      version: 1,
      lane: run,
      pid: 1,
      ...body,
      scheduleRuns: 0,
      read: ["server-log"],
      unrecorded: ["route", "page", "job", "ctl"],
      started: "2026-11-30T00:00:00.000Z",
      ended: "2026-11-30T00:01:00.000Z",
      seconds: 60,
      passed: rc === 0,
      exitCode: rc,
      scenarios: { passed: 2, total: 2 },
    })
  );
}

const at = "2026-11-30T12:00:00.000Z";
const before: LaneEntry[] = [
  { lane: "documents", surfaces: ["tool:make_document"], source: "static", at },
  { lane: "gate", surfaces: ["tool:web_search"], source: "static", at },
  {
    lane: "gate",
    surfaces: ["tool:web_search"],
    source: "measured",
    at: "old",
  },
  { lane: "money", surfaces: ["tool:pay"], source: "measured", at: "old" },
  { lane: "tasks", surfaces: ["tool:start_task"], source: "static", at },
];

describe("a gate run into the lane map (AFG49)", () => {
  it("writes each lane it ran from its records and times, and leaves every other lane as it was", () => {
    const folder = mkdtempSync(join(work, "gate-"));
    record(folder, "documents", 0, 200, {
      surfaces: ["tool:make_document", "tool:tally", "channel:telegram"],
      turns: 4,
      spans: 0,
    });
    record(folder, "documents-public", 0, 40, {
      surfaces: ["tool:start_task", "channel:task-run"],
      turns: 1,
      spans: 3,
    });
    record(folder, "gate", 1, 300, {
      surfaces: ["tool:make_document"],
      turns: 2,
      spans: 0,
    });
    record(folder, "tasks", 0, 90, { surfaces: [], turns: 0, spans: 0 });
    const result = recordRun({
      folder,
      runs: ["documents", "documents-public", "gate", "tasks", "nope"],
      known: new Set(["documents", "gate", "money", "tasks"]),
      map: before,
      universe,
      at,
    });
    expect(result.written).toEqual(["documents", "tasks"]);
    const measured = (lane: string) =>
      result.map.find((e) => e.lane === lane && e.source === "measured");
    expect(measured("documents")).toEqual({
      lane: "documents",
      surfaces: [
        "channel:task-run",
        "channel:telegram",
        "tool:documents",
        "tool:make_document",
        "tool:start_task",
      ],
      source: "measured",
      at,
      seconds: 240,
    });
    // A failed run writes nothing: the earlier entry stays as it was.
    expect(measured("gate")).toEqual(before[2]);
    // A lane this run did not run is never touched.
    expect(measured("money")).toEqual(before[3]);
    // Records that held no turn and no span give a time alone, which the comparison skips.
    expect(measured("tasks")).toEqual({
      lane: "tasks",
      surfaces: [],
      source: "measured",
      at,
      seconds: 90,
    });
    expect(compareLanes(result.map, observedKinds).map((d) => d.lane)).toEqual([
      "documents",
      "gate",
      "money",
    ]);
    expect(result.lines.join("\n")).toContain(
      "gate: not recorded (gate exited 1)"
    );
    expect(result.lines.join("\n")).toContain("tool:tally");
    expect(result.lines.join("\n")).toContain("nope: no lane");
  });

  it("only adds to a lane's measured surfaces, so a run never narrows what is picked", () => {
    const folder = mkdtempSync(join(work, "gate-"));
    record(folder, "gate", 0, 100, {
      surfaces: ["tool:start_task"],
      turns: 1,
      spans: 0,
    });
    const result = recordRun({
      folder,
      runs: ["gate"],
      known: new Set(["gate"]),
      map: before,
      universe,
      at,
    });
    expect(
      result.map.find((e) => e.lane === "gate" && e.source === "measured")
        ?.surfaces
    ).toEqual(["tool:start_task", "tool:web_search"]);
  });

  it("a run with no record writes nothing for that lane", () => {
    const folder = mkdtempSync(join(work, "gate-"));
    record(folder, "tasks", 0, 100, undefined);
    const result = recordRun({
      folder,
      runs: ["tasks"],
      known: new Set(["tasks"]),
      map: before,
      universe,
      at,
    });
    expect(result.changed).toBe(false);
    expect(result.lines).toEqual([
      "tasks: not recorded (tasks left no record); its earlier entry stays",
    ]);
  });

  it("a measured time stands in for an older recorded one", () => {
    const cost = withMeasuredTimes(
      {
        about: "x",
        notes: [],
        lanes: [
          {
            lane: "gate",
            minutes: 30,
            basis: "record",
            source: "a journal's line",
          },
        ],
      },
      [{ lane: "gate", surfaces: [], source: "measured", at, seconds: 600 }]
    );
    expect(cost.lanes).toEqual([
      expect.objectContaining({ lane: "gate", minutes: 10, basis: "wall" }),
    ]);
  });
});
