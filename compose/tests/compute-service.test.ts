/**
 * A runner's machine service end to end, over real HTTP: the agents' compute client, the runner's
 * service, its engine adapter, and a Docker Engine that runs nothing (the Engine API's own wire
 * format). Admission, placement, the dead-man switch's clock, the project's data path, accounting,
 * a command's stdin and a kill, each as the agents see it. Nothing here stands for a real kernel:
 * gVisor's overhead and the caps meeting real load wait for the founders' runner.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallUsage, Ctl } from "@core/ports/common";
import {
  MachineQueuedError,
  MachineRefusedError,
  ProjectGenerationError,
  ProjectUnavailableError,
  defaultMachineLimits,
  machineSpecSchema,
} from "@core/ports/compute";
import type {
  ComputePort,
  MachineProject,
  MachineSpecInput,
  ProjectVault,
} from "@core/ports/compute";
import { computeCostMicros } from "@adapters/compute/compute-pod/definition";
import {
  placementOrder,
  runnersFrom,
} from "@adapters/compute/compute-pod/placement";
import { serveComputeRunner } from "@adapters/compute/compute-pod/service";
import type { ComputeService } from "@adapters/compute/compute-pod/service";
import { rpcPath } from "@adapters/compute/compute-pod/wire";
import { createRunnerPort } from "@adapters/compute/compute-runner/port";
import { boundaryProbeScript } from "@adapters/compute/compute-runner/scripts";
import { computePodClient, engineUpgradeFor } from "@compose/compute-service";
import {
  readTar,
  startFakeDockerEngine,
} from "@tests/helpers/fake-docker-engine";
import type { FakeDockerEngine } from "@tests/helpers/fake-docker-engine";

const template = `registry.example/sandbox@sha256:${"e".repeat(64)}`;
const secret = "compute-test-secret-0123456789abcdef0123";
const enginePort = 58_103;
const engineHost = `tcp://127.0.0.1:${String(enginePort)}`;
let engine: FakeDockerEngine;
let clock = Date.parse("2026-11-10T12:00:00Z");
let names = 0;
const services: ComputeService[] = [];

beforeAll(async () => {
  engine = await startFakeDockerEngine(enginePort);
  engine.addImage(template, { user: "1000:1000", home: "/home/sandbox" });
  engine.respond((call) =>
    call.command === boundaryProbeScript()
      ? {
          exitCode: 0,
          stdout: "kernel=4.19.0-gvisor\nuid=1000\nnet=lo \nbash=yes\n",
        }
      : undefined
  );
});
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  // Each test starts on an empty engine, so one's machines never take another's slots.
  await Promise.all(
    [...engine.containers.keys()].map((id) =>
      fetch(`${engine.origin}/v1.47/containers/${id}?force=true&v=true`, {
        method: "DELETE",
      })
    )
  );
});
afterAll(async () => {
  await engine.stop();
});

function ctl(rows?: CallUsage[]): Ctl {
  return {
    market: "in",
    signal: new AbortController().signal,
    account: rows
      ? (usage) => {
          rows.push(usage);
        }
      : undefined,
  };
}

function nextName() {
  names += 1;
  return (0xc0de_0000 + names).toString(16).padStart(32, "0");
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

async function serve(
  options: Partial<Parameters<typeof serveComputeRunner>[0]> = {}
): Promise<{ readonly client: ComputePort; readonly service: ComputeService }> {
  const runner = createRunnerPort(
    { env: { COMPUTE_ENGINE_HOST: engineHost }, fetch, now: () => clock },
    { upgrade: engineUpgradeFor(engineHost) }
  );
  const service = await serveComputeRunner({
    runner,
    secret,
    capacity: { memoryMb: 16_384, machines: 8 },
    admissionWaitMs: 150,
    superviseEveryMs: 3_600_000,
    now: () => clock,
    ...options,
  });
  services.push(service);
  return { client: computePodClient(service.url, secret), service };
}

async function text(source: AsyncIterable<Uint8Array> | null) {
  if (source === null) return null;
  const parts: Uint8Array[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts).toString("utf8");
}

/**
 * An engine that copies into no running machine, as Podman does under gVisor: it copies from inside
 * the container's mount namespace, which there is the sandbox's own, empty one. Its own error.
 */
