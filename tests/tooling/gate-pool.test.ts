/**
 * The gate's pool (decisions GTM2 to GTM5): `scripts/gate/parallel-gate.sh` run as a simulation
 * (`GATE_SIMULATE`, each lane a sleep of its seconds on record over the divisor) on the 47 runs of the
 * whole gate of 3 December (v0.33.24), with every rule the pool keeps read back from the
 * start and end times it logs, and its makespan held to the bound no schedule can beat. Nothing is
 * built and no lane starts. The script is zsh, so where there is none (CI's Debian image) this is
 * skipped.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { processEnvironment } from "../../shared/environment/process.ts";

const root = resolve(import.meta.dirname, "../..");
const gate = join(root, "scripts/gate/parallel-gate.sh");
const zsh = spawnSync("zsh", ["-c", "true"]).status === 0;
const work = realpathSync(
  mkdtempSync(
    join(processEnvironment().LOCAL_STATE_DIR ?? tmpdir(), "gate-pool-")
  )
);
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

/** Each run's wall time in v24's whole gate (its `<run>.seconds`, 3 December 2026). */
const v24Seconds = {
  acceptance: 1352,
  app: 41,
  async: 238,
  automations: 66,
  booking: 97,
  browser: 934,
  chains: 62,
  connect: 218,
  connectors: 63,
  decide: 146,
  deploy: 263,
  "documents-public": 143,
  documents: 138,
  eq: 231,
  errands: 82,
  "files-media": 93,
  gate: 933,
  groups: 83,
  ladder: 290,
  ledger: 77,
  linq: 267,
  live: 334,
  made: 66,
  market: 404,
  media: 84,
  memory: 979,
  money: 11,
  monitors: 105,
  ops: 226,
  people: 337,
  portal: 159,
  protocols: 31,
  reach: 56,
  reactions: 366,
  "real-sites": 528,
  render: 56,
  rights: 358,
  sim: 2798,
  speed: 1013,
  status: 40,
  tasks: 389,
  telegram: 262,
  tone: 415,
  trips: 39,
  "work-apps": 122,
  work: 1673,
  workspace: 3446,
};
const v24 = new Map(Object.entries(v24Seconds));
const secondsOf = (name: string) => v24.get(name) ?? 0;
const own = ["linq", "ops", "portal", "reach", "rights"];
const shared = [...v24.keys()].filter(
  (name) => name !== "documents-public" && !own.includes(name)
);
const runner = new Set(["files-media", "made", "workspace"]);
const groupOf = (name: string) =>
  runner.has(name)
    ? "runner"
    : name.startsWith("documents")
      ? "documents"
      : "-";
const slots = 6;
const divisor = 400;
const secondsFile = join(work, "v24.json");
writeFileSync(secondsFile, JSON.stringify(v24Seconds));

function pooled(
  logs: string,
  lanes: { shared: string[]; own: string[] },
  extra: Record<string, string>
) {
  const environment: NodeJS.ProcessEnv = {
    ...processEnvironment(),
    GATE_SECONDS: secondsFile,
    GATE_LOCK_DIR: join(work, "locks"),
  };
  delete environment.OPENAI_API_KEY;
  delete environment.GATE_TIER;
  delete environment.GATE_WAVE;
  delete environment.GATE_FREE;
  Object.assign(environment, extra);
  const ran = spawnSync(
    "zsh",
    [gate, root, logs, lanes.shared.join(" "), lanes.own.join(" ")],
    { encoding: "utf8", env: environment, timeout: 120_000 }
  );
  return { status: ran.status, out: `${ran.stdout}${ran.stderr}` };
}

