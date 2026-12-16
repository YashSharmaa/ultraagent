/**
 * Every lane leaves a record (AFG48). A real-stack lane (`scripts/e2e-<lane>.ts`) deletes its scratch
 * folder, its server's log and its database on a pass, so a whole-system run used to teach the lane
 * map nothing. With `LANE_RECORD_DIR` set (the release gate sets it for each lane it runs), this
 * reads what the lane's own stack recorded before any of it is gone, and writes one small JSON record
 * into that folder as the lane's process exits, pass or fail. With it unset, it does nothing.
 *
 * - Its database is read by `scripts/local-postgres.ts` as the lane stops it (`noteLaneDatabase`),
 *   the one way out every lane with a database shares: the finished spans (`telemetry_spans`:
 *   `tool.execute` and `subagent.run` by `tool_name`, a span's `channel` and `schedule_id`) and the
 *   schedules' heartbeats (`schedule_runs`).
 * - Its server's log is read from the folder that holds the database (each `server*.log`), once as the
 *   database stops and again as the process exits, for a lane that writes its log after the stop.
 * - Its scenario counts are what the lane hands `laneTally` beside its own tally line.
 *
 * What the stack keeps no record of, the record says so (`unrecorded`): no record names a route or a
 * page requested, a ctl command or which job set ran. A record holds surface ids, counts and times
 * only: never a message's words, a name, an address, a number or a key. Names are kept only when
 * they read as ids. Nothing here can fail or pass a lane: every read and the write are caught, and
 * the exit code is never touched.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { processEnvironment } from "../../shared/environment/process.ts";

/** The environment variable naming the folder records go to. */
const laneRecordDirName = "LANE_RECORD_DIR";

/** The surface kinds no record of the stack names, so a measured entry never speaks for them. */
const unrecordedKinds = ["route", "page", "job", "ctl"] as const;

const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
/** A name kept from a record: an id, never words. */
const idLike = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/u;
const scheduleIdLike = /^[a-z][a-z0-9-]{0,63}$/u;

/** What one server log says ran, as the stack named it (tools, channels, schedules), and its turns. */
export interface RawRead {
  tools: Set<string>;
  channels: Set<string>;
  schedules: Set<string>;
  turns: number;
}

function emptyRead(): RawRead {
  return {
    tools: new Set(),
    channels: new Set(),
    schedules: new Set(),
    turns: 0,
  };
}

/** A schedule's id from the token eve logs (`eve.schedule.<id>`, or its file's path in base64). */
export function scheduleToken(token: string): string | undefined {
  const named = /schedules\/([a-z][a-z0-9-]*)\.ts/u.exec(
    Buffer.from(token, "base64").toString("latin1")
  )?.[1];
  if (named !== undefined) return named;
  return scheduleIdLike.test(token) ? token : undefined;
}

const toolListSchema = z.array(z.looseObject({ name: z.string() }));

/** The tools of one turn's `tools: [...]`, or none where it does not parse. */
function toolNamesIn(json: string): string[] {
  try {
    const parsed = toolListSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data.map((entry) => entry.name) : [];
  } catch {
    return [];
  }
}

/**
 * One server log, read the way the lane map's recorder reads it (AFG44): each turn's
 * `tools: [{"name":...}]`, its `channel: kind=<id>`, and a schedule's `eve.schedule.<id>` where it
 * ran (a line that says it skipped or is disabled is not a run).
 */
export function readServerLogRaw(text: string): RawRead {
  const read = emptyRead();
  for (const raw of text.split("\n")) {
    const line = raw.replace(ansi, "");
    const tools = /\btools:\s*(\[.*\])\s*$/u.exec(line)?.[1];
    if (tools !== undefined) {
      read.turns += 1;
      for (const name of toolNamesIn(tools)) {
        if (idLike.test(name)) read.tools.add(name);
      }
    }
    const kind = /\bchannel:\s*kind=([a-z0-9-]+)/u.exec(line)?.[1];
    if (kind !== undefined) read.channels.add(kind);
    if (/skipping|disabled/iu.test(line)) continue;
    for (const match of line.matchAll(
      /\beve\.schedule\.([A-Za-z0-9+/=_-]+)/gu
    )) {
      const schedule = scheduleToken(match[1] ?? "");
      if (schedule !== undefined) read.schedules.add(schedule);
    }
  }
  return read;
}

