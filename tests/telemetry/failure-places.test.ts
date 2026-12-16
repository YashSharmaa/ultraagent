/**
 * `ops.failure` counts places from a closed list generated from the source (observability plan
 * 3.2, F9). This keeps the list and the source the same: a new `logFailure("...")` fails here
 * until its place is listed, a listed place nothing uses fails until it goes, and a caller that
 * builds its place at run time must be one that takes it from the list (typed `FailurePlace`).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  failureCodeOf,
  failureCodes,
  failurePlaces,
} from "@core/telemetry/failure-places";
import { isTelemetryCode } from "@core/telemetry/sanitize";
import { failurePlacesInSource } from "../../scripts/failure-places";

const root = process.cwd();
const roots = ["agent", "compose", "app", "db", "core"];

/**
 * Callers that build `where` at run time. Ours take it from the list by type; the rest count as
 * `other` until their owner does the same (each named in the round's hand-back).
 */
const runtimePlaces = new Map([
  ["agent/lib/monitors/brief.ts", "typed FailurePlace"],
  ["agent/lib/orchestration/sweep.ts", "typed FailurePlace"],
  ["agent/lib/orchestration/lead-readings.ts", "typed FailurePlace"],
  ["agent/lib/cards/deliver.ts", "typed FailurePlace"],
  [
    "agent/lib/audit/capture.ts",
    "counts as other until it takes a listed place",
  ],
  [
    "agent/lib/investors/intros.ts",
    "counts as other until it takes a listed place",
  ],
  [
    "agent/lib/messaging/groups.ts",
    "counts as other until it takes a listed place",
  ],
  [
    "agent/lib/orchestration/child-hooks.ts",
    "counts as other until it takes a listed place",
  ],
]);

function sources() {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "tests" || name.startsWith(".")) {
        continue;
      }
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name)) {
        files.push(path);
      }
    }
  };
  for (const folder of roots) walk(join(root, folder));
  return files.map((path) => ({
    path: relative(root, path),
    text: readFileSync(path, "utf8"),
  }));
}

function callers(files: ReturnType<typeof sources>) {
  const dynamic = new Set<string>();
  for (const { path, text } of files) {
    for (const match of text.matchAll(/logFailure\(\s*/gu)) {
      const before = text.slice(Math.max(0, match.index - 16), match.index);
      if (before.includes("function ")) continue;
      const rest = text.slice(match.index + match[0].length);
      const quoted = /^"([^"]*)"/u.exec(rest);
      if (quoted?.[1] === undefined) dynamic.add(path);
    }
  }
  return { dynamic };
}

describe("the closed list of failure places", () => {
  const files = sources();
  const { dynamic } = callers(files);
  // The same reader the generator uses, so the test and the script cannot disagree.
  const { added, removed } = failurePlacesInSource(root);

  it("holds every place a logFailure call names", () => {
    expect(
      added,
      "run node --experimental-strip-types scripts/failure-places.ts --write"
    ).toEqual([]);
  });

  it("holds nothing the source no longer names", () => {
    expect(
      removed,
      "run node --experimental-strip-types scripts/failure-places.ts --write"
    ).toEqual([]);
    expect(new Set(failurePlaces).size).toBe(failurePlaces.length);
  });

  it("knows every caller that builds its place at run time", () => {
    const unknown = [...dynamic].filter((path) => !runtimePlaces.has(path));
    expect(
      unknown,
      "take the place from failurePlaces (typed FailurePlace) and list the caller here"
    ).toEqual([]);
  });

  it("turns every place into a code, and anything else into other", () => {
    for (const code of failureCodes) expect(isTelemetryCode(code)).toBe(true);
    expect(failureCodeOf("task recovery")).toBe("task_recovery");
    expect(failureCodeOf("i told my doctor about it")).toBe("other");
    expect(failureCodeOf("")).toBe("other");
  });
});
