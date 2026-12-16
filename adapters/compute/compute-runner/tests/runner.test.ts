/**
 * The runner's engine adapter against a Docker Engine that runs nothing (the Engine API's own wire
 * format, v1.47): what it asks the engine for, in what order, and what it makes of the answers. No
 * runner droplet exists yet, so nothing here says what a real kernel would do: gVisor's overhead,
 * the caps meeting a fork loop or a disk fill, and the network's absence from inside all wait for
 * the founders' runner. What is held here is everything visible on the wire.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Ctl } from "@core/ports/common";
import {
  BoundaryMissingError,
  MachineGoneError,
  MachineRefusedError,
  TemplateMissingError,
  defaultMachineLimits,
  machineSpecSchema,
} from "@core/ports/compute";
import type { MachineSpecInput } from "@core/ports/compute";
import { startFakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import type { FakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import { containerNameOf, createRunnerPort } from "../port";
import {
  boundaryProbeScript,
  jobStartName,
  jobStartScript,
  jobStateName,
  jobStateScript,
  killTreeName,
} from "../scripts";

const template = `registry.example/sandbox@sha256:${"a".repeat(64)}`;
const ctl: Ctl = { market: "in", signal: new AbortController().signal };
let engine: FakeDockerEngine;
let clock = Date.parse("2026-11-10T12:00:00Z");
let names = 0;

/** What a gVisor kernel says of itself, for the probe; a test that wants runc says otherwise. */
let underGvisor = true;

beforeAll(async () => {
  engine = await startFakeDockerEngine();
  engine.addImage(template, { user: "1000:1000", home: "/home/sandbox" });
  engine.respond((call) =>
    call.command === boundaryProbeScript()
      ? {
          exitCode: 0,
          stdout: underGvisor
            ? "kernel=4.19.0-gvisor\nuid=1000\nboot=[ 0.000000] Starting gVisor... \nnet=lo \nbash=yes\n"
            : "kernel=6.8.0-generic\nuid=0\nboot=\nnet=lo eth0 \nbash=yes\n",
        }
      : undefined
  );
});
afterAll(async () => {
  await engine.stop();
});
beforeEach(() => {
  underGvisor = true;
});

function runner() {
  return createRunnerPort({
    env: { COMPUTE_ENGINE_HOST: engine.origin.replace("http://", "tcp://") },
    fetch,
    now: () => clock,
  });
}

function nextName() {
  names += 1;
  return names.toString(16).padStart(32, "0");
}

function spec(overrides: Partial<MachineSpecInput> = {}) {
  return machineSpecSchema.parse({
    name: nextName(),
    template,
    limits: defaultMachineLimits,
    env: { AI_AGENT: "eve" },
    ...overrides,
  });
}

async function text(source: AsyncIterable<Uint8Array> | null) {
  if (source === null) return null;
  const parts: Uint8Array[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts).toString("utf8");
}