/** Every `server*.log` under a lane's scratch folder (a lane may start more than one server). */
export function serverLogsIn(folder: string): string[] {
  const logs: string[] = [];
  const visit = (at: string, depth: number) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (name === "pg" || name === "node_modules" || name === "blob") continue;
      const stat = statSync(path);
      if (stat.isDirectory() && depth < 4) visit(path, depth + 1);
      else if (stat.isFile() && /^server.*\.log$/u.test(name)) logs.push(path);
    }
  };
  if (existsSync(folder)) visit(folder, 0);
  return logs.toSorted();
}

/** What a lane's database says ran: its finished spans and its schedules' heartbeats. */
export interface DatabaseRead {
  tools: string[];
  channels: string[];
  schedules: string[];
  spans: number;
  scheduleRuns: number;
}

/** Runs one query and gives its single text value, or nothing (a table this stack has not made). */
export type LaneQuery = (sql: string) => string | undefined;

const spansQuery = `select json_build_object(
  'tools', (select json_agg(distinct attributes->>'tool_name') from telemetry_spans where name in ('tool.execute', 'subagent.run') and attributes ? 'tool_name'),
  'channels', (select json_agg(distinct attributes->>'channel') from telemetry_spans where attributes ? 'channel'),
  'schedules', (select json_agg(distinct attributes->>'schedule_id') from telemetry_spans where attributes ? 'schedule_id'),
  'spans', (select count(*) from telemetry_spans))::text`;
const scheduleRunsQuery = `select json_build_object(
  'schedules', (select json_agg(name) from schedule_runs),
  'runs', (select count(*) from schedule_runs))::text`;

/** A list `json_agg` gives: null over no rows, and only text kept. */
const names = z
  .array(z.unknown())
  .nullable()
  .catch(null)
  .transform((list) =>
    (list ?? []).flatMap((one) => {
      const name = z.string().safeParse(one);
      return name.success ? [name.data] : [];
    })
  );
const count = z.number().catch(0);
const spansSchema = z.object({
  tools: names,
  channels: names,
  schedules: names,
  spans: count,
});
const runsSchema = z.object({ schedules: names, runs: count });

/** One query's JSON, parsed by its schema; a query that failed, or printed something else, as none. */
function parsedOf<T extends z.ZodType>(schema: T, text: string | undefined) {
  try {
    const trimmed = text?.trim() ?? "";
    return schema.parse(JSON.parse(trimmed === "" ? "{}" : trimmed));
  } catch {
    return schema.parse({});
  }
}

/** What one lane database holds of what ran, through `query`. A query that fails reads as none. */
export function readLaneDatabase(query: LaneQuery): DatabaseRead {
  const spans = parsedOf(spansSchema, query(spansQuery));
  const runs = parsedOf(runsSchema, query(scheduleRunsQuery));
  const schedules = [
    ...spans.schedules
      .filter((token) => idLike.test(token))
      .flatMap((token) => scheduleToken(token) ?? []),
    ...runs.schedules.filter((name) => scheduleIdLike.test(name)),
  ];
  return {
    tools: spans.tools.filter((name) => idLike.test(name)),
    channels: spans.channels.filter((name) => /^[a-z0-9-]{1,40}$/u.test(name)),
    schedules: [...new Set(schedules)],
    spans: spans.spans,
    scheduleRuns: runs.runs,
  };
}

/** A query through the lane's own Postgres tools, on its own loopback database. */
function psqlQuery(bin: string, url: string): LaneQuery {
  return (sql) => {
    const run = spawnSync(join(bin, "psql"), [url, "-Atqc", sql], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    });
    return run.status === 0 ? run.stdout : undefined;
  };
}

/** One lane's record, as written. */
export interface LaneRecord {
  version: 1;
  lane: string;
  pid: number;
  /** As the stack named them: `tool:<name>`, `channel:<id>`, `schedule:<id>`. */
  surfaces: string[];
  /** How much the records held, so an empty read is never taken for a quiet lane. */
  turns: number;
  spans: number;
  scheduleRuns: number;
  /** Which records were read: its server logs, its database. */
  read: ("server-log" | "database")[];
  unrecorded: string[];
  started: string;
  ended: string;
  seconds: number;
  passed: boolean;
  exitCode: number;
  /** What the lane counted, or null where it keeps no count (a run that stops at its first failure). */
  scenarios: { passed: number; total: number } | null;
}

/** What has been read so far in this process. */
interface Collected {
  logs: Map<string, RawRead>;
  folders: Set<string>;
  database: DatabaseRead[];
  scenarios: { passed: number; total: number } | null;
}

