/**
 * Where a unit stands among the things a lane exercises (the lane map's surface ids): a tool, a
 * route or page under `app/`, a channel, a schedule, a job wired in `compose/`, a `ctl` command,
 * the site, the deploy, or a lane script itself. A file the framework loads into every turn
 * (the agent, its instructions, hooks, skills and memory) stands for every chat: `channel:*`.
 */
import { basename } from "node:path";

export interface Placed {
  /** Surface ids this unit stands for. Empty when it is plain library code. */
  readonly surfaces: readonly string[];
  /** A lane script reached directly: `scripts/e2e-<lane>.ts`. */
  readonly lane?: string;
  /** A unit no lane map can place: reaching it makes the change wide. */
  readonly wide?: string;
}

/** A pattern's first group, which every pattern here has. */
const group = (match: RegExpExecArray) => match[1] ?? "";

/** A job set wired in the composition root: `ledgerJobs`, never the factory that makes it. */
const jobName = /^(?!create)[a-z][A-Za-z0-9_]*Jobs?$/u;

const routeFiles =
  /^app\/(?:.*\/)?(?:route|page|layout|template|loading|error|not-found|default)\.tsx?$/u;
// Every file the framework loads by folder into every turn, none of them imported by name: eve's
// instrumentation and extensions folders too (AFG33).
const frameworkLoaded =
  /^agent\/(?:agent\.ts|instructions\.ts|sandbox\.ts|(?:instructions|hooks|skills|memory|connections|instrumentation|extensions|sandbox)\/)/u;

/** A Next path pattern from an `app/` file: groups `(x)` dropped, `[param]` kept. */
function routePattern(path: string) {
  const parts = path
    .replace(/^app\//u, "")
    .split("/")
    .slice(0, -1)
    .filter((part) => !/^\(.*\)$/u.test(part));
  return `/${parts.join("/")}`;
}

/** The tools a stretch of a tool file registers, by their registry ids: `tool/check-bill`. */
function registeredTools(text: string) {
  return [...text.matchAll(/["'`]tool\/([a-z0-9-]+)["'`]/gu)].map(
    (match) => `tool:${(match[1] ?? "").replaceAll("-", "_")}`
  );
}

/**
 * The surfaces of a unit, by its file and, for a tool file, the registry ids it names (`text` is
 * the unit's own source text, or the file's for a file-level placing).
 */
export function placeUnit(path: string, key: string, text: string): Placed {
  const tool = /^agent\/tools\/([^/]+)\.tsx?$/u.exec(path);
  if (tool !== null) {
    return { surfaces: [`tool:${group(tool)}`, ...registeredTools(text)] };
  }
  const subagent = /^agent\/subagents\/([^/]+)\//u.exec(path);
  if (subagent !== null) {
    return { surfaces: [`tool:${group(subagent)}`, ...registeredTools(text)] };
  }
  const channel = /^agent\/channels\/([^/]+)\.tsx?$/u.exec(path);
  if (channel !== null) {
    return { surfaces: [`channel:${group(channel)}`] };
  }
  const schedule = /^agent\/schedules\/([^/]+)\.tsx?$/u.exec(path);
  if (schedule !== null) {
    return { surfaces: [`schedule:${group(schedule)}`] };
  }
  if (frameworkLoaded.test(path)) {
    return { surfaces: ["channel:*"] };
  }
  if (routeFiles.test(path)) {
    return { surfaces: [`route:${routePattern(path)}`] };
  }
  if (/^compose\/[^/]+\.ts$/u.test(path) && jobName.test(key)) {
    return { surfaces: [`job:${key}`] };
  }
  const ctl = /^scripts\/ctl\/([^/]+)\.ts$/u.exec(path);
  if (ctl !== null) {
    return { surfaces: [`ctl:${group(ctl)}`] };
  }
  if (path === "scripts/ctl.ts") {
    return { surfaces: ["ctl:*"] };
  }
  const lane = /^scripts\/e2e-([a-z0-9-]+)\.ts$/u.exec(path);
  if (lane !== null) {
    return { surfaces: [], lane: group(lane) };
  }
  if (path.startsWith("site/")) {
    return { surfaces: [sitePage(path)] };
  }
  if (path === "proxy.ts" || path === "instrumentation.ts") {
    // Run before every route, or at the web server's start.
    return { surfaces: ["route:*"] };
  }
  return { surfaces: [] };
}

/** A site file's page: `site/src/index.html` is `/`, any other site file every page. */
export function sitePage(path: string) {
  const page = /^site\/src\/([^/]+)\.html$/u.exec(path);
  if (page === null) {
    return "page:*";
  }
  return page[1] === "index" ? "page:/" : `page:/${group(page)}`;
}

/** Every surface the tree has, by kind, which the share that makes a change wide is taken of. */
export function surfaceCensus(
  paths: readonly string[],
  texts: (path: string) => string
) {
  const all = new Set<string>();
  for (const path of paths) {
    if (/^agent\/tools\/[^/]+\.tsx?$/u.test(path)) {
      all.add(`tool:${basename(path).replace(/\.tsx?$/u, "")}`);
    }
    const subagent = /^agent\/subagents\/([^/]+)\//u.exec(path);
    if (subagent !== null) {
      all.add(`tool:${group(subagent)}`);
    }
    for (const kind of ["channels", "schedules"] as const) {
      const match = new RegExp(`^agent/${kind}/([^/]+)\\.tsx?$`, "u").exec(
        path
      );
      if (match !== null) {
        all.add(
          `${kind === "channels" ? "channel" : "schedule"}:${group(match)}`
        );
      }
    }
    if (routeFiles.test(path)) {
      all.add(`route:${routePattern(path)}`);
    }
    const ctl = /^scripts\/ctl\/([^/]+)\.ts$/u.exec(path);
    if (ctl !== null) {
      all.add(`ctl:${group(ctl)}`);
    }
    if (/^compose\/[^/]+\.ts$/u.test(path)) {
      for (const match of texts(path).matchAll(
        /^export const ([a-z][A-Za-z0-9_]*Jobs?)\b/gmu
      )) {
        all.add(`job:${group(match)}`);
      }
    }
  }
  return all;
}
