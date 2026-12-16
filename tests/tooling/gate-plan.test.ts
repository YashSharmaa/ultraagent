/**
 * The release gate's plan says how every lane leaves a record and how the map is written from them
 * (AFG49), in both modes, and runs nothing (`GATE_PLAN_ONLY=1`). The gate script is
 * `scripts/gate/parallel-gate.sh` since 2026-12-03 (GTM1), a zsh script, so where there is no zsh (CI's
 * Debian image) this is skipped.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stackPortSpan } from "../../scripts/simulator/stack.ts";
import { processEnvironment } from "../../shared/environment/process.ts";

const root = resolve(import.meta.dirname, "../..");
const gate = join(root, "scripts/gate/parallel-gate.sh");
const zsh = spawnSync("zsh", ["-c", "true"]).status === 0;
// The gate resolves its log folder (`\${2:A}`), so the expectations use the resolved path.
const work = realpathSync(
  mkdtempSync(
    join(processEnvironment().LOCAL_STATE_DIR ?? tmpdir(), "gate-plan-")
  )
);
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

function plan(args: string[], extra: Record<string, string> = {}) {
  const environment: NodeJS.ProcessEnv = {
    ...processEnvironment(),
    GATE_PLAN_ONLY: "1",
    ...extra,
  };
  delete environment.OPENAI_API_KEY;
  const ran = spawnSync("zsh", [gate, root, ...args], {
    encoding: "utf8",
    env: environment,
    timeout: 60_000,
  });
  return { status: ran.status, out: `${ran.stdout}${ran.stderr}` };
}

const affectedPlan = {
  base: "0123456789abcdef",
  head: "working tree",
  changed: { files: ["agent/tools/x.ts"], declarations: ["x"] },
  trace: { ms: 1000, peakRssMb: 100 },
  wide: false,
  wideReasons: [],
  release: {
    smoke: ["gate", "telegram"],
    lanes: [
      { lane: "tasks", reasons: [{ surface: "tool:x", chain: [], from: "x" }] },
    ],
    tests: [],
    censusTests: ["tests/source"],
  },
  notSelected: { count: 1, lanes: ["work"] },
  surfaces: { uncovered: [] },
};

describe.skipIf(!zsh)("the gate's plan of the lane records (AFG49)", () => {
  it("a whole-system plan gives each lane run its record folder, then records every lane and checks the map", () => {
    const logs = join(work, "whole");
    const { status, out } = plan([logs, "gate documents", "portal"]);
    expect(status).toBe(0);
    for (const run of ["gate", "documents", "documents-public", "portal"]) {
      expect(out).toContain(`LANE_RECORD_DIR=${logs}/records/${run} `);
    }
    expect(out).toContain(
      `scripts/lane-map.ts record-run --gate-log ${logs} --lanes "gate documents documents-public portal" --whole`
    );
    expect(out).toContain("scripts/lane-map.ts diff");
    // It ran nothing: no log folder, no record.
    expect(existsSync(logs)).toBe(false);
  });

  it("gives the simulator a block that covers every one of its stack's scripts, so no lane sits under them (GSP1, GSP2)", () => {
    const logs = join(work, "sim-ports");
    const { status, out } = plan([logs, "gate sim speed telegram", ""]);
    expect(status).toBe(0);
    const first = (pattern: RegExp) => Number(pattern.exec(out)?.[1]);
    const simulator = first(/test:e2e-sim .*--port-base (\d+)/u);
    const speed = first(/test:e2e-speed .*--port (\d+) /u);
    const telegram = first(/test:e2e-telegram .*--port-base (\d+)/u);
    const smoke = first(/test:e2e-gate .*--port-base (\d+)/u);
    expect(Number.isInteger(simulator)).toBe(true);
    // The simulator's own servers take its base to base + 8, and it hands its stack base + 10
    // (scripts/e2e-sim.ts); the stack then takes `stackPortSpan` ports. With one block of 20 the
    // lanes after it sat on those scripts, and one that ran beside it stopped them starting (gate42b,
    // gate48). The lane after it in the order asked starts where its block ends.
    const block = speed - simulator;
    expect(block).toBeGreaterThanOrEqual(10 + stackPortSpan(root));
    for (const other of [speed, telegram, smoke]) {
      expect(other >= simulator + block || other + 20 <= simulator).toBe(true);
    }
  });

  it("refuses a base that would put any lane's ports in the system's temporary range, the simulator's whole block counted (GSP2)", () => {
    // One lane of 20 from 49120 ends at 49139: allowed. The simulator from 49120 would reach past
    // 49152 with its stack, which the old guard (the last lane's base alone) let through.
    const fits = plan([join(work, "top-fits"), "gate", ""], {
      GATE_PORT_BASE: "49120",
    });
    expect(fits.status).toBe(0);
    const reaches = plan([join(work, "top-reaches"), "gate sim", ""], {
      GATE_PORT_BASE: "49100",
    });
    expect(reaches.status).toBe(2);
    expect(reaches.out).toContain("inside macOS's temporary range");
  });

  it("a targeted plan records the lanes it runs alone, and does not check the whole map", () => {
    const logs = join(work, "targeted");
    const planFile = join(work, "plan.json");
    // As the selector writes it: the gate reads from the first "{" line to the last "}" line.
    writeFileSync(planFile, `${JSON.stringify(affectedPlan, null, 2)}\n`);
    const { status, out } = plan([logs, "affected"], {
      GATE_AFFECTED_PLAN: planFile,
    });
    expect(status).toBe(0);
    expect(out).toContain(`LANE_RECORD_DIR=${logs}/records/tasks `);
    expect(out).toContain(
      `scripts/lane-map.ts record-run --gate-log ${logs} --lanes "gate telegram tasks"   (`
    );
    expect(out).not.toContain("--whole");
    expect(out).not.toContain("scripts/lane-map.ts diff");
    expect(readdirSync(logs).filter((name) => name.endsWith(".log"))).toEqual(
      []
    );
    expect(existsSync(join(logs, "records"))).toBe(false);
  });
});