let copiesRefused = 0;
const refusingCopies: typeof fetch = (input, init) => {
  const copy =
    init?.method === "PUT" &&
    z.string().includes("/archive?").safeParse(input).success;
  if (!copy) return fetch(input, init);
  copiesRefused += 1;
  return Promise.resolve(
    Response.json(
      {
        cause:
          'copier: put: error checking directory "/workspace": mkdir /workspace: read-only file system',
        response: 500,
      },
      { status: 500 }
    )
  );
};

describe("a machine through the service", () => {
  it("is claimed, used and destroyed from an agent copy, and every use is on the ledger", async () => {
    const { client } = await serve();
    const rows: CallUsage[] = [];
    const made = await client.ensure(spec(), ctl(rows));
    expect(made.id).toMatch(/^[0-9a-f]{8}\.[0-9a-f]{64}$/u);
    clock += 60_000;
    await client.write(
      made.id,
      [
        {
          path: "/workspace/in/a.csv",
          content: new TextEncoder().encode("x,y\n1,2\n"),
        },
      ],
      ctl(rows)
    );
    expect(
      await text(await client.read(made.id, "/workspace/in/a.csv", ctl(rows)))
    ).toBe("x,y\n1,2\n");
    const stop = engine.respond((call) =>
      call.command === "wc -l in/a.csv"
        ? { exitCode: 0, stdout: "2 in/a.csv\n" }
        : undefined
    );
    const process = await client.exec(
      made.id,
      { command: "wc -l in/a.csv", workingDirectory: "/workspace", env: {} },
      ctl(rows)
    );
    const [out, , result] = await Promise.all([
      text(process.stdout),
      text(process.stderr),
      process.wait(),
    ]);
    stop();
    expect(out).toBe("2 in/a.csv\n");
    expect(result.outcome).toBe("ok");
    await client.destroy(made.id, ctl(rows));
    // A minute held at 1 CPU and 2 GiB, reported across the calls that followed it, priced.
    const cpu = rows.reduce((sum, row) => sum + (row.cpuSeconds ?? 0), 0);
    const memory = rows.reduce(
      (sum, row) => sum + (row.memoryGbSeconds ?? 0),
      0
    );
    expect(
      rows.every((row) => row.kind === "compute" && row.state === "finished")
    ).toBe(true);
    expect(cpu).toBeCloseTo(60, 0);
    expect(memory).toBeCloseTo(120, 0);
    expect(
      rows.reduce((sum, row) => sum + (computeCostMicros(row) ?? 0), 0)
    ).toBeGreaterThanOrEqual(889);
  });

  it("answers nothing without the secret, as the network would", async () => {
    const { service } = await serve();
    const response = await fetch(`${service.url}${rpcPath}`, {
      method: "POST",
      body: JSON.stringify({ method: "list", args: [], market: "in" }),
    });
    expect(response.status).toBe(404);
  });

  it("hands a command its stdin over the engine's own connection, never in a file or a body", async () => {
    const { client } = await serve();
    const made = await client.ensure(spec(), ctl());
    let heard = "";
    const stop = engine.respond((call) => {
      if (!call.command.startsWith("qpdf --password-file=-")) return undefined;
      heard = Buffer.from(call.stdin).toString("utf8");
      return { exitCode: 0 };
    });
    const password = "correct horse battery staple";
    const process = await client.exec(
      made.id,
      {
        command:
          "qpdf --password-file=- --decrypt -- in/locked.pdf in/open.pdf",
        workingDirectory: "/workspace",
        env: {},
        stdin: new TextEncoder().encode(`${password}\n`),
      },
      ctl()
    );
    expect((await process.wait()).exitCode).toBe(0);
    stop();
    expect(heard).toBe(`${password}\n`);
    expect(JSON.stringify(engine.requests)).not.toContain(password);
    await client.destroy(made.id, ctl());
  });

  it("kills a command's tree when asked, and the command says it was killed", async () => {
    const { client } = await serve();
    const made = await client.ensure(spec(), ctl());
    const stop = engine.respond((call) =>
      call.command === "read line; sleep 600"
        ? { exitCode: 137, delayMs: 400 }
        : undefined
    );
    // On the upgraded connection, which the engine answers at once, so the kill lands mid-command.
    const process = await client.exec(
      made.id,
      {
        command: "read line; sleep 600",
        workingDirectory: "/workspace",
        env: {},
        stdin: new TextEncoder().encode("go\n"),
      },
      ctl()
    );
    const before = engine.requests.length;
    await process.kill();
    expect((await process.wait()).outcome).toBe("killed");
    stop();
    const killed = engine.requests
      .slice(before)
      .some(
        (request) =>
          request.path.endsWith("/exec") &&
          z.looseObject({ Cmd: z.array(z.string()) }).safeParse(request.body)
            .data?.Cmd[3] === "eve-kill-tree"
      );
    expect(killed).toBe(true);
    await client.destroy(made.id, ctl());
  });
});

