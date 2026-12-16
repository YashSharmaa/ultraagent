/**
 * The lane map's builder and checker (AFG40 to AFG47). The selector (`scripts/affected.ts`) reads
 * `scripts/lane-map.json` to know which surfaces each real-stack lane exercises.
 *
 *   node --experimental-strip-types scripts/lane-map.ts build
 *       read every lane's script and harness by AST and write the static entries (measured ones
 *       are kept) and `scripts/lib/lane-map/evidence.json` (where each surface was read)
 *   node --experimental-strip-types scripts/lane-map.ts check
 *       fail when the static map is not what the tree says, a lane has no entry, a measured entry
 *       and the static one differ unexplained, or a backtest case or cost row no longer fits the tree
 *   node --experimental-strip-types scripts/lane-map.ts record --lane <lane> (--log <lane log> | --from <scratch>)... [--spans <jsonl>] [--write]
 *       after a whole-system run, the surfaces the lane's own records say it exercised
 *   node --experimental-strip-types scripts/lane-map.ts record-run --gate-log <folder> --lanes "gate telegram documents-public ..." [--whole]
 *       after a gate's lanes (AFG49): each lane run's own records (`<folder>/records/<run>`, written
 *       by scripts/lib/lane-record.ts) and the gate's timing (`<folder>/<run>.rc`, `.seconds`) become
 *       that lane's measured entry and run time; a lane the run did not run is never touched
 *   node --experimental-strip-types scripts/lane-map.ts diff
 *       static against measured, lane by lane: what the static map missed, what it named that never ran
 *   node --experimental-strip-types scripts/lane-map.ts backtest --selector <module> [--export select] [--only <case ids>]
 *       every recorded lane failure through a selector: it must pick the lane for its cause
 *   node --experimental-strip-types scripts/lane-map.ts saving --lanes gate,telegram,...
 *       the lane-minutes a plan saves, from the lanes' recorded run times
 *
 * It loads no TypeScript program (one file parsed at a time) and runs no lane.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { recordRun } from "./lib/lane-map/run.ts";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  backtestFailures,
  caseProblems,
  readBacktest,
  runBacktest,
} from "./lib/lane-map/backtest.ts";
import type { Selector } from "./lib/lane-map/backtest.ts";
import { compareLanes, differencesSchema } from "./lib/lane-map/compare.ts";
import {
  readCost,
  savingLine,
  savingOf,
  withMeasuredTimes,
} from "./lib/lane-map/cost.ts";
import { measureLane, observedKinds } from "./lib/lane-map/measured.ts";
import { lanesOf, readLanes } from "./lib/lane-map/static.ts";
import { laneMapSchema } from "./lib/lane-map/types.ts";
import type { LaneEntry, LaneRead } from "./lib/lane-map/types.ts";
import { readUniverse } from "./lib/lane-map/universe.ts";

const root = resolve(import.meta.dirname, "..");
const mapFile = join(root, "scripts/lane-map.json");
const evidenceFile = join(root, "scripts/lib/lane-map/evidence.json");
const differencesFile = join(root, "scripts/lib/lane-map/differences.json");

function readMap(): LaneEntry[] {
  if (!existsSync(mapFile)) return [];
  return laneMapSchema.parse(JSON.parse(readFileSync(mapFile, "utf8")));
}

/** The repository's formatter over what this wrote, so `oxfmt --check .` holds it as written. */
function formatWritten(files: readonly string[]) {
  const run = spawnSync(
    join(root, "node_modules/.bin/oxfmt"),
    files.map((file) => relative(root, file)),
    { cwd: root, stdio: "ignore" }
  );
  if (run.status !== 0) {
    console.error(
      `lane map: oxfmt did not run; format ${files.join(", ")} before committing`
    );
  }
}

function writeMap(map: readonly LaneEntry[]) {
  writeFileSync(mapFile, `${JSON.stringify(map, null, 2)}\n`);
  formatWritten([mapFile]);
}

