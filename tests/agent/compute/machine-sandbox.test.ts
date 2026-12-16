/**
 * `MachineSandbox`'s lifecycle and connection through the real gate, a runner's real service and
 * its engine adapter, to a Docker Engine that runs nothing. Only the framework's
 * `defineSandboxProvider` is stood in for, to hand this test the implementation it would otherwise
 * keep to itself; the app's records (the task row, the machine's row and the project's commit) are
 * stood in for at their own boundary, since no database is here.
 */
import { createRequire } from "node:module";
import type { SandboxConnection } from "eve/sandbox/provider";
import { z } from "zod";
import type { MachineSandboxOptions } from "@agent/lib/compute/machine-sandbox";
import type { JsonObject } from "@core/control-plane/types";
import type * as snapshots from "@agent/lib/compute/snapshot";
import type * as computeProjects from "@db/services/compute-projects";

type Database = Parameters<typeof computeProjects.noteMachineClaimed>[0];
type Claimed = Parameters<typeof computeProjects.noteMachineClaimed>[1];
type Ended = Parameters<typeof computeProjects.noteMachineEnded>[1];
type Committed = Parameters<typeof snapshots.recordProjectSave>[0];
import type * as providerModule from "eve/sandbox/provider";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createComposition } from "@compose/stack";
import { computePodDefinition } from "@adapters/compute/compute-pod/definition";
import { serveComputeRunner } from "@adapters/compute/compute-pod/service";
import type { ComputeService } from "@adapters/compute/compute-pod/service";
import { createRunnerPort } from "@adapters/compute/compute-runner/port";
import { boundaryProbeScript } from "@adapters/compute/compute-runner/scripts";
import { engineUpgradeFor } from "@compose/compute-service";
import { plannedAdapter } from "@core/ports/common";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import type { SearchPort } from "@core/ports/search";
import type { ProjectVault } from "@core/ports/compute";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import { startFakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import type { FakeDockerEngine } from "@tests/helpers/fake-docker-engine";

const template = `registry.example/sandbox@sha256:${"9".repeat(64)}`;
const secret = "sandbox-test-secret-0123456789abcdef0123";
const enginePort = 58_105;

interface Lifecycle {
  prepare(context: {
    readonly isEmpty: boolean;
    log(message: string): void;
    populate(connection: SandboxConnection): Promise<void>;
    templateKey(identity: JsonObject): string;
  }): Promise<JsonObject>;
  start(
    context: ReturnType<typeof contextFor>,
    options: undefined,
    artifact: JsonObject
  ): Promise<{
    readonly connection: SandboxConnection;
    readonly state: JsonObject;
  }>;
  resume(
    context: ReturnType<typeof contextFor>,
    artifact: JsonObject,
    state: JsonObject
  ): Promise<SandboxConnection>;
  onSessionEnd(
    context: ReturnType<typeof contextFor>,
    state: JsonObject | null,
    options: { readonly reason: string; readonly signal?: AbortSignal }
  ): Promise<void>;
}

interface Harness {
  definition?: { environment(options: MachineSandboxOptions): Lifecycle };
  serviceUrl: string;
  claimed: Claimed[];
  ended: Ended[];
  committed: Committed[];
  /** A session no task's worker opened, as a tool session or a test's own would be. */
  noTask: boolean;
  /** The step lines placed on the job's card. */
  placed: string[];
  /** How long the store takes to give a copy back, then refuse it (S18). */
  openHoldMs: number;
}

const harness = vi.hoisted((): Harness => ({
  serviceUrl: "",
  claimed: [],
  ended: [],
  committed: [],
  noTask: false,
  placed: [],
  openHoldMs: 0,
}));

vi.mock("eve/sandbox/provider", async (importOriginal) => {
  const original = await importOriginal<typeof providerModule>();
  return {
    ...original,
    defineSandboxProvider: (definition: {
      environment(options: MachineSandboxOptions): Lifecycle;
    }) => {
      harness.definition = definition;
      return { name: "compute-machine" };
    },
  };
});

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      id: "task-1",
      conversationId: "conversation-1",
      deadlineAt: new Date(Date.now() + 60 * 60 * 1000),
    }),
}));
vi.mock("@db/services/compute-projects", () => ({
  noteMachineClaimed: (_database: Database, input: Claimed) => {
    harness.claimed.push(input);
    return Promise.resolve();
  },
  noteMachineEnded: (_database: Database, input: Ended) => {
    harness.ended.push(input);
    return Promise.resolve(true);
  },
}));
vi.mock("@agent/lib/compute/snapshot", () => ({
  recordProjectSave: (input: Committed) => {
    harness.committed.push(input);
    return Promise.resolve({ kind: "head", snapshotId: "s-2" });
  },
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () =>
    harness.noTask ? undefined : { taskId: "task-1", kind: "code" },
}));
vi.mock("@agent/lib/orchestration/status", () => ({
  placeJobStep: (_taskId: string, line: string) => {
    harness.placed.push(line);
    return Promise.resolve("card");
  },
}));
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: () =>
    Promise.resolve({
      market: "us",
      route: "deep",
      correlationHash: "abcdef0123456789",
      traceId: "0123456789abcdef0123456789abcdef",
      asDeployment: false,
      work: "job.code",
      population: "founder",
    }),
}));
vi.mock("@compose/production", () => {
  let built: ReturnType<typeof createComposition> | undefined;
  const composition = () => {
    built ??= createComposition({
      file: testPlane((input) => {
        const main = input.stacks.main;
        const us = input.markets.us;
        if (!main || !us) throw new Error("The test plane is not as expected.");
        input.stacks.main = { ...main, compute: ["compute-pod"] };
        input.markets.us = {
          ...us,
          status: "internal",
          features: { ...us.features, codeExecution: false },
        };
      }),
      registry: [
        plannedAdapter<"llm", LlmPort>({
          handling: testHandling("llm-a", "llm"),
        }),
        plannedAdapter<"llm", LlmPort>({
          handling: testHandling("llm-b", "llm"),
        }),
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
        computePodDefinition,
      ],
      readEnv: (name) =>
        ({
          COMPUTE_POD_URL: harness.serviceUrl,
          COMPUTE_POD_SECRET: "sandbox-test-secret-0123456789abcdef0123",
        })[name],
      production: false,
      fetch,
    });
    return built;
  };
  return {
    productionComposition: {
      stackFor: (
        market: string,
        options: { readonly asDeployment?: boolean }
      ) => composition().stackFor(market, options),
      world: () => composition().world(),
    },
  };
});