describe("a new machine", () => {
  it("is asked for with every cap, no network, no device and a read-only root (HX23)", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    expect(made.fresh).toBe(true);
    const body = engine.createBodies().at(-1) ?? {};
    const host = z
      .looseObject({
        Runtime: z.string(),
        NetworkMode: z.string(),
        CapDrop: z.array(z.string()),
        SecurityOpt: z.array(z.string()),
        ReadonlyRootfs: z.boolean(),
        Privileged: z.boolean(),
        Devices: z.array(z.unknown()),
        DeviceRequests: z.array(z.unknown()),
        PidsLimit: z.number(),
        Memory: z.number(),
        MemorySwap: z.number(),
        NanoCpus: z.number(),
        Mounts: z.array(
          z.looseObject({ Type: z.string(), Target: z.string() })
        ),
        LogConfig: z.looseObject({ Type: z.string() }),
        AutoRemove: z.boolean(),
      })
      .parse(z.looseObject({ HostConfig: z.unknown() }).parse(body).HostConfig);
    expect(host.Runtime).toBe("runsc");
    expect(host.NetworkMode).toBe("none");
    expect(host.CapDrop).toEqual(["ALL"]);
    expect(host.SecurityOpt).toContain("no-new-privileges");
    expect(host.ReadonlyRootfs).toBe(true);
    expect(host.Privileged).toBe(false);
    expect(host.Devices).toEqual([]);
    expect(host.DeviceRequests).toEqual([]);
    expect(host.PidsLimit).toBe(256);
    expect(host.Memory).toBe(2048 * 1024 * 1024);
    expect(host.MemorySwap).toBe(host.Memory);
    expect(host.NanoCpus).toBe(1e9);
    expect(host.Mounts.map((mount) => `${mount.Type} ${mount.Target}`)).toEqual(
      ["volume /workspace", "volume /home/sandbox", "volume /tmp"]
    );
    expect(host.LogConfig.Type).toBe("none");
    expect(host.AutoRemove).toBe(false);
    const config = z
      .looseObject({
        NetworkDisabled: z.boolean(),
        Entrypoint: z.array(z.string()),
        Env: z.array(z.string()),
        Labels: z.record(z.string(), z.string()),
      })
      .parse(body);
    // Who commands run as is the image's own user, seen from inside by the probe, never asked for.
    expect("User" in body).toBe(false);
    expect(config.NetworkDisabled).toBe(true);
    // Its first process sleeps to its deadline and then ends it, whoever else is there (HX33).
    expect(config.Entrypoint.join(" ")).toContain("COMPUTE_DEADLINE");
    expect(config.Env).toContain("OMP_NUM_THREADS=1");
    expect(config.Env).toContain("HOME=/home/sandbox");
    expect(config.Env.some((line) => /KEY|TOKEN|SECRET/u.test(line))).toBe(
      false
    );
    expect(config.Labels["compute.deadline"]).toBe(
      String(clock + defaultMachineLimits.wallMs)
    );
    await port.destroy(made.id, ctl);
  });

  it("comes back unchanged for a second claim of the same name, from any caller (HX22)", async () => {
    const one = runner();
    const two = runner();
    const asked = spec();
    const first = await one.ensure(asked, ctl);
    const again = await two.ensure(
      { ...asked, limits: { ...asked.limits, cpus: 2 } },
      ctl
    );
    expect(again.id).toBe(first.id);
    expect(again.fresh).toBe(false);
    expect(again.limits.cpus).toBe(1);
    await one.destroy(first.id, ctl);
  });

  it("is destroyed before anything runs when gVisor is not seen from inside it (HX31)", async () => {
    underGvisor = false;
    const asked = spec();
    await expect(runner().ensure(asked, ctl)).rejects.toBeInstanceOf(
      BoundaryMissingError
    );
    expect(engine.byName(containerNameOf(asked.name))).toBeUndefined();
  });

  it("refuses egress it cannot enforce, and caps above the runner's", async () => {
    await expect(
      runner().ensure(
        spec({ egress: { presets: ["packages"], hosts: [] } }),
        ctl
      )
    ).rejects.toBeInstanceOf(MachineRefusedError);
    await expect(
      runner().ensure(
        spec({ limits: { ...defaultMachineLimits, cpus: 12 } }),
        ctl
      )
    ).rejects.toBeInstanceOf(MachineRefusedError);
  });

  it("is never made from an image the runner does not hold, and nothing is pulled", async () => {
    const before = engine.requests.length;
    await expect(
      runner().ensure(
        spec({ template: `registry.example/other@sha256:${"b".repeat(64)}` }),
        ctl
      )
    ).rejects.toBeInstanceOf(TemplateMissingError);
    expect(
      engine.requests
        .slice(before)
        .some((request) => request.path === "/images/create")
    ).toBe(false);
  });
});

