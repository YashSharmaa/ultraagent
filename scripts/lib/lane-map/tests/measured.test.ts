/**
 * The measured lane map (AFG43, AFG44): a lane's own server log read for what really ran, and the
 * static map held to it.
 */
import { describe, expect, it } from "vitest";
import { compareLanes } from "../compare.ts";
import { observedKinds, readServerLog } from "../measured.ts";
import type { LaneEntry } from "../types.ts";
import type { Universe } from "../universe.ts";

const universe: Universe = {
  tools: new Set(["make_document", "start_task", "web_search"]),
  toolHomes: new Map([["make_document", new Set(["tool:documents"])]]),
  toolPrefixes: ["eve__"],
  routes: [],
  channels: new Set(["telegram", "task-run"]),
  schedules: new Set(["precall", "monitors"]),
  ctl: new Set(),
  notes: [],
};

const escape = String.fromCharCode(27);
const log = [
  `${escape}[2m07:32:47.364${escape}[0m ${escape}[31mERROR${escape}[0m`,
  `  ${escape}[2m├─${escape}[0m ${escape}[36mchannel:${escape}[0m kind=telegram`,
  `  ${escape}[2m├─${escape}[0m ${escape}[36mtools:${escape}[0m [{"name":"make_document","outcome":"completed"},{"name":"eve__search","outcome":"completed"}]`,
  `  ├─ channel: kind=task-run`,
  `  ├─ tools: [{"name":"start_task","outcome":"completed"},{"name":"tally","outcome":"completed"}]`,
  `  ├─ tools: []`,
  `[eve:schedule.dispatch] Schedules are disabled in this process (EVE_SCHEDULES_DISABLED); skipping "eve.schedule.${Buffer.from("schedules/precall.ts").toString("base64")}"`,
  `[eve:schedule.dispatch] ran "eve.schedule.${Buffer.from("schedules/monitors.ts").toString("base64")}"`,
].join("\n");

describe("a lane's server log", () => {
  it("names every tool a turn ran, its channel, and a schedule that ran, never one skipped", () => {
    const read = readServerLog(log, universe);
    expect([...read.found].toSorted()).toEqual([
      "channel:task-run",
      "channel:telegram",
      "schedule:monitors",
      "tool:documents",
      "tool:eve__search",
      "tool:make_document",
      "tool:start_task",
    ]);
    expect([...read.undeclared]).toEqual(["tool:tally"]);
    expect(read.turns).toBe(3);
  });
});

function entry(source: LaneEntry["source"], surfaces: string[]): LaneEntry {
  return { lane: "work", surfaces, source, at: "2026-11-30T00:00:00Z" };
}

describe("the static map against a measured run", () => {
  it("finds what each side names alone, over what the records can see", () => {
    const [diff] = compareLanes(
      [
        entry("static", [
          "tool:web_search",
          "tool:make_document",
          "channel:messaging-ops",
          "route:/x",
        ]),
        entry("measured", [
          "tool:make_document",
          "tool:start_task",
          "channel:telegram",
        ]),
      ],
      observedKinds
    );
    expect(diff?.staticOnly).toEqual(["tool:web_search"]);
    expect(diff?.measuredOnly).toEqual(["channel:telegram", "tool:start_task"]);
  });

  it("passes a difference named with why", () => {
    const [diff] = compareLanes(
      [
        entry("static", ["tool:web_search"]),
        entry("measured", ["tool:start_task"]),
      ],
      observedKinds,
      [
        {
          lane: "work",
          surface: "tool:web_search",
          side: "staticOnly",
          why: "a scenario checks it is never called",
        },
        {
          lane: "work",
          surface: "tool:start_task",
          side: "measuredOnly",
          why: "triage starts the job in code",
        },
      ]
    );
    expect(diff?.staticOnly).toEqual([]);
    expect(diff?.measuredOnly).toEqual([]);
  });

  it("holds no lane that has no measured entry", () => {
    expect(
      compareLanes([entry("static", ["tool:web_search"])], observedKinds)
    ).toEqual([]);
  });
});
