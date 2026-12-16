/**
 * The measured lane map (AFG43): after a lane's run, what its own stack recorded it really did,
 * read from that lane's own records and nothing else.
 * - `server.log`, the lane's server's own log, kept in the lane's scratch folder: each turn's
 *   `tools: [{"name":...}]` (every tool the turn ran), its `channel: kind=<id>`, and a schedule's
 *   `eve.schedule.<id>` where it ran (never one the process skipped).
 * - Optionally its finished spans (`telemetry_spans`, read from the lane's own database as JSON
 *   lines of `{ name, attributes }`): `tool.execute` and `subagent.run` by `tool_name`, and any
 *   span's `schedule_id`.
 * - Since AFG48, the records each lane writes on its way out (`scripts/lib/lane-record.ts`, into
 *   the folder the gate names in `LANE_RECORD_DIR`): the same reads, taken before the lane deletes
 *   its scratch, plus its database's spans and schedule heartbeats. They name what the stack named;
 *   this resolves them against the tree (`measureRecords`).
 * No record names a route, a page, a ctl command or a job set, so a measured entry speaks only for
 * the kinds it can see (`observedKinds`), and the comparison holds a static entry to those kinds alone.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  readServerLogRaw,
  scheduleToken,
  serverLogsIn,
} from "../lane-record.ts";
import type { LaneRecord, RawRead } from "../lane-record.ts";
import type { SurfaceKind } from "./types.ts";
import type { Universe } from "./universe.ts";

export const observedKinds: readonly SurfaceKind[] = [
  "tool",
  "channel",
  "schedule",
];

interface Measured {
  surfaces: string[];
  /** Names the records hold that the tree does not declare (a tool since renamed, say). */
  undeclared: string[];
  /** How many turns the log recorded, so an empty read is never taken for a quiet lane. */
  turns: number;
  sources: string[];
}

function isTool(name: string, universe: Universe) {
  return (
    universe.tools.has(name) ||
    universe.toolPrefixes.some(
      (prefix) => name.startsWith(prefix) && name.length > prefix.length
    )
  );
}

/** What the stack named, as the tree names it: a tool and its homes, a declared channel or schedule. */
function resolve(
  raw: Pick<RawRead, "tools" | "channels" | "schedules">,
  universe: Universe,
  found: Set<string>,
  undeclared: Set<string>
) {
  for (const name of raw.tools) {
    for (const home of universe.toolHomes.get(name) ?? []) found.add(home);
    if (isTool(name, universe)) found.add(`tool:${name}`);
    else undeclared.add(`tool:${name}`);
  }
  for (const kind of raw.channels) {
    if (universe.channels.has(kind)) found.add(`channel:${kind}`);
    else undeclared.add(`channel:${kind}`);
  }
  for (const id of raw.schedules) {
    if (universe.schedules.has(id)) found.add(`schedule:${id}`);
    else undeclared.add(`schedule:${id}`);
  }
}

/** What one server log says ran. */
export function readServerLog(text: string, universe: Universe) {
  const raw = readServerLogRaw(text);
  const found = new Set<string>();
  const undeclared = new Set<string>();
  resolve(raw, universe, found, undeclared);
  // A schedule the tree does not declare is not a surface; the log names many timers of eve's own.
  for (const name of undeclared) {
    if (name.startsWith("schedule:")) undeclared.delete(name);
  }
  return { found, undeclared, turns: raw.turns };
}

const spanSchema = z.looseObject({
  name: z.string(),
  attributes: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});

