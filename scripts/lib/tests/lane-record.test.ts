/**
 * Every lane leaves a record (AFG48): on a fixture stack (a scratch folder with a server log, a
 * database answered by stand-in Postgres tools, stopped through `scripts/local-postgres.ts` as every
 * lane stops its own, and a lane script that deletes its scratch on the way out), the
 * record holds what the stack named, its time, its exit and its counts, and never a word of a message;
 * with `LANE_RECORD_DIR` unset nothing is written; a record that cannot be written never changes the
 * lane's exit.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { processEnvironment } from "../../../shared/environment/process.ts";
import {
  laneOfScript,
  laneRecordOf,
  readLaneDatabase,
  readServerLogRaw,
} from "../lane-record.ts";

const helper = resolve(import.meta.dirname, "../lane-record.ts");
const localPostgres = resolve(import.meta.dirname, "../../local-postgres.ts");
const work = mkdtempSync(
  join(processEnvironment().LOCAL_STATE_DIR ?? tmpdir(), "lane-record-")
);
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

const escape = String.fromCharCode(27);
const secretWords = "Ring Priya on +61 400 000 000 about the lease";
const serverLog = [
  `${escape}[36mchannel:${escape}[0m kind=telegram`,
  `  ├─ tools: [{"name":"make_document","outcome":"completed"},{"name":"${secretWords}","outcome":"completed"}]`,
  `  ├─ text: ${secretWords}`,
  `[eve:schedule.dispatch] ran "eve.schedule.${Buffer.from("schedules/monitors.ts").toString("base64")}"`,
  `[eve:schedule.dispatch] Schedules are disabled; skipping "eve.schedule.${Buffer.from("schedules/precall.ts").toString("base64")}"`,
].join("\n");

const spans = JSON.stringify({
  tools: ["start_task", "finish_task"],
  channels: ["task-run", secretWords],
  schedules: ["live-sweep"],
  spans: 41,
});
const scheduleRuns = JSON.stringify({ schedules: ["money"], runs: 1 });

/** A stand-in for the lane's own `psql`: the spans and the heartbeats, as the real one prints them. */
function fakeBin() {
  const bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "spans.json"), spans);
  writeFileSync(join(bin, "runs.json"), scheduleRuns);
  writeFileSync(
    join(bin, "psql"),
    [
      "#!/bin/sh",
      'case "$3" in',
      `  *telemetry_spans*tool_name*) cat "${join(bin, "spans.json")}" ;;`,
      `  *schedule_runs*) cat "${join(bin, "runs.json")}" ;;`,
      "  *) exit 1 ;;",
      "esac",
      "",
    ].join("\n")
  );
  chmodSync(join(bin, "psql"), 0o755);
  // The lane's own Postgres tools, as `scripts/local-postgres.ts` calls them: already running.
  for (const tool of ["pg_ctl", "createdb", "initdb"]) {
    writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, tool), 0o755);
  }
  return bin;
}

/** A lane script named as lanes are, that keeps its log in scratch and deletes it on the way out. */
function fixtureLane(exitCode: number) {
  const folder = mkdtempSync(join(work, "lane-"));
  const scratch = join(folder, "scratch");
  const script = join(folder, "e2e-fixture.ts");
  writeFileSync(
    script,
    [
      `import { mkdirSync, rmSync, writeFileSync } from "node:fs";`,
      `import { join } from "node:path";`,
      `import { laneTally } from ${JSON.stringify(helper)};`,
      `import { startLocalPostgres } from ${JSON.stringify(localPostgres)};`,
      `const scratch = ${JSON.stringify(scratch)};`,
      `mkdirSync(join(scratch, "pg"), { recursive: true });`,
      `writeFileSync(join(scratch, "pg", "PG_VERSION"), "17");`,
      `writeFileSync(join(scratch, "server.log"), ${JSON.stringify(serverLog)});`,
      // As a lane ends: its database stopped through the shared helper, then its scratch removed.
      `const postgres = startLocalPostgres({ dataDirectory: join(scratch, "pg"), port: 64999, environment: { ...process.env, LOCAL_PG_BIN: ${JSON.stringify(fakeBin())} } });`,
      `postgres.stop();`,
      `rmSync(scratch, { recursive: true, force: true });`,
      `laneTally(3, 4);`,
      `process.exitCode = ${String(exitCode)};`,
      "",
    ].join("\n")
  );
  return script;
}

