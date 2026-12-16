/**
 * BW21's census: no tool of a subagent can write a span outside its call's trace. A job's
 * worker, its browser and its code agent run their tools in eve's durable steps, where no trace is
 * entered unless the tool's own definition enters it, and `traceSpan` drops what has none. Every
 * tool file under `agent/subagents/**` is one of these, followed through a re-export to the module
 * that defines it:
 *
 * - defined through the registry (`registeredTool`, the browser worker's own, `rawDefineTool`),
 *   whose wrapper enters the call's trace (`agent/lib/registry/define.ts`, `inItsTrace`);
 * - eve's `defineTool` with its `execute` inside `inCallTrace`;
 * - switched off (`disableTool()`), or eve's own tool re-exported as it is, which writes none;
 * - a workflow tool (`defineWorkflowTool`), whose body is a durable workflow: none of its own files
 *   writes a span (a point needs no trace, and keeps its labels), which this holds too.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

const toolFiles = treeFiles("agent/subagents").filter((file) =>
  /\/tools\/[^/]+\.ts$/u.test(file)
);

/** Where a re-export's module is, for `@agent/...` and relative paths. */
function resolved(from: string, specifier: string) {
  const base = specifier.startsWith("@agent/")
    ? join("agent", specifier.slice("@agent/".length))
    : resolve(dirname(from), specifier);
  const file = `${base}.ts`;
  return existsSync(file) ? file : undefined;
}

type Kind =
  | "registry"
  | "traced"
  | "untraced"
  | "off"
  | "eve"
  | "workflow"
  | "unknown";

function kindOf(file: string, seen = new Set<string>()): Kind {
  if (seen.has(file)) return "unknown";
  seen.add(file);
  const source = readFileSync(file, "utf8");
  const reexport =
    /export\s*\{\s*(?:default|\w+\s+as\s+default)\s*\}\s*from\s*["']([^"']+)["']/u.exec(
      source
    );
  if (reexport?.[1] !== undefined) {
    if (reexport[1].startsWith("eve/")) return "eve";
    const next = resolved(file, reexport[1]);
    return next === undefined ? "unknown" : kindOf(next, seen);
  }
  if (/export default disableTool\(\);/u.test(source)) return "off";
  if (/\b(?:registeredTool|rawDefineTool)\s*(?:<[^>]*>)?\(/u.test(source)) {
    return "registry";
  }
  if (/\bdefineWorkflowTool\(/u.test(source)) return "workflow";
  if (/\bdefineTool\s*(?:<[^>]*>)?\(/u.test(source)) {
    return /\binCallTrace\(/u.test(source) ? "traced" : "untraced";
  }
  return "unknown";
}

describe("every subagent tool writes its spans on its call's trace (BW21)", () => {
  it("finds the tools", () => {
    expect(toolFiles.length).toBeGreaterThanOrEqual(40);
  });

  it("is defined only in a way that enters the trace, or writes none", () => {
    const outside = toolFiles
      .map((file) => ({ file, kind: kindOf(file) }))
      .filter(({ kind }) => kind === "untraced" || kind === "unknown");
    expect(outside).toEqual([]);
  });

  it("leaves no workflow tool writing a span of its own", () => {
    const workflows = toolFiles.filter((file) => kindOf(file) === "workflow");
    expect(workflows.length).toBeGreaterThan(0);
    const spanning = workflows.filter((file) =>
      /\b(?:traceSpan|during)\(/u.test(readFileSync(file, "utf8"))
    );
    expect(spanning).toEqual([]);
  });

  it("has the registry's wrapper enter the trace for every definition it makes", () => {
    const define = readFileSync("agent/lib/registry/define.ts", "utf8");
    // `wordedTool` (so `registeredTool` and the browser worker's) and `rawDefineTool` alike.
    expect(define.match(/execute: inItsTrace\(/gu)).toHaveLength(2);
    expect(define).toMatch(
      /inCallTrace\(context, \(\) => execute\(input, context\)\)/u
    );
  });
});
