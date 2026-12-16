/**
 * A gate's lanes into the lane map (AFG49). The release gate (`parallel-gate.sh`, both modes) runs
 * each lane with `LANE_RECORD_DIR=<log folder>/records/<run>`, so each lane run leaves its own
 * records (`scripts/lib/lane-record.ts`), and keeps each run's exit code (`<run>.rc`) and wall time
 * (`<run>.seconds`). After the lanes, this makes each lane's measured entry from them:
 *
 * - a run that passed, whose records hold a turn or a span, adds the surfaces they name, as the tree
 *   names them, to the lane's measured entry, and sets its time: surfaces only accumulate, so a run
 *   never narrows what the selector picks (fail closed);
 * - a run that passed with records that hold neither sets its time alone (an entry with no surfaces
 *   yet is skipped by the comparison): an empty read is not a quiet lane;
 * - a run that failed, or left no record, writes nothing, and the lane's earlier entry stays;
 * - a lane the gate did not run is never touched, so a targeted run removes nothing it did not run.
 *
 * `documents-public` is the documents lane's second run (`--public-origin`): its records and time join
 * the documents lane's.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { measureRecords, readRecords } from "./measured.ts";
import type { LaneEntry } from "./types.ts";
import type { Universe } from "./universe.ts";

/** The lane a gate's run id stands for. */
function laneOfRun(run: string) {
  return run === "documents-public" ? "documents" : run;
}

function readNumber(file: string, pattern: RegExp) {
  if (!existsSync(file)) return undefined;
  const value = pattern.exec(readFileSync(file, "utf8"))?.[1];
  return value === undefined ? undefined : Number(value);
}

export function recordRun(input: {
  folder: string;
  runs: readonly string[];
  known: ReadonlySet<string>;
  map: readonly LaneEntry[];
  universe: Universe;
  at: string;
}) {
  const lines: string[] = [];
  const byLane = new Map<string, string[]>();
  for (const run of input.runs) {
    const lane = laneOfRun(run);
    if (!input.known.has(lane)) {
      lines.push(`${run}: no lane package.json starts, so not recorded`);
      continue;
    }
    byLane.set(lane, [...(byLane.get(lane) ?? []), run]);
  }
  const written: string[] = [];
  let map = [...input.map];
  for (const [lane, runs] of byLane) {
    const records = [];
    let seconds = 0;
    let failed: string | undefined;
    for (const run of runs) {
      const rc = readNumber(join(input.folder, `${run}.rc`), /=(\d+)\s*$/u);
      const read = readRecords(join(input.folder, "records", run));
      const timed =
        readNumber(join(input.folder, `${run}.seconds`), /^(\d+(?:\.\d+)?)/u) ??
        Math.max(0, ...read.records.map((record) => record.seconds));
      if (rc !== 0) {
        failed = `${run} ${rc === undefined ? "left no exit code" : `exited ${String(rc)}`}`;
        break;
      }
      if (read.records.length === 0) {
        failed = `${run} left no record`;
        break;
      }
      records.push(...read.records);
      seconds += timed;
    }
    if (failed !== undefined) {
      lines.push(`${lane}: not recorded (${failed}); its earlier entry stays`);
      continue;
    }
    const measured = measureRecords(records, input.universe);
    const evidence = measured.turns + measured.spans > 0;
    // Surfaces only accumulate: a tool a live model chose on one run and not the next still picks
    // the lane (fail closed), and a run whose records hold nothing keeps what earlier runs found.
    const before =
      map.find((e) => e.lane === lane && e.source === "measured")?.surfaces ??
      [];
    const entry: LaneEntry = {
      lane,
      surfaces: [
        ...new Set([...before, ...(evidence ? measured.surfaces : [])]),
      ].toSorted(),
      source: "measured",
      at: input.at,
    };
    if (seconds > 0) entry.seconds = Math.round(seconds);
    if (!evidence && entry.seconds === undefined && before.length === 0) {
      lines.push(
        `${lane}: its records held no turn, no span and no time; its earlier entry stays`
      );
      continue;
    }
    const counts = records
      .flatMap((record) =>
        record.scenarios === null ? [] : [record.scenarios]
      )
      .reduce(
        (sum, one) => ({
          passed: sum.passed + one.passed,
          total: sum.total + one.total,
        }),
        { passed: 0, total: 0 }
      );
    lines.push(
      `${lane}: ${evidence ? `${String(measured.surfaces.length)} surfaces from ${String(measured.turns)} turns and ${String(measured.spans)} spans` : "a time alone (its records held no turn and no span)"}, ${String(Math.round(seconds))} s${counts.total > 0 ? `, ${String(counts.passed)} of ${String(counts.total)} passed` : ""}${measured.undeclared.length > 0 ? `; named but not declared in the tree: ${measured.undeclared.join(", ")}` : ""}`
    );
    map = [
      ...map.filter((e) => !(e.lane === lane && e.source === "measured")),
      entry,
    ];
    written.push(lane);
  }
  return {
    lines,
    written,
    changed: written.length > 0,
    map: map.toSorted(
      (a, b) => a.lane.localeCompare(b.lane) || a.source.localeCompare(b.source)
    ),
  };
}
