/**
 * The lane map, read: which surfaces each real-stack lane exercises, kept by its own builder in
 * `scripts/lane-map.json` (`static` from the lane's source, `measured` from a whole-system run).
 * A missing or unreadable map places nothing, which makes every change wide.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const laneEntry = z.object({
  lane: z.string().min(1),
  surfaces: z.array(z.string().min(1)),
  source: z.enum(["static", "measured"]),
  at: z.string(),
});

export type LaneEntry = z.infer<typeof laneEntry>;

export function readLaneMap(path: string) {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { entries: [], problem: `no lane map at ${path}` };
  }
  try {
    const parsed = z.array(laneEntry).safeParse(JSON.parse(text));
    if (!parsed.success) {
      return {
        entries: [],
        problem: `the lane map at ${path} does not read: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      };
    }
    if (parsed.data.length === 0) {
      return { entries: [], problem: `the lane map at ${path} is empty` };
    }
    return { entries: parsed.data };
  } catch {
    return { entries: [], problem: `the lane map at ${path} is not JSON` };
  }
}

const normal = (id: string) => id.toLowerCase().replaceAll("-", "_");

/** Whether a surface the change reached is one a lane lists: exact, or by a `kind:*`/`prefix*`. */
export function surfaceMatches(reached: string, listed: string) {
  const a = normal(reached);
  const b = normal(listed);
  if (a === b) {
    return true;
  }
  if (b.endsWith("*")) {
    return a.startsWith(b.slice(0, -1));
  }
  if (a.endsWith(":*")) {
    return b.startsWith(a.slice(0, -1));
  }
  return false;
}

/** The lanes that list a surface. */
export function lanesFor(reached: string, entries: readonly LaneEntry[]) {
  return entries
    .filter((entry) =>
      entry.surfaces.some((listed) => surfaceMatches(reached, listed))
    )
    .map((entry) => entry.lane);
}

const evidence = z.object({
  lanes: z.array(
    z.object({ lane: z.string().min(1), files: z.array(z.string().min(1)) })
  ),
});

/** A file's text, or nothing when it is gone: a harness file the map names but the tree lost. */
function readOrEmpty(path: string) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** A repo file named by its path inside a harness file or a package script: a child it starts. */
const namedPath =
  /(?:^|[\s"'`(=])(?:\.\/)?((?:scripts|tests|shared|evals|agent|core|compose|config|db|adapters)\/[\w./-]+\.(?:ts|mts|mjs|js|cjs))\b/gu;

/**
 * A package script a harness file runs by name (`spawnSync("pnpm", ["db:migrate"])`, with or
 * without `-s`): the files its line names are the lane's too.
 */
const scriptRun =
  /["'`]pnpm["'`]\s*,\s*\[\s*(?:["'`]-s["'`]\s*,\s*)?["'`]([\w:.-]+)["'`]/gu;

/**
 * Each lane's own harness, by file (AFG31): the files the lane map's builder read as the lane's
 * (`scripts/lib/lane-map/evidence.json`: its script, the fakes and helpers it imports, the child
 * scripts it starts), every repo file its `test:e2e-<lane>` package script names (the gate-lock
 * wrapper), every repo file named by path inside any of those (`--import ./x.ts`, a spawned
 * script), and every repo file named by a package script one of them runs by name (e2e-status's
 * `pnpm db:migrate` reads `db/drizzle.config.ts`, and through it `db/env/migration.ts`; GTM52). A
 * missing or unreadable list is a problem, which makes the change wide.
 */
export function readLaneHarness(
  root: string,
  scripts: Readonly<Record<string, string>>,
  path = join(root, "scripts/lib/lane-map/evidence.json")
) {
  const files = new Map<string, string[]>();
  const add = (file: string, lane: string) => {
    const lanes = files.get(file) ?? [];
    if (!lanes.includes(lane)) {
      files.set(file, [...lanes, lane]);
    }
  };
  const named = (text: string) =>
    [...text.matchAll(namedPath)]
      .map((match) => match[1] ?? "")
      .filter((file) => existsSync(join(root, file)));
  let read: z.infer<typeof evidence>;
  try {
    const parsed = evidence.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (!parsed.success || parsed.data.lanes.length === 0) {
      return {
        files,
        problem: `the lane harness list at ${path} does not read`,
      };
    }
    read = parsed.data;
  } catch {
    return { files, problem: `no lane harness list at ${path}` };
  }
  for (const [name, line] of Object.entries(scripts)) {
    const lane = /^test:e2e-([a-z0-9-]+)$/u.exec(name)?.[1];
    if (lane === undefined) {
      continue;
    }
    for (const file of named(line)) {
      add(file, lane);
    }
  }
  for (const { lane, files: own } of read.lanes) {
    for (const file of own) {
      add(file, lane);
      const text = readOrEmpty(join(root, file));
      for (const child of named(text)) {
        add(child, lane);
      }
      for (const [, name = ""] of text.matchAll(scriptRun)) {
        for (const child of named(scripts[name] ?? "")) {
          add(child, lane);
        }
      }
    }
  }
  return { files };
}
