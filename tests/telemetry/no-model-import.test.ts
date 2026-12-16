/**
 * Usage rows, rollups and KPIs never train, fit, evaluate or prompt any model, and never go to a
 * vendor (observability plan 3.13, OV25). So nothing that reads or folds them may import a model
 * port, a model SDK or a model adapter: there is no "explain this chart" through a vendor.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

/** What reads the person-level counts and the aggregates (3.13), and the jobs that fold them. */
const guarded = [
  "compose/observability.ts",
  "compose/resources.ts",
  "core/telemetry/kpis.ts",
  "core/telemetry/economics.ts",
  "core/telemetry/rollup.ts",
  "core/telemetry/histogram.ts",
  "db/services/rollups.ts",
  "db/services/kpi-fold.ts",
  "db/services/resources.ts",
  "agent/schedules/telemetry-rollups.ts",
  "agent/schedules/usage-fold.ts",
];
const guardedFolders = ["db/services/observability", "app/ops"];

/** A model port, a model adapter, or a model SDK, by its import path. */
const modelImport =
  /^(?:@core\/ports\/llm(?:\/|$)|@core\/ports\/llm-route|@adapters\/llm\/|ai$|@ai-sdk\/|openai$|@anthropic-ai\/|eve\/models)/u;

function sourcesUnder(folder: string): string[] {
  const path = join(root, folder);
  if (!existsSync(path)) return [];
  return readdirSync(path).flatMap((name) => {
    const child = join(folder, name);
    if (statSync(join(root, child)).isDirectory()) return sourcesUnder(child);
    return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [child] : [];
  });
}

/**
 * What a file loads at run time. A type-only import compiles away and can call nothing, so a
 * closed list typed from a port (its finish reasons, say) is no way to a model.
 */
function importsOf(text: string) {
  const runtime = text.replaceAll(
    /import type\s*\{[^}]*\}\s*from\s*"[^"]+";?/gu,
    ""
  );
  return [...runtime.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/gu)].map(
    (match) => match[1] ?? ""
  );
}

describe("nothing that folds or reads usage imports a model", () => {
  const files = [
    ...guarded.filter((file) => existsSync(join(root, file))),
    ...guardedFolders.flatMap(sourcesUnder),
  ];

  it("reads every guarded file", () => {
    expect(files.length).toBeGreaterThan(guarded.length - 3);
  });

  it("imports no model port, adapter or SDK", () => {
    const offending = files.flatMap((file) =>
      importsOf(readFileSync(join(root, file), "utf8"))
        .filter((specifier) => modelImport.test(specifier))
        .map((specifier) => `${file}: ${specifier}`)
    );
    expect(offending).toEqual([]);
  });
});