function writeEvidence(evidence: ReturnType<typeof evidenceOf>) {
  writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
  formatWritten([evidenceFile]);
}

function staticEntries(reads: readonly LaneRead[], at: string): LaneEntry[] {
  return reads.map((read) => ({
    lane: read.lane,
    surfaces: read.surfaces,
    source: "static" as const,
    at,
  }));
}

function evidenceOf(reads: readonly LaneRead[], notes: readonly string[]) {
  return {
    about:
      "Where each lane's static surfaces were read (file and line), the lane's own harness files, and the product declarations its harness imports by name. Written by scripts/lane-map.ts build.",
    notes,
    lanes: reads.map((read) => ({
      lane: read.lane,
      files: read.files,
      productImports: read.productImports,
      evidence: read.evidence.map(
        (e) => `${e.surface} ${e.file}:${String(e.line)} ${e.text}`
      ),
    })),
  };
}

function build() {
  const universe = readUniverse(root);
  const reads = readLanes(root, universe);
  const kept = readMap().filter((entry) => entry.source === "measured");
  const map = [
    ...staticEntries(reads, new Date().toISOString()),
    ...kept,
  ].toSorted(
    (a, b) => a.lane.localeCompare(b.lane) || a.source.localeCompare(b.source)
  );
  writeMap(map);
  writeEvidence(evidenceOf(reads, universe.notes));
  const unknown = reads.filter((read) =>
    read.surfaces.some((s) => s.startsWith("unknown:"))
  );
  console.log(
    `lane map: ${String(reads.length)} lanes, ${String(reads.reduce((n, r) => n + r.surfaces.length, 0))} surfaces; ${String(unknown.length)} lanes carry unknown:<why> (${unknown.map((r) => r.lane).join(", ")}); ${String(kept.length)} measured entries kept`
  );
  return 0;
}

function check() {
  const problems: string[] = [];
  let map: LaneEntry[] = [];
  try {
    map = readMap();
  } catch (cause) {
    problems.push(`scripts/lane-map.json does not parse: ${String(cause)}`);
  }
  const universe = readUniverse(root);
  const reads = readLanes(root, universe);
  const lanes = new Set(lanesOf(root).map((lane) => lane.lane));
  for (const read of reads) {
    const entry = map.find(
      (e) => e.lane === read.lane && e.source === "static"
    );
    if (entry === undefined) {
      problems.push(
        `${read.lane}: no static entry (run scripts/lane-map.ts build)`
      );
      continue;
    }
    const want = JSON.stringify(read.surfaces);
    if (JSON.stringify(entry.surfaces) !== want) {
      const had = new Set(entry.surfaces);
      const now = new Set(read.surfaces);
      problems.push(
        `${read.lane}: the static map is stale (gained ${read.surfaces.filter((s) => !had.has(s)).join(", ") || "nothing"}; lost ${entry.surfaces.filter((s) => !now.has(s)).join(", ") || "nothing"}); run scripts/lane-map.ts build`
      );
    }
  }
  for (const entry of map) {
    if (!lanes.has(entry.lane))
      problems.push(
        `${entry.lane}: an entry for a lane package.json does not start`
      );
  }
  if (existsSync(evidenceFile)) {
    // Compared as data, so a formatter's line breaks never read as a stale record.
    const now = JSON.stringify(evidenceOf(reads, universe.notes));
    const kept = JSON.stringify(JSON.parse(readFileSync(evidenceFile, "utf8")));
    if (kept !== now) {
      problems.push(
        "scripts/lib/lane-map/evidence.json is stale; run scripts/lane-map.ts build"
      );
    }
  } else {
    problems.push(
      "scripts/lib/lane-map/evidence.json is missing; run scripts/lane-map.ts build"
    );
  }
  const explained = existsSync(differencesFile)
    ? differencesSchema.parse(JSON.parse(readFileSync(differencesFile, "utf8")))
    : [];
  for (const delta of compareLanes(map, observedKinds, explained)) {
    if (delta.staticOnly.length > 0) {
      problems.push(
        `${delta.lane}: the static map names what its measured run never touched: ${delta.staticOnly.join(", ")} (fix the read, or name each in differences.json with why)`
      );
    }
    if (delta.measuredOnly.length > 0) {
      problems.push(
        `${delta.lane}: its measured run touched what the static map misses: ${delta.measuredOnly.join(", ")}`
      );
    }
  }
  problems.push(...caseProblems(root, readBacktest(root), lanes));
  for (const row of readCost(root).lanes) {
    if (!lanes.has(row.lane)) problems.push(`cost.json: no lane ${row.lane}`);
  }
  for (const problem of problems) console.error(`lane map: ${problem}`);
  console.log(
    problems.length === 0
      ? `lane map: current (${String(reads.length)} lanes, ${String(readBacktest(root).length)} backtest cases, ${String(map.filter((e) => e.source === "measured").length)} measured entries)`
      : `lane map: ${String(problems.length)} problems`
  );
  return problems.length === 0 ? 0 : 1;
}