interface Span {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

/** A lane's launch line in a plan's output. */
function launchOf(out: string, lane: string) {
  return (
    out
      .split("\n")
      .find((line) => line.includes(` pnpm -s test:e2e-${lane} `)) ?? ""
  );
}

function spans(logs: string): Span[] {
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  for (const line of readFileSync(join(logs, "pool.log"), "utf8").split("\n")) {
    const [kind, name, at] = line.split(" ");
    if (name === undefined || at === undefined) continue;
    if (kind === "start") starts.set(name, Number(at));
    if (kind === "end") ends.set(name, Number(at));
  }
  return [...starts].map(([name, start]) => ({
    name,
    start,
    end: ends.get(name) ?? Number.POSITIVE_INFINITY,
  }));
}

describe.skipIf(!zsh)("the gate's pool (GTM2 to GTM5)", () => {
  it("runs v24's 47 runs longest first, within every rule, and within 10% of the bound", () => {
    const logs = join(work, "v24");
    const { status, out } = pooled(
      logs,
      { shared, own },
      { GATE_SIMULATE: String(divisor), GATE_TIER: "nightly" }
    );
    expect(out).toContain("the pool took");
    expect(status).toBe(0);
    expect(out).toContain("the simulation passed");
    expect(out).not.toContain("the gate passed");

    // Every launch line is printed before the first run starts.
    const lines = out.split("\n");
    const launches = lines.flatMap((line, at) =>
      line.startsWith("  LOCAL_STATE_DIR=") ? [at] : []
    );
    const firstStart = lines.findIndex((line) => / start: /u.test(line));
    expect(launches).toHaveLength(47);
    expect(Math.max(...launches)).toBeLessThan(firstStart);
    expect(out).toMatch(
      /test:e2e-documents --no-build --port \d+ --pg-port \d+ --public-origin https:\/\/documents\.e2e\.example >/u
    );

    // Every run ended, with its exit code and seconds where the gate keeps them.
    const all = spans(logs);
    expect(all.map((span) => span.name).toSorted()).toEqual(
      [...v24.keys()].toSorted()
    );
    for (const { name, end } of all) {
      expect(end).toBeLessThan(Number.POSITIVE_INFINITY);
      expect(readFileSync(join(logs, `${name}.rc`), "utf8")).toBe(
        `e2e-${name}=0\n`
      );
      expect(existsSync(join(logs, `${name}.seconds`))).toBe(true);
    }

    // At every start: at most six running, one runner lane, one documents run, two own-build lanes.
    const runningAt = (at: number) =>
      all.filter((span) => span.start <= at && span.end > at);
    for (const { start } of all) {
      const running = runningAt(start);
      expect(running.length).toBeLessThanOrEqual(slots);
      for (const group of ["runner", "documents"]) {
        expect(
          running.filter((span) => groupOf(span.name) === group).length
        ).toBeLessThanOrEqual(1);
      }
      expect(
        running.filter((span) => own.includes(span.name)).length
      ).toBeLessThanOrEqual(2);
    }

    // Longest first: a run that waited while a shorter one started was held by a rule, not by order.
    const slack = 0.25;
    const heldAt = (name: string, at: number) => {
      const running = all.filter(
        (span) => span.start < at && span.end > at - slack
      );
      const group = groupOf(name);
      return (
        (group !== "-" &&
          running.some((span) => groupOf(span.name) === group)) ||
        (own.includes(name) &&
          running.filter((span) => own.includes(span.name)).length >= 2)
      );
    };
    const outOfOrder = all.flatMap((started) =>
      all
        .filter(
          (waited) =>
            secondsOf(waited.name) > secondsOf(started.name) &&
            waited.start > started.start &&
            !heldAt(waited.name, started.start)
        )
        .map((waited) => `${started.name} before ${waited.name}`)
    );
    expect(outOfOrder).toEqual([]);

    // The makespan against the bound no schedule beats: the longest run, the slots' share of all, and
    // each group that runs one at a time.
    const total = (names: string[]) =>
      names.reduce((sum, name) => sum + secondsOf(name), 0);
    const bound =
      Math.max(
        ...v24.values(),
        total([...v24.keys()]) / slots,
        total([...runner]),
        total(["documents", "documents-public"]),
        total(own) / 2
      ) / divisor;
    const makespan =
      Math.max(...all.map((span) => span.end)) -
      Math.min(...all.map((span) => span.start));
    expect(makespan).toBeLessThanOrEqual(bound * 1.1);
  }, 120_000);

  it("fails the gate on a run that ends other than 0, naming it", () => {
    const logs = join(work, "fail");
    const { status, out } = pooled(
      logs,
      { shared: ["made", "app", "trips"], own: [] },
      { GATE_SIMULATE: String(divisor), GATE_SIMULATE_FAIL: "app" }
    );
    expect(status).toBe(1);
    expect(out).toContain("THE GATE FAILED: e2e-app=1");
  }, 60_000);

  it("frees the slot of a run whose process is gone with no exit code, and names it never finished", () => {
    const logs = join(work, "gone");
    const { status, out } = pooled(
      logs,
      { shared: ["made", "app", "trips"], own: [] },
      { GATE_SIMULATE: String(divisor), GATE_SIMULATE_GONE: "app" }
    );
    expect(status).toBe(1);
    expect(out).toContain("THE GATE FAILED: e2e-app=never finished");
    expect(existsSync(join(logs, "app.rc"))).toBe(false);
  }, 60_000);

  it("holds the own-build lanes to two at once", () => {
    const logs = join(work, "own");
    const { status } = pooled(
      logs,
      { shared: [], own: ["linq", "ops", "portal", "rights"] },
      { GATE_SIMULATE: "100" }
    );
    expect(status).toBe(0);
    const all = spans(logs);
    expect(all).toHaveLength(4);
    for (const { start } of all) {
      expect(
        all.filter((span) => span.start <= start && span.end > start).length
      ).toBeLessThanOrEqual(2);
    }
  }, 60_000);

  it("runs workspace and acceptance once at the change tier, and five times (their own default) nightly", () => {
    const lanes = { shared: ["workspace", "acceptance", "gate"], own: [] };
    const change = pooled(join(work, "change"), lanes, {
      GATE_PLAN_ONLY: "1",
      GATE_TIER: "change",
    });
    const nightly = pooled(join(work, "nightly"), lanes, {
      GATE_PLAN_ONLY: "1",
      GATE_TIER: "nightly",
    });
    expect(change.status).toBe(0);
    expect(nightly.status).toBe(0);
    for (const lane of ["workspace", "acceptance"]) {
      expect(launchOf(change.out, lane)).toMatch(/ --n 1 >/u);
      expect(launchOf(nightly.out, lane)).not.toContain("--n ");
    }
    expect(launchOf(change.out, "gate")).not.toContain("--n ");
    expect(change.out).toContain("tier change");
    expect(nightly.out).toContain("tier nightly");
  });

  it("keeps the full check alone first, then the builds, then the pool", () => {
    const text = readFileSync(gate, "utf8");
    const order = [
      'say "full check (alone)"',
      'say "build"',
      'say "eve build"',
      "pool $([ -n",
    ].map((mark) => text.indexOf(mark));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order.toSorted((a, b) => a - b)).toEqual(order);
  });
});