describe("a machine's files and commands", () => {
  it("writes host-side into a volume, reads back the same bytes, and says null for nothing", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    await port.write(
      made.id,
      [
        { path: "/workspace/in/deep/statement.bin", content: bytes },
        {
          path: "/home/sandbox/.agents/skills/x/SKILL.md",
          content: new TextEncoder().encode("hi"),
        },
      ],
      ctl
    );
    const back = await port.read(
      made.id,
      "/workspace/in/deep/statement.bin",
      ctl
    );
    const parts: Uint8Array[] = [];
    for await (const part of back ?? []) parts.push(part);
    expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true);
    expect(await port.read(made.id, "/workspace/missing.txt", ctl)).toBeNull();
    // The read-only rest of the machine is refused, never written around.
    await expect(
      port.write(made.id, [{ path: "/etc/profile", content: bytes }], ctl)
    ).rejects.toThrow(/written/u);
    await port.remove(
      made.id,
      "/workspace/in",
      { recursive: true, force: true },
      ctl
    );
    expect(
      await port.read(made.id, "/workspace/in/deep/statement.bin", ctl)
    ).toBeNull();
    await port.destroy(made.id, ctl);
  });

  it("runs a command, and hands back its streams and exit code", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    const stop = engine.respond((call) =>
      call.command === "python3 report.py"
        ? { exitCode: 3, stdout: "rows=60000\n", stderr: "warning\n" }
        : undefined
    );
    const process = await port.exec(
      made.id,
      {
        command: "python3 report.py",
        workingDirectory: "/workspace",
        env: { TERM: "dumb" },
      },
      ctl
    );
    const [out, err, result] = await Promise.all([
      text(process.stdout),
      text(process.stderr),
      process.wait(),
    ]);
    stop();
    expect(out).toBe("rows=60000\n");
    expect(err).toBe("warning\n");
    expect(result.exitCode).toBe(3);
    expect(result.outcome).toBe("exit_nonzero");
    const execs = engine.requests.filter((request) =>
      request.path.endsWith("/exec")
    );
    const last = z
      .looseObject({ Env: z.array(z.string()) })
      .parse(execs.at(-1)?.body);
    expect(last.Env).toEqual(["TERM=dumb"]);
    await port.destroy(made.id, ctl);
  });

  it("keeps only the end of output past the machine's cap, and says how much it dropped", async () => {
    const port = runner();
    const made = await port.ensure(
      spec({ limits: { ...defaultMachineLimits, outputBytes: 64 * 1024 } }),
      ctl
    );
    const stop = engine.respond((call) =>
      call.command === "yes"
        ? { exitCode: 0, stdout: `${"y".repeat(200 * 1024)}THE-END` }
        : undefined
    );
    const process = await port.exec(
      made.id,
      { command: "yes", workingDirectory: "/workspace", env: {} },
      ctl
    );
    const [out, , result] = await Promise.all([
      text(process.stdout),
      text(process.stderr),
      process.wait(),
    ]);
    stop();
    // One frame past the cap: the fake answers in a single frame, so its whole tail is kept.
    expect(out?.endsWith("THE-END")).toBe(true);
    expect(out).toContain("not relayed");
    expect(result.stdoutBytes).toBe(200 * 1024 + 7);
    await port.destroy(made.id, ctl);
  });

  it("kills a command's tree by its pid file, and never by stopping the machine", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    const stop = engine.respond((call) =>
      call.command === "sleep 30" ? { exitCode: 137, delayMs: 50 } : undefined
    );
    const process = await port.exec(
      made.id,
      { command: "sleep 30", workingDirectory: "/workspace", env: {} },
      ctl
    );
    await process.kill();
    const result = await process.wait();
    stop();
    expect(result.outcome).toBe("killed");
    const kills = engine.requests.filter(
      (request) =>
        request.path.endsWith("/exec") &&
        z.looseObject({ Cmd: z.array(z.string()) }).safeParse(request.body).data
          ?.Cmd[3] === killTreeName
    );
    expect(kills.length).toBeGreaterThan(0);
    expect(
      engine.requests.some((request) => request.path.endsWith("/stop"))
    ).toBe(false);
    expect(engine.byName(containerNameOf(made.name))?.state).toBe("running");
    await port.destroy(made.id, ctl);
  });

  it("starts a detached job once by its id, and reads where it stands from its files (SR14)", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    let starts = 0;
    const stop = engine.respond((call) => {
      if (call.argv[3] === jobStartName) {
        starts += 1;
        return { exitCode: 0 };
      }
      if (call.argv[3] === jobStateName) {
        return {
          exitCode: 0,
          stdout: [
            "started=1762776000",
            "pid=4242",
            "alive=yes",
            "stdout_bytes=12",
            `stdout_tail=${Buffer.from("row 40 of 60").toString("base64")}`,
            "stderr_bytes=0",
            "stderr_tail=",
            `progress=${Buffer.from("40/60").toString("base64")}`,
          ].join("\n"),
        };
      }
      return undefined;
    });
    const state = await port.submit(
      made.id,
      {
        id: "run-1a2b3c",
        command: "python3 long.py",
        workingDirectory: "/workspace",
        env: {},
      },
      ctl
    );
    stop();
    expect(starts).toBe(1);
    expect(state).toMatchObject({
      id: "run-1a2b3c",
      state: "running",
      stdoutTail: "row 40 of 60",
      progress: "40/60",
      directory: "/workspace/.jobs/run-1a2b3c",
    });
    await port.destroy(made.id, ctl);
  });
});