/** The scratch folders a lane log names (`logs in <folder>`, as the lanes print it). */
function foldersInLog(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return [
    ...new Set(
      [...text.matchAll(/\blogs(?: and pictures)? in (\/[^\s,]+)/gu)].map(
        (match) => match[1] ?? ""
      )
    ),
  ].filter((folder) => folder !== "" && existsSync(folder));
}

function record(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      lane: { type: "string" },
      from: { type: "string", multiple: true },
      log: { type: "string", multiple: true },
      spans: { type: "string" },
      write: { type: "boolean" },
    },
  });
  const lane = values.lane;
  if (lane === undefined || !lanesOf(root).some((l) => l.lane === lane)) {
    console.error("Name a lane package.json starts with --lane.");
    return 2;
  }
  const folders = [
    ...(values.from ?? []),
    ...(values.log ?? []).flatMap(foldersInLog),
  ];
  if (folders.length === 0 && values.spans === undefined) {
    console.error(
      "No records: give --from <scratch folder>, --log <lane log> naming one, or --spans <jsonl>. A lane that deletes its scratch on a pass leaves nothing to read."
    );
    return 1;
  }
  const universe = readUniverse(root);
  const measured = measureLane(folders, universe, values.spans);
  console.log(JSON.stringify({ lane, ...measured }, null, 2));
  if (measured.turns === 0 && values.spans === undefined) {
    console.error(
      "The records hold no turn, so nothing is written: an empty read is not a quiet lane."
    );
    return 1;
  }
  if (values.write === true) {
    const newest = Math.max(
      ...measured.sources.map((source) => statSync(source).mtimeMs)
    );
    const map = readMap().filter(
      (e) => !(e.lane === lane && e.source === "measured")
    );
    map.push({
      lane,
      surfaces: measured.surfaces,
      source: "measured",
      at: new Date(newest).toISOString(),
    });
    writeMap(
      map.toSorted(
        (a, b) =>
          a.lane.localeCompare(b.lane) || a.source.localeCompare(b.source)
      )
    );
    console.log(`lane map: ${lane}'s measured entry written`);
  }
  return 0;
}

function recordRunCommand(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      "gate-log": { type: "string" },
      lanes: { type: "string" },
      whole: { type: "boolean" },
    },
  });
  const folder = values["gate-log"];
  if (folder === undefined || values.lanes === undefined) {
    console.error(
      'Give --gate-log <the gate\'s log folder> and --lanes "<the runs>".'
    );
    return 2;
  }
  const result = recordRun({
    folder,
    runs: values.lanes.split(/\s+/u).filter(Boolean),
    known: new Set(lanesOf(root).map((lane) => lane.lane)),
    map: readMap(),
    universe: readUniverse(root),
    at: new Date().toISOString(),
  });
  for (const line of result.lines) console.log(line);
  if (result.changed) {
    writeMap(result.map);
    console.log(
      `lane map: ${String(result.written.length)} measured entr${result.written.length === 1 ? "y" : "ies"} written into scripts/lane-map.json (${result.written.join(", ")})${values.whole === true ? "; a whole-system run" : "; a targeted run, so only the lanes it ran"}`
    );
  } else {
    console.log("lane map: no measured entry written");
  }
  return 0;
}