/** Where a queued claim stands in line, or 0 when it was let in. */
function place(cause: unknown) {
  return cause instanceof MachineQueuedError ? cause.position : 0;
}

describe("admission at every status (HX34)", () => {
  it("puts a claim past the runner's slots in line with its place, and lets it in when one frees", async () => {
    const { client } = await serve({
      capacity: { memoryMb: 16_384, machines: 1 },
    });
    const first = await client.ensure(spec(), ctl());
    const second = spec();
    const queued = await client
      .ensure(second, ctl())
      .catch((cause: unknown) => cause);
    expect(queued).toBeInstanceOf(MachineQueuedError);
    expect(queued instanceof MachineQueuedError ? queued.position : 0).toBe(1);
    await client.destroy(first.id, ctl());
    const admitted = await client.ensure(second, ctl());
    expect(admitted.fresh).toBe(true);
    expect(admitted.queuedMs).toBeGreaterThanOrEqual(0);
    await client.destroy(admitted.id, ctl());
  });

  it("ranks a scheduled claim behind every interactive one in line, and lets it in after them (F75)", async () => {
    const { client } = await serve({
      capacity: { memoryMb: 16_384, machines: 1 },
    });
    const first = await client.ensure(spec(), ctl());
    // A recipe's Monday run comes first, then someone asks for a job now.
    const scheduled = spec({ rank: "scheduled" });
    expect(scheduled.rank).toBe("scheduled");
    expect(
      place(
        await client.ensure(scheduled, ctl()).catch((cause: unknown) => cause)
      )
    ).toBe(1);
    const interactive = spec();
    expect(interactive.rank).toBeUndefined();
    expect(
      place(
        await client.ensure(interactive, ctl()).catch((cause: unknown) => cause)
      )
    ).toBe(1);
    await client.destroy(first.id, ctl());
    // The slot that freed is the interactive claim's, though the scheduled one asked first.
    expect(
      place(
        await client.ensure(scheduled, ctl()).catch((cause: unknown) => cause)
      )
    ).toBe(2);
    const admitted = await client.ensure(interactive, ctl());
    expect(admitted.fresh).toBe(true);
    await client.destroy(admitted.id, ctl());
    const after = await client.ensure(scheduled, ctl());
    expect(after.fresh).toBe(true);
    await client.destroy(after.id, ctl());
  });

  it("writes from inside, as eve's binding does, once the engine refuses to copy into a running machine", async () => {
    const runner = createRunnerPort(
      {
        env: { COMPUTE_ENGINE_HOST: engineHost },
        fetch: refusingCopies,
        now: () => clock,
      },
      { upgrade: engineUpgradeFor(engineHost) }
    );
    const { client } = await serve({ runner });
    const made = await client.ensure(spec(), ctl());
    const before = engine.requests.length;
    await client.write(
      made.id,
      [
        {
          path: "/workspace/in/rates.csv",
          content: new TextEncoder().encode("a,b\n1,2\n"),
        },
        {
          path: "/home/sandbox/notes it's.txt",
          content: new TextEncoder().encode("kept"),
        },
      ],
      ctl()
    );
    // Both copies of that write were refused (the workspace and the home folder), and no later
    // write asks again: every file after goes in from inside.
    expect(copiesRefused).toBe(2);
    await client.write(
      made.id,
      [{ path: "/tmp/empty.txt", content: new Uint8Array(0) }],
      ctl()
    );
    expect(copiesRefused).toBe(2);
    expect(
      await text(await client.read(made.id, "/workspace/in/rates.csv", ctl()))
    ).toBe("a,b\n1,2\n");
    expect(
      await text(
        await client.read(made.id, "/home/sandbox/notes it's.txt", ctl())
      )
    ).toBe("kept");
    expect(
      await text(await client.read(made.id, "/tmp/empty.txt", ctl()))
    ).toBe("");
    const commands = engine.requests
      .slice(before)
      .filter((request) => request.path.endsWith("/exec"))
      .map((request) => JSON.stringify(request.body));
    expect(commands.filter((command) => command.includes("cat >")).length).toBe(
      3
    );
  });

  it("refuses a claim the whole runner could never hold, rather than queue it forever", async () => {
    const { client } = await serve({
      capacity: { memoryMb: 4096, machines: 8 },
    });
    const refused = await client
      .ensure(
        spec({ limits: { ...defaultMachineLimits, memoryMb: 8192 } }),
        ctl()
      )
      .catch((cause: unknown) => cause);
    expect(refused).toBeInstanceOf(MachineRefusedError);
    expect(refused instanceof MachineRefusedError ? refused.refusal : "").toBe(
      "limits_too_high"
    );
  });

  it("counts memory, not only machines", async () => {
    const { client } = await serve({
      capacity: { memoryMb: 3000, machines: 8 },
    });
    const first = await client.ensure(spec(), ctl());
    await expect(client.ensure(spec(), ctl())).rejects.toBeInstanceOf(
      MachineQueuedError
    );
    await client.destroy(first.id, ctl());
  });

  it("takes no new machine while draining, and still serves the ones it has", async () => {
    const { client, service } = await serve();
    const made = await client.ensure(spec(), ctl());
    service.drain();
    await expect(client.ensure(spec(), ctl())).rejects.toBeInstanceOf(
      MachineRefusedError
    );
    expect(await client.read(made.id, "/workspace/none", ctl())).toBeNull();
    await client.destroy(made.id, ctl());
  });
});

