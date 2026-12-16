/**
 * The compute port as an agent reaches it: through a market's gated stack, to a runner's service,
 * to a Docker Engine that runs nothing. `codeExecution` decides every call, FD1 turns it on for the
 * founders at `internal` and nowhere else, a kill reaches the next command, a machine opened is on
 * the ledger, each use is a priced cost row, and the `compute.*` names are emitted with codes only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createComposition } from "@compose/stack";
import type { CostLedgerRow } from "@compose/metering";
import type { AuditEventInput } from "@core/audit/events";
import type { ControlPlaneInput } from "@core/control-plane/types";
import { PortError, plannedAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { ChannelPort } from "@core/ports/channel";
import {
  MachineRefusedError,
  defaultMachineLimits,
  machineSpecSchema,
} from "@core/ports/compute";
import type { ComputeHealth, MachineSpecInput } from "@core/ports/compute";
import type { LlmPort } from "@core/ports/llm";
import type { SearchPort } from "@core/ports/search";
import { computePodDefinition } from "@adapters/compute/compute-pod/definition";
import { serveComputeRunner } from "@adapters/compute/compute-pod/service";
import type { ComputeService } from "@adapters/compute/compute-pod/service";
import { createRunnerPort } from "@adapters/compute/compute-runner/port";
import { boundaryProbeScript } from "@adapters/compute/compute-runner/scripts";
import { createComputeSampler } from "@compose/gated-ports/compute";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";
import { startFakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import type { FakeDockerEngine } from "@tests/helpers/fake-docker-engine";

const template = `registry.example/sandbox@sha256:${"f".repeat(64)}`;
const secret = "gate-test-secret-0123456789abcdef01234567";
const enginePort = 58_104;
let engine: FakeDockerEngine;
let service: ComputeService;
let names = 0;

const placeholders = [
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-a", "llm") }),
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-b", "llm") }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-a", "channel"),
  }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-b", "channel"),
  }),
  plannedAdapter<"search", SearchPort>({
    handling: testHandling("search-a", "search"),
  }),
  plannedAdapter<"search", SearchPort>({
    handling: testHandling("search-b", "search"),
  }),
];

beforeAll(async () => {
  engine = await startFakeDockerEngine(enginePort);
  engine.addImage(template, { user: "1000:1000", home: "/home/sandbox" });
  engine.respond((call) =>
    call.command === boundaryProbeScript()
      ? {
          exitCode: 0,
          stdout: "kernel=4.19.0-gvisor\nuid=1000\nnet=lo \nbash=yes\n",
        }
      : call.command === "echo ok"
        ? { exitCode: 0, stdout: "ok\n" }
        : undefined
  );
  service = await serveComputeRunner({
    runner: createRunnerPort({
      env: { COMPUTE_ENGINE_HOST: `tcp://127.0.0.1:${String(enginePort)}` },
      fetch,
      now: Date.now,
    }),
    secret,
    capacity: { memoryMb: 16_384, machines: 8 },
    superviseEveryMs: 3_600_000,
  });
});
afterAll(async () => {
  await service.close();
  await engine.stop();
});

function plane(input: ControlPlaneInput) {
  const main = input.stacks.main;
  const us = input.markets.us;
  const au = input.markets.au;
  if (!main || !us || !au)
    throw new Error("The test plane is not as expected.");
  input.stacks.main = { ...main, compute: ["compute-pod"] };
  // The founders' market, where FD1 turns every feature on, this one included.
  input.markets.us = {
    ...us,
    status: "internal",
    features: { ...us.features, codeExecution: false },
  };
  // A market open to the public: off, and FD1 does not reach it.
  input.markets.au = {
    ...au,
    features: { ...au.features, codeExecution: false },
  };
}

function composition(options: { readonly overrides?: () => string } = {}) {
  const costs: CostLedgerRow[] = [];
  const events: AuditEventInput[] = [];
  let now = testNow;
  const built = createComposition({
    file: testPlane(plane),
    registry: [...placeholders, computePodDefinition],
    readEnv: (name) =>
      ({
        COMPUTE_POD_URL: service.url,
        COMPUTE_POD_SECRET: secret,
        CONTROL_PLANE_OVERRIDES: options.overrides?.(),
      })[name],
    production: false,
    now: () => now,
    refreshMs: 1000,
    fetch,
    writeCost: (row) => {
      costs.push(row);
      return Promise.resolve();
    },
    ledgerWriter: {
      append: (event) => {
        events.push(event);
        return Promise.resolve();
      },
    },
  });
  return {
    built,
    costs,
    events,
    later: async () => {
      now += 2000;
      await built.source.refresh();
    },
  };
}

function controlFor(market = "us"): Ctl {
  return {
    market,
    signal: new AbortController().signal,
    correlationHash: "abcdef0123456789",
    trace: { traceId: "0123456789abcdef0123456789abcdef" },
  };
}

function spec(overrides: Partial<MachineSpecInput> = {}) {
  names += 1;
  return machineSpecSchema.parse({
    name: (0xfeed_0000 + names).toString(16).padStart(32, "0"),
    template,
    limits: defaultMachineLimits,
    ...overrides,
  });
}

describe("the gated compute port", () => {
  it("serves the founders at internal, and puts each machine and each use on the record", async () => {
    const { built, costs, events } = composition();
    const metric = vi.spyOn(built.telemetry, "metric");
    const compute = built.stackFor("us", { asDeployment: true }).compute;
    const made = await compute.ensure(spec(), controlFor());
    expect(made.id.startsWith("compute-pod~")).toBe(true);
    const process = await compute.exec(
      made.id,
      { command: "echo ok", workingDirectory: "/workspace", env: {} },
      controlFor()
    );
    const chunks: Uint8Array[] = [];
    for await (const chunk of process.stdout) chunks.push(chunk);
    expect((await process.wait()).outcome).toBe("ok");
    expect(Buffer.concat(chunks).toString("utf8")).toBe("ok\n");
    await compute.destroy(made.id, controlFor());
    await built.flushObservability();

    const opened = events.find(
      (event) => event.type === "compute.machine_opened"
    );
    expect(opened).toMatchObject({
      adapter: "compute-pod",
      market: "us",
      reasonCode: `sha256:${"f".repeat(64)}`,
      decision: "deny-all",
      rule: "cpu1.mem2048.disk2048.pids256.wall7200.idle600",
    });
    // Never a command, a path or what it printed.
    expect(JSON.stringify(events)).not.toMatch(/echo|workspace/u);
    expect(costs.length).toBeGreaterThan(0);
    expect(
      costs.every((row) => row.kind === "compute" && row.port === "compute")
    ).toBe(true);
    expect(costs.every((row) => row.adapter === "compute-pod")).toBe(true);
    const emitted = metric.mock.calls.map(([name]) => name);
    expect(emitted).toEqual(
      expect.arrayContaining([
        "compute.claim_ms",
        "compute.queue_wait_ms",
        "compute.exec_ms",
      ])
    );
    const labels = metric.mock.calls
      .filter(([name]) => name.startsWith("compute."))
      .map(([, , label]) => label);
    expect(JSON.stringify(labels)).not.toMatch(/echo|workspace|sandbox/u);
  });

  it("is off in a market that opened to the public, and no runner is asked", async () => {
    const { built } = composition();
    const before = engine.requests.length;
    await expect(
      built
        .stackFor("au", { asDeployment: true })
        .compute.ensure(spec(), controlFor("au"))
    ).rejects.toBeInstanceOf(PortError);
    expect(
      engine.requests
        .slice(before)
        .some((request) => request.path === "/containers/create")
    ).toBe(false);
  });

  it("refuses egress other than deny-all before any adapter sees it (HX15)", async () => {
    const { built } = composition();
    await expect(
      built
        .stackFor("us", { asDeployment: true })
        .compute.ensure(
          spec({ egress: { presets: ["git"], hosts: [] } }),
          controlFor()
        )
    ).rejects.toBeInstanceOf(MachineRefusedError);
  });

  it("stops at the next command once the runner is switched off, and still lets the machine be closed", async () => {
    let overrides = "";
    const { built, later } = composition({ overrides: () => overrides });
    const compute = built.stackFor("us", { asDeployment: true }).compute;
    const made = await compute.ensure(spec(), controlFor());
    overrides = '{"adapters.compute-pod.enabled":false}';
    await later();
    await expect(
      compute.exec(
        made.id,
        { command: "echo ok", workingDirectory: "/workspace", env: {} },
        controlFor()
      )
    ).rejects.toBeInstanceOf(PortError);
    await compute.destroy(made.id, controlFor());
    expect(engine.byName(`compute-${made.name}`)).toBeUndefined();
  });

  it("reaches nothing with a forged id: an adapter the market does not allow is refused", async () => {
    const { built } = composition();
    await expect(
      built
        .stackFor("us", { asDeployment: true })
        .compute.read("someone-else~abc.def", "/workspace/a", controlFor())
    ).rejects.toBeInstanceOf(PortError);
  });
});

/** A runner's health reading with this many idle stops so far. */
const healthWith = (idle: number): ComputeHealth => ({
  machines: { running: 2, paused: 0, stopped: 1 },
  slots: { total: 8, free: 6 },
  queued: 0,
  ended: {
    deadline: 0,
    idle,
    orphan: 0,
    oom: 0,
    disk: 0,
    boundary: 0,
    destroyed: 4,
  },
});

describe("the compute sampler", () => {
  it("emits machines by state, and only the kills since the last sample", () => {
    const { built } = composition();
    const metric = vi.spyOn(built.telemetry, "metric");
    const sampler = createComputeSampler(built.telemetry);
    sampler.record(healthWith(3));
    sampler.record(healthWith(5));
    const kills = metric.mock.calls.filter(([name]) => name === "compute.kill");
    expect(kills).toEqual([["compute.kill", 2, { kind: "deadman" }]]);
    const machines = metric.mock.calls.filter(
      ([name]) => name === "compute.machines"
    );
    expect(machines).toContainEqual([
      "compute.machines",
      2,
      { state: "running" },
    ]);
  });
});