/**
 * The race of a job that ends between the two reads of where it stands (F75, WANTED-119): the
 * state script runs here, in this host's own bash, over a job the real start script started, and
 * the job is ended at the very moment between the read of whether its group is alive and the read
 * of its files, by a `kill` defined ahead of the script that does its work and then lets the job
 * finish.
 */
describe.skipIf(spawnSync("bash", ["-c", "exit 0"]).status !== 0)(
  "a detached job that ends between the two reads (F75)",
  () => {
    it("reads as exited with its code, never as lost", async () => {
      const scratch = mkdtempSync(join(tmpdir(), "job-race-"));
      try {
        const dir = join(scratch, "run-race");
        const go = join(scratch, "go");
        // The job waits for its cue, then ends by itself, writing its exit as it always does.
        const started = spawnSync(
          "bash",
          [
            "-c",
            jobStartScript(),
            jobStartName,
            dir,
            `while [ ! -e '${go}' ]; do sleep 0.02; done; echo finished`,
            "60",
          ],
          { encoding: "utf8", timeout: 10_000 }
        );
        expect(started.status).toBe(0);
        // Once the alive read has its answer, the job is let go and waited out before the files.
        const hook = [
          `kill() {`,
          `  builtin kill "$@"; local said=$?`,
          `  if [ ! -e '${go}' ]; then`,
          `    : > '${go}'`,
          `    for _ in $(seq 1 250); do [ -e '${dir}/exit' ] && break; sleep 0.02; done`,
          `    for _ in $(seq 1 250); do builtin kill -0 -- "-$group" 2>/dev/null || break; sleep 0.02; done`,
          `  fi`,
          `  return $said`,
          `}`,
        ].join("\n");
        let reads = 0;
        const stop = engine.respond((call) => {
          if (call.argv[3] !== jobStateName) return undefined;
          reads += 1;
          const read = spawnSync(
            "bash",
            ["-c", `${hook}\n${call.argv[2] ?? ""}`, jobStateName, dir],
            { encoding: "utf8", timeout: 15_000 }
          );
          return { exitCode: read.status ?? 1, stdout: read.stdout };
        });
        const port = runner();
        const made = await port.ensure(spec(), ctl);
        const state = await port.job(made.id, "run-race", ctl);
        stop();
        await port.destroy(made.id, ctl);
        expect(reads).toBe(1);
        // The cue went between the reads: the job had ended by the time its files were read.
        expect(existsSync(go)).toBe(true);
        expect(state.state).toBe("exited");
        expect(state.exitCode).toBe(0);
        expect(state.stdoutTail).toContain("finished");
        // The group is read first: a script that read the files first would see no exit and then
        // no group, and call a finished job lost.
        const script = jobStateScript();
        expect(script.indexOf("kill -0")).toBeLessThan(
          script.indexOf("field exit")
        );
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });
  }
);

describe("the dead-man switch's round (HX33)", () => {
  it("stops a machine nobody used for its idle time, and a later call wakes it with its files", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    await port.write(
      made.id,
      [{ path: "/workspace/a.txt", content: new TextEncoder().encode("kept") }],
      ctl
    );
    clock += defaultMachineLimits.idleMs + 1;
    const sweep = await port.supervise(ctl);
    expect(sweep.ended).toContainEqual(
      expect.objectContaining({ id: made.id, ending: "idle" })
    );
    expect(engine.byName(containerNameOf(made.name))?.state).toBe("exited");
    // Found, not woken: a turn starting must not start a machine.
    expect((await port.find(made.name, ctl))?.state).toBe("stopped");
    expect(await text(await port.read(made.id, "/workspace/a.txt", ctl))).toBe(
      "kept"
    );
    expect(engine.byName(containerNameOf(made.name))?.state).toBe("running");
    await port.destroy(made.id, ctl);
  });

  it("removes a machine past its deadline, and the next call says it went for that", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    clock += defaultMachineLimits.wallMs + 1;
    const sweep = await port.supervise(ctl);
    expect(sweep.ended).toContainEqual(
      expect.objectContaining({ id: made.id, ending: "deadline" })
    );
    expect(engine.byName(containerNameOf(made.name))).toBeUndefined();
    const gone = await port
      .read(made.id, "/workspace/a.txt", ctl)
      .catch((cause: unknown) => cause);
    expect(gone).toBeInstanceOf(MachineGoneError);
    expect(gone instanceof MachineGoneError ? gone.ending : undefined).toBe(
      "deadline"
    );
  });

  it("names a command the kernel ended for memory inside a machine that lives on oom, from its cgroup's count (K17, XH1)", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    const bomb = engine.respond((call) => {
      if (call.command !== "python3 bomb.py") return undefined;
      engine.oomKillInside(made.id);
      return { exitCode: 137 };
    });
    const exitOnly = engine.respond((call) =>
      call.command === "exit 137" ? { exitCode: 137 } : undefined
    );
    const run = async (command: string) => {
      const process = await port.exec(
        made.id,
        { command, workingDirectory: "/workspace", env: {} },
        ctl
      );
      await Promise.all([text(process.stdout), text(process.stderr)]);
      return await process.wait();
    };
    const helpersBefore = engine.createBodies().length;
    expect((await run("python3 bomb.py")).outcome).toBe("oom");
    // A SIGKILL the kernel did not send is not one: the count stands where it was read.
    expect((await run("exit 137")).outcome).toBe("exit_nonzero");
    bomb();
    exitOnly();
    // The reader is the runner's own helper, never a machine: the host's cgroup tree read-only, no
    // network, no capability, from the machine's own image, and gone once read.
    const helpers = engine
      .createBodies()
      .slice(helpersBefore)
      .map((body) =>
        z
          .looseObject({
            Image: z.string(),
            Labels: z.record(z.string(), z.string()).optional(),
            HostConfig: z.looseObject({
              Binds: z.array(z.string()),
              NetworkMode: z.string(),
              CapDrop: z.array(z.string()),
              ReadonlyRootfs: z.boolean(),
            }),
          })
          .parse(body)
      );
    expect(helpers).toHaveLength(2);
    for (const helper of helpers) {
      expect(helper.Image).toBe(template);
      expect(helper.Labels?.["compute.machine"]).toBeUndefined();
      expect(helper.HostConfig).toMatchObject({
        Binds: ["/sys/fs/cgroup:/host-cgroup:ro"],
        NetworkMode: "none",
        CapDrop: ["ALL"],
        ReadonlyRootfs: true,
      });
    }
    expect(
      [...engine.containers.values()].filter(
        (container) => container.labels["compute.helper"] !== undefined
      )
    ).toEqual([]);
    expect(engine.byName(containerNameOf(made.name))?.state).toBe("running");
    await port.destroy(made.id, ctl);
  });

  it("counts a machine the kernel ended for memory once, and leaves its files", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    engine.oomKill(made.id);
    const first = await port.supervise(ctl);
    const second = await port.supervise(ctl);
    expect(first.ended.filter((item) => item.ending === "oom")).toHaveLength(1);
    expect(second.ended.filter((item) => item.ending === "oom")).toHaveLength(
      0
    );
    expect((await port.health(ctl)).ended.oom).toBeGreaterThanOrEqual(1);
    await port.destroy(made.id, ctl);
  });

  it("removes a labelled container it cannot read as one of its machines", async () => {
    const response = await fetch(
      `${engine.origin}/v1.47/containers/create?name=stray-one`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          Image: template,
          Labels: { "compute.machine": "1" },
        }),
      }
    );
    const { Id } = z.object({ Id: z.string() }).parse(await response.json());
    const sweep = await runner().supervise(ctl);
    expect(sweep.ended).toContainEqual(
      expect.objectContaining({ id: Id, ending: "orphan" })
    );
    expect(engine.byName("stray-one")).toBeUndefined();
  });

  it("ends a machine whose volumes hold more than its disk cap, where the engine can measure it", async () => {
    const asked = spec({ limits: { ...defaultMachineLimits, diskMb: 64 } });
    const measured: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/system/df")) {
        return Response.json({
          Volumes: [
            {
              Name: "v1",
              Labels: { "compute.machine": "1", "compute.name": asked.name },
              UsageData: { Size: 65 * 1024 * 1024, RefCount: 1 },
            },
          ],
        });
      }
      return fetch(input, init);
    };
    const port = createRunnerPort({
      env: { COMPUTE_ENGINE_HOST: engine.origin.replace("http://", "tcp://") },
      fetch: measured,
      now: () => clock,
    });
    const made = await port.ensure(asked, ctl);
    const sweep = await port.supervise(ctl);
    expect(sweep.ended).toContainEqual(
      expect.objectContaining({ id: made.id, ending: "disk" })
    );
    expect(engine.byName(containerNameOf(made.name))).toBeUndefined();
  });
});