describe("placement over a fleet (HX35)", () => {
  it("refuses a machine whose name ranks this runner below second", async () => {
    const fleet = runnersFrom("http://r1:3300,http://r2:3300,http://r3:3300");
    const tags = fleet.map((runner) => runner.tag);
    const asked = spec();
    const third = placementOrder(asked.name, fleet)[2]?.tag ?? "";
    const { client } = await serve({ placement: { self: third, fleet: tags } });
    const refused = await client
      .ensure(asked, ctl())
      .catch((cause: unknown) => cause);
    expect(refused).toBeInstanceOf(MachineRefusedError);
    expect(refused instanceof MachineRefusedError ? refused.refusal : "").toBe(
      "misplaced"
    );
  });
});

describe("the dead-man switch's clock (HX33)", () => {
  it("stops an idle machine on the service's round, and its bill stops where it stopped", async () => {
    const { client, service } = await serve();
    const made = await client.ensure(spec(), ctl());
    clock += defaultMachineLimits.idleMs + 1000;
    const sweep = await service.supervise();
    expect(sweep.ended.map((item) => item.ending)).toContain("idle");
    clock += 3_600_000;
    const rows: CallUsage[] = [];
    expect(await client.find(made.name, ctl(rows))).toMatchObject({
      state: "stopped",
    });
    // The hour after the stop is not on it.
    const cpu = rows.reduce((sum, row) => sum + (row.cpuSeconds ?? 0), 0);
    expect(cpu).toBeLessThan(defaultMachineLimits.idleMs / 1000 + 5);
    await client.destroy(made.id, ctl());
  });
});

/** A project with these differences from a new one. */
const project = (overrides: Partial<MachineProject> = {}): MachineProject => ({
  id: "a".repeat(32),
  generation: 0,
  sealTo: "age1projectpublickey",
  ...overrides,
});