/** One finished span of a JSON-lines dump, or nothing where the line is not one. */
function spanOf(line: string) {
  try {
    const parsed = spanSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** What a lane's finished spans say ran, from JSON lines of `{ name, attributes }`. */
function readSpans(text: string, universe: Universe) {
  const raw = {
    tools: new Set<string>(),
    channels: new Set<string>(),
    schedules: new Set<string>(),
  };
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const span = spanOf(line);
    if (span === undefined) continue;
    const attributes = span.attributes ?? {};
    const tool = z.string().safeParse(attributes.tool_name);
    if (
      (span.name === "tool.execute" || span.name === "subagent.run") &&
      tool.success
    ) {
      raw.tools.add(tool.data);
    }
    const schedule = z.string().safeParse(attributes.schedule_id);
    if (schedule.success) {
      const id = scheduleToken(schedule.data);
      if (id !== undefined) raw.schedules.add(id);
    }
  }
  const found = new Set<string>();
  const undeclared = new Set<string>();
  resolve(raw, universe, found, undeclared);
  return { found, undeclared };
}

/** One lane's measured surfaces, from its state folders and, if given, its spans. */
export function measureLane(
  folders: string[],
  universe: Universe,
  spansFile?: string
): Measured {
  const surfaces = new Set<string>();
  const undeclared = new Set<string>();
  const sources: string[] = [];
  let turns = 0;
  for (const folder of folders) {
    for (const log of serverLogsIn(folder)) {
      const read = readServerLog(readFileSync(log, "utf8"), universe);
      for (const surface of read.found) surfaces.add(surface);
      for (const name of read.undeclared) undeclared.add(name);
      turns += read.turns;
      sources.push(log);
    }
  }
  if (spansFile !== undefined) {
    const read = readSpans(readFileSync(spansFile, "utf8"), universe);
    for (const surface of read.found) surfaces.add(surface);
    for (const name of read.undeclared) undeclared.add(name);
    sources.push(spansFile);
  }
  return {
    surfaces: [...surfaces].toSorted(),
    undeclared: [...undeclared].toSorted(),
    turns,
    sources,
  };
}

const recordSchema = z.looseObject({
  version: z.literal(1),
  lane: z.string(),
  surfaces: z.array(z.string()),
  turns: z.number(),
  spans: z.number(),
  seconds: z.number().nonnegative(),
  passed: z.boolean(),
  exitCode: z.number(),
  scenarios: z.object({ passed: z.number(), total: z.number() }).nullable(),
});

/** Every record in one lane run's folder (a lane and the lanes it starts each write their own). */
export function readRecords(folder: string) {
  const records: z.infer<typeof recordSchema>[] = [];
  const unreadable: string[] = [];
  const names = (() => {
    try {
      return readdirSync(folder).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
  })();
  for (const name of names.toSorted()) {
    try {
      const parsed = recordSchema.safeParse(
        JSON.parse(readFileSync(join(folder, name), "utf8"))
      );
      if (parsed.success) records.push(parsed.data);
      else unreadable.push(name);
    } catch {
      unreadable.push(name);
    }
  }
  return { records, unreadable };
}

/**
 * One lane run's measured surfaces from the records it wrote: each surface the stack named, as the
 * tree names it. `evidence` counts what the records held (turns logged, spans kept), so a run whose
 * records hold neither is never taken for a lane that touched nothing.
 */
export function measureRecords(
  records: readonly Pick<LaneRecord, "surfaces" | "turns" | "spans">[],
  universe: Universe
) {
  const raw = {
    tools: new Set<string>(),
    channels: new Set<string>(),
    schedules: new Set<string>(),
  };
  for (const record of records) {
    for (const surface of record.surfaces) {
      const at = surface.indexOf(":");
      const kind = surface.slice(0, at);
      const name = surface.slice(at + 1);
      if (kind === "tool") raw.tools.add(name);
      else if (kind === "channel") raw.channels.add(name);
      else if (kind === "schedule") raw.schedules.add(name);
    }
  }
  const found = new Set<string>();
  const undeclared = new Set<string>();
  resolve(raw, universe, found, undeclared);
  return {
    surfaces: [...found].toSorted(),
    undeclared: [...undeclared].toSorted(),
    turns: records.reduce((n, r) => n + r.turns, 0),
    spans: records.reduce((n, r) => n + r.spans, 0),
  };
}