const { machineNameOf } = await import("@agent/lib/compute/machine-sandbox");

/**
 * eve's own check of a session's state, which it runs on what `start()` returns before it keeps
 * it, and refuses the session over ("returned non-serializable session state"). It is not one of
 * eve's public exports, so it is read from beside the public entry it ships with: if eve moves it,
 * this fails, and the check is looked at again.
 */
const { isSandboxPreparedArtifact } = z
  .object({
    isSandboxPreparedArtifact: z.custom<(state: JsonObject) => boolean>(),
  })
  .parse(
    await import(
      new URL(
        "../../shared/sandbox-provider.js",
        `file://${createRequire(import.meta.url).resolve("eve/sandbox/provider")}`
      ).href
    )
  );

let engine: FakeDockerEngine;
let service: ComputeService;
const sealed = new Map<string, Uint8Array>();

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
  const vault: ProjectVault = {
    // A store that holds a copy, then gives nothing back (S18): no project here is ever opened.
    open: () =>
      new Promise((_resolve, reject) => {
        setTimeout(() => {
          reject(new Error("The store answered 503 SlowDown."));
        }, harness.openHoldMs);
      }),
    async seal({ project, generation, tar }) {
      const parts: Uint8Array[] = [];
      for await (const part of tar) parts.push(part);
      const snapshot = `compute/${project}/g${String(generation)}-0000000000000000`;
      sealed.set(snapshot, new Uint8Array(Buffer.concat(parts)));
      return { snapshot, bytes: 1, sha256: "a".repeat(64) };
    },
  };
  const host = `tcp://127.0.0.1:${String(enginePort)}`;
  service = await serveComputeRunner({
    runner: createRunnerPort(
      { env: { COMPUTE_ENGINE_HOST: host }, fetch, now: Date.now },
      { upgrade: engineUpgradeFor(host) }
    ),
    secret,
    vault,
    node: "dev-vm",
    capacity: { memoryMb: 16_384, machines: 8 },
    superviseEveryMs: 3_600_000,
  });
  harness.serviceUrl = service.url;
});
afterAll(async () => {
  await service.close();
  await engine.stop();
});
beforeEach(() => {
  harness.claimed.length = 0;
  harness.ended.length = 0;
  harness.committed.length = 0;
  harness.placed.length = 0;
  harness.openHoldMs = 0;
});

let sessions = 0;
function contextFor() {
  sessions += 1;
  return {
    kind: "session" as const,
    storagePath: "",
    resolveProjectPath: (path: string) => path,
    session: {
      id: `code-session-${String(sessions)}`,
      auth: { current: undefined },
    },
  };
}

const project = {
  spec: { id: "b".repeat(32), generation: 4, sealTo: "age1projectpublickey" },
  projectId: "project-1",
  baseSnapshotId: null,
  baseSha256: undefined,
};