describe("a disk measurement that fails (cold audit 147)", () => {
  /** An engine whose disk measurement answers, or refuses, as `answering` says at the time. */
  function measuredRunner(answering: { ok: boolean }) {
    const measured: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/system/df")) {
        return answering.ok
          ? Response.json({ Volumes: [] })
          : new Response("engine busy", { status: 500 });
      }
      return fetch(input, init);
    };
    return createRunnerPort({
      env: { COMPUTE_ENGINE_HOST: engine.origin.replace("http://", "tcp://") },
      fetch: measured,
      now: () => clock,
    });
  }

  it("stops taking new machines after two failed polls in a row, until a poll succeeds", async () => {
    const answering = { ok: true };
    const port = measuredRunner(answering);
    const [keptName, thirdName] = [nextName(), nextName()];
    const kept = await port.ensure(spec({ name: keptName }), ctl);
    await port.supervise(ctl);
    answering.ok = false;
    await port.supervise(ctl);
    // One failed poll is a blip: claims go on.
    const second = await port.ensure(spec(), ctl);
    await port.supervise(ctl);
    const refused = await port
      .ensure(spec({ name: thirdName }), ctl)
      .catch((cause: unknown) => cause);
    expect(refused).toBeInstanceOf(MachineRefusedError);
    expect(
      refused instanceof MachineRefusedError ? refused.refusal : undefined
    ).toBe("disk_unmeasured");
    expect(engine.byName(containerNameOf(thirdName))).toBeUndefined();
    expect(
      (await port.health(ctl)).diskUnmeasured,
      "the runner refused new machines for want of a disk measurement and its health said nothing, so no alert could be raised"
    ).toBe(true);
    // A machine that already exists still comes back: only new ones wait for a measurement.
    expect((await port.ensure(spec({ name: keptName }), ctl)).id).toBe(kept.id);
    answering.ok = true;
    await port.supervise(ctl);
    expect((await port.health(ctl)).diskUnmeasured).toBe(false);
    const third = await port.ensure(spec({ name: thirdName }), ctl);
    await Promise.all(
      [kept, second, third].map((made) => port.destroy(made.id, ctl))
    );
  });

  it("keeps taking machines on an engine that has never answered a measurement", async () => {
    // HX33's "where the engine can measure it": Podman under gVisor is not yet shown to.
    const port = measuredRunner({ ok: false });
    await port.supervise(ctl);
    await port.supervise(ctl);
    await port.supervise(ctl);
    const made = await port.ensure(spec(), ctl);
    expect(engine.byName(containerNameOf(made.name))?.state).toBe("running");
    expect((await port.health(ctl)).diskUnmeasured).toBe(false);
    await port.destroy(made.id, ctl);
  });
});