/** The record from what was read, at the process's end. */
export function laneRecordOf(input: {
  lane: string;
  pid: number;
  startedMs: number;
  endedMs: number;
  exitCode: number;
  logs: Iterable<RawRead>;
  database: readonly DatabaseRead[];
  scenarios: { passed: number; total: number } | null;
}): LaneRecord {
  const surfaces = new Set<string>();
  let turns = 0;
  let logCount = 0;
  for (const log of input.logs) {
    logCount += 1;
    turns += log.turns;
    for (const tool of log.tools) surfaces.add(`tool:${tool}`);
    for (const channel of log.channels) surfaces.add(`channel:${channel}`);
    for (const schedule of log.schedules) surfaces.add(`schedule:${schedule}`);
  }
  for (const db of input.database) {
    for (const tool of db.tools) surfaces.add(`tool:${tool}`);
    for (const channel of db.channels) surfaces.add(`channel:${channel}`);
    for (const schedule of db.schedules) surfaces.add(`schedule:${schedule}`);
  }
  const read: LaneRecord["read"] = [];
  if (logCount > 0) read.push("server-log");
  if (input.database.length > 0) read.push("database");
  return {
    version: 1,
    lane: input.lane,
    pid: input.pid,
    surfaces: [...surfaces].toSorted(),
    turns,
    spans: input.database.reduce((n, db) => n + db.spans, 0),
    scheduleRuns: input.database.reduce((n, db) => n + db.scheduleRuns, 0),
    read,
    unrecorded: [...unrecordedKinds],
    started: new Date(input.startedMs).toISOString(),
    ended: new Date(input.endedMs).toISOString(),
    seconds: Math.round((input.endedMs - input.startedMs) / 100) / 10,
    passed: input.exitCode === 0,
    exitCode: input.exitCode,
    scenarios: input.scenarios,
  };
}

/** The lane a process runs, from its script's name (`scripts/e2e-<lane>.ts`), or none. */
export function laneOfScript(script: string | undefined) {
  return /^e2e-([a-z][a-z0-9-]*)\.[cm]?[jt]s$/u.exec(
    basename(script ?? "")
  )?.[1];
}

function readLogs(collected: Collected, folder: string) {
  for (const log of serverLogsIn(folder)) {
    try {
      collected.logs.set(log, readServerLogRaw(readFileSync(log, "utf8")));
    } catch {
      // A log that cannot be read is not read; what was read of it before stays.
    }
  }
}

/** This process's recorder: present only with `LANE_RECORD_DIR` set in a lane's own process. */
function recorderOf(dir: string | undefined, lane: string | undefined) {
  if (dir === undefined || dir === "" || lane === undefined) return undefined;
  const collected: Collected = {
    logs: new Map(),
    folders: new Set(),
    database: [],
    scenarios: null,
  };
  process.once("exit", (code) => {
    try {
      for (const folder of collected.folders) readLogs(collected, folder);
      const record = laneRecordOf({
        lane,
        pid: process.pid,
        startedMs: performance.timeOrigin,
        endedMs: Date.now(),
        exitCode: code,
        logs: collected.logs.values(),
        database: collected.database,
        scenarios: collected.scenarios,
      });
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${lane}-${String(process.pid)}.json`),
        `${JSON.stringify(record, null, 2)}\n`
      );
    } catch {
      // A record that cannot be written is not written: it never fails or passes a lane.
    }
  });
  return collected;
}

const recorder = recorderOf(
  processEnvironment()[laneRecordDirName],
  laneOfScript(process.argv[1])
);

/**
 * Read a lane's database and the logs beside it, before the lane stops it. `scripts/local-postgres.ts`
 * calls this from `stop()`, so every lane with a database is read on its way out.
 */
export function noteLaneDatabase(input: {
  url: string;
  dataDirectory: string;
  bin: string;
}) {
  if (recorder === undefined) return;
  try {
    const folder = dirname(input.dataDirectory);
    recorder.folders.add(folder);
    readLogs(recorder, folder);
    recorder.database.push(readLaneDatabase(psqlQuery(input.bin, input.url)));
  } catch {
    // What could not be read is not recorded.
  }
}

/**
 * The lane's own count, handed beside the tally line it prints. A lane that keeps no count (a run
 * that stops at its first failure) calls it with none, so every lane makes the same call.
 */
export function laneTally(passed?: number, total?: number) {
  if (recorder === undefined) return;
  if (
    passed === undefined ||
    total === undefined ||
    !Number.isFinite(passed) ||
    !Number.isFinite(total)
  ) {
    return;
  }
  recorder.scenarios = { passed, total };
}