function lifecycle(withProject: boolean | "restored" = true) {
  if (!harness.definition) throw new Error("No provider was defined.");
  // A project with a copy to put back, which the store is slow to give (S18).
  const restored = {
    ...project,
    spec: {
      ...project.spec,
      snapshot: `compute/${"b".repeat(32)}/g4-${"0".repeat(16)}`,
      openWith: "AGE-SECRET-KEY-1PROJECTSECRET",
    },
  };
  return harness.definition.environment({
    template,
    project:
      withProject === false
        ? undefined
        : () =>
            Promise.resolve(withProject === "restored" ? restored : project),
  });
}

/** What eve's own `populate` does: asks for `$HOME`, then writes the workspace and skill files. */
async function populateLikeEve(connection: SandboxConnection) {
  const probe = await connection.spawn({
    command: String.raw`printf '%s\n' "$HOME"`,
    env: {},
    workingDirectory: "/workspace",
  });
  const home = (await new Response(probe.stdout).text()).trim();
  await connection.writeFiles({
    files: [
      {
        path: "/workspace/README.md",
        content: new TextEncoder().encode("hello"),
      },
      {
        path: `${home}/.agents/skills/xlsx/SKILL.md`,
        content: new TextEncoder().encode("skill"),
      },
    ],
  });
}

async function prepared() {
  return lifecycle().prepare({
    isEmpty: false,
    log: () => undefined,
    populate: populateLikeEve,
    templateKey: () => "k".repeat(64),
  });
}

async function bytesOf(connection: SandboxConnection, path: string) {
  const found = await connection.readFile({ path });
  if (found === null) return null;
  return found instanceof Uint8Array
    ? Buffer.from(found).toString("utf8")
    : await new Response(found).text();
}

describe("a template, at build", () => {
  it("captures the workspace and skill files, answering only eve's question about $HOME", async () => {
    const artifact = await prepared();
    expect(artifact).toMatchObject({ version: 1, template });
    expect(z.string().min(1).safeParse(artifact.seed).success).toBe(true);
    await expect(
      lifecycle().prepare({
        isEmpty: false,
        log: () => undefined,
        populate: async (connection) => {
          await connection.spawn({
            command: "apt-get install -y x",
            env: {},
            workingDirectory: "/workspace",
          });
        },
        templateKey: () => "k".repeat(64),
      })
    ).rejects.toThrow(/image/u);
  });
});

describe("a session's state, as eve keeps it", () => {
  it.each([
    { project: true, task: true },
    { project: false, task: true },
    { project: true, task: false },
    { project: false, task: false },
  ])(
    "is plain JSON with nothing left undefined (project: $project, task: $task), so eve keeps it and the machine can be used",
    async ({ project: withProject, task: withTask }) => {
      harness.noTask = !withTask;
      try {
        const artifact = await prepared();
        const context = contextFor();
        const { state } = await lifecycle(withProject).start(
          context,
          undefined,
          artifact
        );
        expect(isSandboxPreparedArtifact(state)).toBe(true);
        expect(JSON.parse(JSON.stringify(state))).toStrictEqual(state);
        // What its save is offered against, only when there is a project to save to.
        expect("project" in state).toBe(withProject);
        expect("taskId" in state).toBe(withTask);
        await lifecycle().onSessionEnd(context, state, { reason: "deleted" });
      } finally {
        harness.noTask = false;
      }
    }
  );
});