describe("a project's bytes (SR9)", () => {
  it("leave and come back host-side, every name relative to the workspace", async () => {
    const port = runner();
    const made = await port.ensure(spec(), ctl);
    await port.write(
      made.id,
      [
        {
          path: "/workspace/out/chart.csv",
          content: new TextEncoder().encode("a,b\n1,2\n"),
        },
      ],
      ctl
    );
    const tar = await port.exportWorkspace(made.id, ctl);
    const parts: Uint8Array[] = [];
    for await (const part of tar) parts.push(part);
    const copy = new Uint8Array(Buffer.concat(parts));
    const { readTar } = await import("@tests/helpers/fake-docker-engine");
    const entries = readTar(copy).map((entry) => entry.name);
    expect(entries).toContain("out/chart.csv");
    expect(entries.some((entry) => entry.startsWith("workspace"))).toBe(false);
    const other = await port.ensure(spec(), ctl);
    await port.importWorkspace(other.id, copy, ctl);
    expect(
      await text(await port.read(other.id, "/workspace/out/chart.csv", ctl))
    ).toBe("a,b\n1,2\n");
    await port.destroy(made.id, ctl);
    await port.destroy(other.id, ctl);
  });
});

describe("the probe", () => {
  it("refuses a machine whose commands would run as root, whatever the request said", async () => {
    const stop = engine.respond((call) =>
      call.command === boundaryProbeScript()
        ? {
            exitCode: 0,
            stdout: "kernel=4.19.0-gvisor\nuid=0\nnet=lo \nbash=yes\n",
          }
        : undefined
    );
    const asked = spec();
    await expect(runner().ensure(asked, ctl)).rejects.toBeInstanceOf(
      BoundaryMissingError
    );
    stop();
    expect(engine.byName(containerNameOf(asked.name))).toBeUndefined();
  });

  it("is sent as a POSIX shell script before any other command", async () => {
    const before = engine.requests.length;
    const made = await runner().ensure(spec(), ctl);
    const commands = engine.requests
      .slice(before)
      .filter((request) => request.path.endsWith("/exec"))
      .map(
        (request) =>
          z.looseObject({ Cmd: z.array(z.string()) }).parse(request.body).Cmd
      );
    expect(commands[0]).toEqual(["/bin/sh", "-c", boundaryProbeScript()]);
    await runner().destroy(made.id, ctl);
  });
});
