/**
 * Every declared name has an emitter (observability plan 3.2): "new features emit their own
 * metrics from day one". A span or a metric on the closed lists that nothing outside the tests
 * emits is either dead or waiting, and this fails until it is emitted or named below with why.
 *
 * Evidence of an emitter is the quoted name in production source, outside the files that only
 * declare, list or read names (the port, the rollups, the readers, the alert rules).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { metricNames, spanNames } from "@core/ports/telemetry";

const root = process.cwd();
/** Production code, and the operator's own commands, which write a few points themselves. */
const roots = [
  "agent",
  "compose",
  "adapters",
  "db",
  "app",
  "core",
  "shared",
  "scripts/ctl",
];

/** Files that declare, list or read names, and so prove nothing about an emitter. */
const readersOnly = new Set([
  "core/ports/telemetry.ts",
  "adapters/telemetry/otlp/mapping.ts",
  "core/telemetry/rollup.ts",
  "core/telemetry/slo.ts",
  "core/telemetry/kpis.ts",
  "core/telemetry/alerts.ts",
  "core/audit/retention.ts",
  "core/status/model.ts",
  "config/settings.ts",
  "compose/alerts.ts",
  "db/services/rollups.ts",
  "db/services/kpi-fold.ts",
  "db/services/status.ts",
  "db/services/portal-funnel.ts",
  "db/services/audit/retention.ts",
  // The beta-gate round's closed lists name every counter they close (IN12).
  "core/telemetry/counters.ts",
  // And every other name's labels, closed the same way (LA6).
  "core/telemetry/labels.ts",
]);
const readerFolders = ["app/ops/", "db/services/observability/"];

/**
 * Declared and silent on purpose, each with its reason. Nothing else may be silent.
 */
const silentOnPurpose = new Map([
  [
    "age.circumvention",
    "no signal detects a way around the age check yet; declared for the age regimes' records",
  ],
  ["live.frame_rtt_ms", "the live view's frame path does not emit it yet"],
  ["live.fps", "the live view's frame path does not emit it yet"],
  ["live.bytes", "the live view's frame path does not emit it yet"],
  // The beta-gate round's names, landed at once (IN12). Each comes off this list in the PR that
  // makes it emit, as every name here did.
]);

function productionSources() {
  const files: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "tests" || name.startsWith(".")) {
        continue;
      }
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.tsx?$/u.test(name) || /\.test\.tsx?$/u.test(name)) continue;
      const relativePath = relative(root, path);
      if (readersOnly.has(relativePath)) continue;
      if (readerFolders.some((folder) => relativePath.startsWith(folder))) {
        continue;
      }
      files.push({ path: relativePath, text: readFileSync(path, "utf8") });
    }
  };
  for (const folder of roots) walk(join(root, folder));
  return files;
}

describe("every declared name has an emitter", () => {
  const sources = productionSources();
  const emitted = (name: string) =>
    sources.some(({ text }) => text.includes(`"${name}"`));

  it("every metric", () => {
    const silent = metricNames.filter(
      (name) => !silentOnPurpose.has(name) && !emitted(name)
    );
    expect(silent, "emit these, or name why they are silent here").toEqual([]);
  });

  it("every span", () => {
    const silent = spanNames.filter((name) => !emitted(name));
    expect(silent, "emit these, or name why they are silent here").toEqual([]);
  });

  it("names nothing silent that is emitted after all, or not declared", () => {
    for (const name of silentOnPurpose.keys()) {
      expect(metricNames).toContain(name);
      expect(
        emitted(name),
        `${name} is emitted now: take it off the list`
      ).toBe(false);
    }
  });

  it("reserves the workspace's names, emitted by the Check stage (6.4)", () => {
    const reserved = [
      "compute.machines",
      "compute.claim_ms",
      "compute.exec_ms",
      "compute.restore_ms",
      "compute.queue_wait_ms",
      "compute.kill",
      "compute.snapshot_bytes",
      "compute.job",
      "compute.exec",
    ];
    for (const name of reserved) {
      expect([...metricNames, ...spanNames]).toContain(name);
    }
    expect(reserved.filter((name) => !emitted(name))).toEqual([]);
  });
});