describe("a project's data path (SR9)", () => {
  it("refuses a project where the runner has no vault, rather than keep one unsealed", async () => {
    const { client } = await serve();
    await expect(
      client.ensure(
        spec({
          project: project({ generation: 3, snapshot: "s", openWith: "k" }),
        }),
        ctl()
      )
    ).rejects.toBeInstanceOf(ProjectUnavailableError);
    const made = await client.ensure(spec({ project: project() }), ctl());
    await expect(
      client.saveProject(made.id, { expectGeneration: 0 }, ctl())
    ).rejects.toBeInstanceOf(ProjectUnavailableError);
    await client.destroy(made.id, ctl());
  });

  it("seals a frozen copy, refuses a stale generation, and puts it back into a new machine", async () => {
    const sealed = new Map<string, Uint8Array>();
    const opened: string[] = [];
    const vault: ProjectVault = {
      async open({ snapshot, openWith }) {
        opened.push(openWith);
        const bytes = sealed.get(snapshot);
        if (!bytes || openWith !== "AGE-SECRET-KEY-1TEST") {
          throw new ProjectUnavailableError("unopened");
        }
        return (async function* () {
          yield bytes;
        })();
      },
      async seal({ project: id, generation, sealTo, tar }) {
        expect(sealTo).toBe("age1projectpublickey");
        const parts: Uint8Array[] = [];
        for await (const part of tar) parts.push(part);
        const bytes = new Uint8Array(Buffer.concat(parts));
        const snapshot = `compute/${id}/${String(generation)}`;
        sealed.set(snapshot, bytes);
        return { snapshot, bytes: bytes.byteLength };
      },
    };
    const { client } = await serve({ vault });
    const first = await client.ensure(spec({ project: project() }), ctl());
    await client.write(
      first.id,
      [
        {
          path: "/workspace/out/sum.txt",
          content: new TextEncoder().encode("1234.50"),
        },
      ],
      ctl()
    );
    const saved = await client.saveProject(
      first.id,
      { expectGeneration: 0 },
      ctl()
    );
    expect(saved.generation).toBe(1);
    expect(
      readTar(sealed.get(saved.snapshot) ?? new Uint8Array()).map(
        (entry) => entry.name
      )
    ).toContain("out/sum.txt");
    // The machine is thawed after its frozen copy.
    expect(engine.byName(`compute-${first.name}`)?.state).toBe("running");
    await expect(
      client.saveProject(first.id, { expectGeneration: 0 }, ctl())
    ).rejects.toBeInstanceOf(ProjectGenerationError);
    await client.destroy(first.id, ctl());
    const second = await client.ensure(
      spec({
        project: project({
          generation: 1,
          snapshot: saved.snapshot,
          openWith: "AGE-SECRET-KEY-1TEST",
        }),
      }),
      ctl()
    );
    expect(second.project).toMatchObject({ generation: 1, restored: true });
    expect(
      await text(await client.read(second.id, "/workspace/out/sum.txt", ctl()))
    ).toBe("1234.50");
    // What opened the copy reached the vault and nothing the engine keeps.
    expect(opened).toEqual(["AGE-SECRET-KEY-1TEST"]);
    expect(JSON.stringify(engine.requests)).not.toContain("AGE-SECRET-KEY");
    await client.destroy(second.id, ctl());
  });

  it("never leaves a machine that could not take its project back running empty in its place", async () => {
    const vault: ProjectVault = {
      open: () => Promise.reject(new ProjectUnavailableError("unopened")),
      seal: () => Promise.reject(new Error("unused")),
    };
    const { client } = await serve({ vault });
    const asked = spec({
      project: project({
        generation: 2,
        snapshot: "compute/x/2",
        openWith: "wrong",
      }),
    });
    await expect(client.ensure(asked, ctl())).rejects.toBeInstanceOf(
      ProjectUnavailableError
    );
    expect(engine.byName(`compute-${asked.name}`)).toBeUndefined();
  });
});

describe("what the service says about itself", () => {
  it("counts machines by state and slots, and nothing about whose", async () => {
    const { client } = await serve({
      capacity: { memoryMb: 16_384, machines: 3 },
    });
    const made = await client.ensure(spec(), ctl());
    const health = await client.health(ctl());
    expect(health.machines.running).toBeGreaterThanOrEqual(1);
    expect(health.slots.total).toBe(3);
    // Whether its disk is measured is a yes or no about the runner, never about whose (B2V22).
    expect(Object.keys(health).toSorted()).toEqual([
      "diskUnmeasured",
      "ended",
      "machines",
      "queued",
      "slots",
    ]);
    expect(health.diskUnmeasured).toBe(false);
    const listed = await client.list(ctl());
    expect(listed.find((row) => row.id === made.id)).toMatchObject({
      name: made.name,
    });
    expect(
      z
        .array(
          z.strictObject({
            id: z.string(),
            name: z.string(),
            state: z.string(),
            createdAt: z.number(),
            deadlineAt: z.number(),
            lastUsedAt: z.number(),
            project: z.string().optional(),
          })
        )
        .safeParse(listed).success
    ).toBe(true);
    await client.destroy(made.id, ctl());
  });
});