describe("a session's machine", () => {
  it("is claimed with decideMachine's caps, recorded, and seeded with the template's files", async () => {
    const artifact = await prepared();
    const context = contextFor();
    const { connection, state } = await lifecycle().start(
      context,
      undefined,
      artifact
    );
    expect(state).toMatchObject({
      market: "us",
      name: machineNameOf(context.session.id),
      taskId: "task-1",
    });
    expect(harness.claimed).toContainEqual(
      expect.objectContaining({
        name: machineNameOf(context.session.id),
        adapter: "compute-pod",
        projectId: "project-1",
      })
    );
    expect(
      await bytesOf(connection, "/home/sandbox/.agents/skills/xlsx/SKILL.md")
    ).toBe("skill");
    expect(await bytesOf(connection, "/workspace/README.md")).toBe("hello");
    const body = engine.createBodies().at(-1) ?? {};
    // dev-vm, size s: 1 CPU and 2 GiB, decideMachine's internal envelope (HX-D).
    expect(JSON.stringify(body)).toContain('"PidsLimit":1024');
    expect(JSON.stringify(body)).toContain(
      `"Memory":${String(2048 * 1024 * 1024)}`
    );
    await lifecycle().onSessionEnd(context, state, { reason: "deleted" });
  });

  it("runs a command, moves files, and keeps every process alive through stop and close", async () => {
    const artifact = await prepared();
    const context = contextFor();
    const { connection, state } = await lifecycle(false).start(
      context,
      undefined,
      artifact
    );
    const stop = engine.respond((call) =>
      call.command === "python3 -c 'print(6*7)'"
        ? { exitCode: 0, stdout: "42\n" }
        : undefined
    );
    const process = await connection.spawn({
      command: "python3 -c 'print(6*7)'",
      env: {},
      workingDirectory: "/workspace",
    });
    expect(await new Response(process.stdout).text()).toBe("42\n");
    expect((await process.wait()).exitCode).toBe(0);
    stop();
    await connection.writeFiles({
      files: [
        {
          path: "/workspace/out/a.txt",
          content: new TextEncoder().encode("A"),
        },
      ],
    });
    expect(await bytesOf(connection, "/workspace/out/a.txt")).toBe("A");
    expect(await bytesOf(connection, "/workspace/out/none.txt")).toBeNull();
    await connection.removePath({
      path: "/workspace/out",
      recursive: true,
      force: true,
    });
    expect(await bytesOf(connection, "/workspace/out/a.txt")).toBeNull();
    const before = engine.requests.length;
    await connection.stop();
    await connection.close?.();
    expect(engine.requests.length).toBe(before);
    await lifecycle().onSessionEnd(context, state, { reason: "completed" });
  });

  it("pipes stdin as a tool writes it, starting the command when it closes", async () => {
    const artifact = await prepared();
    const context = contextFor();
    const { connection, state } = await lifecycle(false).start(
      context,
      undefined,
      artifact
    );
    let heard = "";
    const stop = engine.respond((call) => {
      if (!call.command.startsWith("qpdf --password-file=-")) return undefined;
      heard = Buffer.from(call.stdin).toString("utf8");
      return { exitCode: 0 };
    });
    const run = await connection.spawn({
      command: "qpdf --password-file=- --decrypt -- in/a.pdf in/b.pdf",
      env: {},
      workingDirectory: "/workspace",
      stdin: true,
    });
    const writer = run.stdin?.getWriter();
    await writer?.write(new TextEncoder().encode("s3cret\n"));
    await writer?.close();
    expect((await run.wait()).exitCode).toBe(0);
    stop();
    expect(heard).toBe("s3cret\n");
    expect(JSON.stringify(engine.requests)).not.toContain("s3cret");
    await lifecycle().onSessionEnd(context, state, { reason: "completed" });
  });

  it("resumes only a machine still there, and never wakes or makes one", async () => {
    const artifact = await prepared();
    const context = contextFor();
    const { state } = await lifecycle(false).start(
      context,
      undefined,
      artifact
    );
    const creates = engine.createBodies().length;
    await lifecycle().resume(context, artifact, state);
    expect(engine.createBodies().length).toBe(creates);
    await lifecycle().onSessionEnd(context, state, { reason: "completed" });
    await expect(lifecycle().resume(context, artifact, state)).rejects.toThrow(
      /gone/u
    );
  });

  it("saves its project at the session's end through the compare-and-swap, then ends", async () => {
    const artifact = await prepared();
    const context = contextFor();
    const { connection, state } = await lifecycle().start(
      context,
      undefined,
      artifact
    );
    await connection.writeFiles({
      files: [
        {
          path: "/workspace/out/total.txt",
          content: new TextEncoder().encode("1,234.50"),
        },
      ],
    });
    await lifecycle().onSessionEnd(context, state, { reason: "completed" });
    const committed = harness.committed.at(-1);
    expect(committed?.saved).toMatchObject({
      generation: 5,
      sha256: "a".repeat(64),
    });
    expect(committed?.saved.snapshot.startsWith("compute/")).toBe(true);
    expect(committed?.restored).toBe(false);
    expect(committed?.taskId).toBe("task-1");
    expect(harness.ended).toContainEqual(
      expect.objectContaining({
        name: machineNameOf(context.session.id),
        reason: "session_ended",
      })
    );
    expect(
      engine.byName(`compute-${machineNameOf(context.session.id)}`)
    ).toBeUndefined();
    // It succeeds when there is nothing left, as eve's retries need.
    await lifecycle().onSessionEnd(context, state, { reason: "completed" });
  });

  it("says on the job's card that it is waiting on storage when a copy is slow to come back, and starts no machine empty (S18, PO5)", async () => {
    const artifact = await prepared();
    const context = contextFor();
    harness.openHoldMs = 5000;
    const creates = engine.createBodies().length;
    await expect(
      lifecycle("restored").start(context, undefined, artifact)
    ).rejects.toThrow(/unavailable/u);
    expect(harness.placed).toContain(
      "Waiting on storage to bring your files back."
    );
    expect(
      engine.byName(`compute-${machineNameOf(context.session.id)}`)
    ).toBeUndefined();
    expect(engine.createBodies().length - creates).toBeLessThanOrEqual(1);
    expect(harness.claimed).toEqual([]);
  }, 20_000);
});