function diff() {
  const explained = existsSync(differencesFile)
    ? differencesSchema.parse(JSON.parse(readFileSync(differencesFile, "utf8")))
    : [];
  const diffs = compareLanes(readMap(), observedKinds, explained);
  if (diffs.length === 0) console.log("lane map: no measured entry yet");
  for (const d of diffs) {
    console.log(
      `${d.lane}: the static map missed ${d.measuredOnly.join(" ") || "nothing"} | it named, and the run never touched, ${d.staticOnly.join(" ") || "nothing"} | explained ${String(d.explained.length)}`
    );
  }
  return 0;
}

async function backtest(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      selector: { type: "string" },
      export: { type: "string" },
      only: { type: "string" },
    },
  });
  const only = values.only?.split(",");
  const cases = readBacktest(root).filter(
    (item) => only === undefined || only.includes(item.id)
  );
  // What the map alone can say: a cause in the lane's own harness, or a product declaration its
  // harness imports by name, picks the lane with no trace at all.
  const universe = readUniverse(root);
  const reads = new Map(
    readLanes(root, universe).map((read) => [read.lane, read])
  );
  const direct = cases.filter((item) => {
    const read = reads.get(item.lane);
    if (read === undefined) return false;
    if (read.files.includes(item.causeFile)) return true;
    return read.productImports.some(
      (p) =>
        p.file === item.causeFile &&
        (item.causeDeclaration === null ||
          p.names.includes(item.causeDeclaration) ||
          p.names.includes("*"))
    );
  });
  console.log(
    `backtest: ${String(cases.length)} cases over ${String(new Set(cases.map((c) => c.lane)).size)} lanes; ${String(direct.length)} found by the lane's own harness or imports alone (${direct.map((c) => c.id).join(", ")}); the rest need the declaration trace`
  );
  if (values.selector === undefined) return 0;
  const name = values.export ?? "select";
  const selectorModule = z.looseObject({
    [name]: z.custom<Selector>(
      (value) => value instanceof Function,
      `exports no ${name} function`
    ),
  });
  const loaded = selectorModule.safeParse(
    await import(pathToFileURL(resolve(values.selector)).href)
  );
  const select = loaded.success ? loaded.data[name] : undefined;
  if (select === undefined) {
    console.error(`${values.selector} exports no ${name} function`);
    return 2;
  }
  const results = await runBacktest(cases, select);
  for (const r of results)
    console.log(
      `${r.outcome.padEnd(8)} ${r.id} -> ${r.lane}${r.reasons[0] ? `: ${r.reasons[0]}` : ""}`
    );
  const failed = backtestFailures(results);
  const wide = results.filter((r) => r.outcome === "wide").length;
  console.log(
    `backtest: ${String(results.length - failed.length)} of ${String(results.length)} pass (${String(wide)} only by going wide)`
  );
  return failed.length === 0 ? 0 : 1;
}

function saving(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { lanes: { type: "string" } },
  });
  const all = lanesOf(root).map((lane) => lane.lane);
  const picked = (values.lanes ?? "").split(",").filter(Boolean);
  console.log(
    savingLine(
      savingOf(withMeasuredTimes(readCost(root), readMap()), all, picked)
    )
  );
  return 0;
}

async function main(command: string | undefined, rest: string[]) {
  switch (command) {
    case "build":
      return build();
    case "check":
      return check();
    case "record":
      return record(rest);
    case "record-run":
      return recordRunCommand(rest);
    case "diff":
      return diff();
    case "backtest":
      return backtest(rest);
    case "saving":
      return saving(rest);
    default:
      console.error(
        "Usage: scripts/lane-map.ts build | check | record | record-run | diff | backtest | saving"
      );
      return 2;
  }
}

const [command, ...rest] = process.argv.slice(2);
process.exitCode = await main(command, rest);