function run(script: string, recordDir: string | undefined) {
  const environment = { ...processEnvironment() };
  delete environment.LANE_RECORD_DIR;
  if (recordDir !== undefined) environment.LANE_RECORD_DIR = recordDir;
  return spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", script],
    { encoding: "utf8", env: environment, timeout: 30_000 }
  );
}

describe("a lane's record on a fixture stack (AFG48)", () => {
  it("holds what its log and database named, its time, its exit and its counts, after the scratch is gone", () => {
    const records = join(work, "records-fail");
    const ran = run(fixtureLane(1), records);
    expect(ran.status).toBe(1);
    const files = readdirSync(records);
    expect(files).toHaveLength(1);
    const text = readFileSync(join(records, files[0] ?? ""), "utf8");
    const record: unknown = JSON.parse(text);
    expect(record).toMatchObject({
      version: 1,
      lane: "fixture",
      surfaces: [
        "channel:task-run",
        "channel:telegram",
        "schedule:live-sweep",
        "schedule:money",
        "schedule:monitors",
        "tool:finish_task",
        "tool:make_document",
        "tool:start_task",
      ],
      turns: 1,
      spans: 41,
      scheduleRuns: 1,
      read: ["server-log", "database"],
      unrecorded: ["route", "page", "job", "ctl"],
      passed: false,
      exitCode: 1,
      scenarios: { passed: 3, total: 4 },
    });
    expect(text).not.toContain("Priya");
    expect(text).not.toContain("400 000");
    expect(text).not.toContain("precall");
  });

  it("says a pass, and writes nothing at all with LANE_RECORD_DIR unset", () => {
    const records = join(work, "records-pass");
    expect(run(fixtureLane(0), records).status).toBe(0);
    expect(
      readdirSync(records).map((name) => name.startsWith("fixture-"))
    ).toEqual([true]);
    const unset = join(work, "records-unset");
    expect(run(fixtureLane(0), undefined).status).toBe(0);
    expect(existsSync(unset)).toBe(false);
  });

  it("never changes the lane's exit when the record cannot be written", () => {
    const blocked = join(work, "a-file");
    writeFileSync(blocked, "not a folder");
    expect(run(fixtureLane(0), join(blocked, "records")).status).toBe(0);
    expect(run(fixtureLane(1), join(blocked, "records")).status).toBe(1);
  });
});

describe("the record's reads", () => {
  it("keeps ids only from a server log, and a schedule only where it ran", () => {
    const read = readServerLogRaw(serverLog);
    expect([...read.tools]).toEqual(["make_document"]);
    expect([...read.channels]).toEqual(["telegram"]);
    expect([...read.schedules]).toEqual(["monitors"]);
    expect(read.turns).toBe(1);
  });

  it("reads a database's spans and heartbeats, and a table that is not there as none", () => {
    expect(
      readLaneDatabase((sql) =>
        sql.includes("telemetry_spans") ? spans : undefined
      )
    ).toEqual({
      tools: ["start_task", "finish_task"],
      channels: ["task-run"],
      schedules: ["live-sweep"],
      spans: 41,
      scheduleRuns: 0,
    });
    expect(readLaneDatabase(() => undefined)).toEqual({
      tools: [],
      channels: [],
      schedules: [],
      spans: 0,
      scheduleRuns: 0,
    });
  });

  it("names the lane from its script, and nothing else", () => {
    expect(laneOfScript("/x/scripts/e2e-work-apps.ts")).toBe("work-apps");
    expect(laneOfScript("/x/.output/server/index.mjs")).toBeUndefined();
    expect(laneOfScript(undefined)).toBeUndefined();
  });

  it("counts a run's seconds from its start to its end", () => {
    const record = laneRecordOf({
      lane: "gate",
      pid: 1,
      startedMs: 0,
      endedMs: 61_250,
      exitCode: 0,
      logs: [],
      database: [],
      scenarios: null,
    });
    expect(record).toMatchObject({ seconds: 61.3, passed: true, read: [] });
  });
});
