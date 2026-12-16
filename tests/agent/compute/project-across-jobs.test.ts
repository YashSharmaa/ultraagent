/**
 * A conversation's project across its code jobs (decisions AD10, HX24, HX61 to HX64), through the
 * code agent's own sandbox wiring (`projectOfJob` into `MachineSandbox`), on real SQL, the
 * runner's real service and an engine that runs nothing. Each job's session state is plain JSON as
 * eve keeps it; what a job's machine made is saved through the compare-and-swap when its session
 * ends; the next job in the conversation starts from it; and a job that continues an earlier one
 * starts from what that one left. Only the framework's `defineSandboxProvider` is stood in for, to
 * hand this test the implementation, and the turn's routing, which no turn is here to give.
 * Made-up conversation and jobs only.
 */
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { SandboxConnection } from "eve/sandbox/provider";
import type * as providerModule from "eve/sandbox/provider";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { MachineSandboxOptions } from "@agent/lib/compute/machine-sandbox";
import { computePodDefinition } from "@adapters/compute/compute-pod/definition";
import { serveComputeRunner } from "@adapters/compute/compute-pod/service";
import type { ComputeService } from "@adapters/compute/compute-pod/service";
import { createRunnerPort } from "@adapters/compute/compute-runner/port";
import { boundaryProbeScript } from "@adapters/compute/compute-runner/scripts";
import { engineUpgradeFor } from "@compose/compute-service";
import { createComposition } from "@compose/stack";
import { secretKeyOfIdentity } from "@core/compute/age-keys";
import type { JsonObject } from "@core/control-plane/types";
import type { ChannelPort } from "@core/ports/channel";
import { plannedAdapter } from "@core/ports/common";
import type { ProjectVault } from "@core/ports/compute";
import type { LlmPort } from "@core/ports/llm";
import type { SearchPort } from "@core/ports/search";
import { backgroundTasks } from "@db/schema/tasks";
import { readProject } from "@db/services/compute-projects";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import { startFakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import type { FakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import { applyTreeSchema } from "../../helpers/living-world";

const template = `registry.example/sandbox@sha256:${"7".repeat(64)}`;
const secret = "projects-test-secret-0123456789abcdef0123";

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
  onSessionEnd(
    context: ReturnType<typeof contextFor>,
    state: JsonObject | null,
    options: { readonly reason: string; readonly signal?: AbortSignal }
  ): Promise<void>;
}

interface Wiring {
  definition?: { environment(options: MachineSandboxOptions): Lifecycle };
  database?: ReturnType<typeof drizzle>;
  serviceUrl: string;
  /** The job whose worker opens the next session. */
  taskId: string;
}

const wiring = vi.hoisted((): Wiring => ({ serviceUrl: "", taskId: "" }));

vi.mock("eve/sandbox/provider", async (importOriginal) => {
  const original = await importOriginal<typeof providerModule>();
  return {
    ...original,
    defineSandboxProvider: (definition: {
      environment(options: MachineSandboxOptions): Lifecycle;
    }) => {
      wiring.definition = definition;
      return { name: "compute-machine" };
    },
  };
});
vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return wiring.database;
  },
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({ taskId: wiring.taskId, kind: "code" }),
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
          features: { ...us.features, codeExecution: true },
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
          COMPUTE_POD_URL: wiring.serviceUrl,
          COMPUTE_POD_SECRET: "projects-test-secret-0123456789abcdef0123",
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

const client = new PGlite();
const database = drizzle(client);
wiring.database = database;

const { projectOfJob } =
  await import("@agent/subagents/code-agent/lib/project");
const { continuesMark } =
  await import("@agent/subagents/code-agent/lib/continues");
await import("@agent/lib/compute/machine-sandbox");

/** eve's own check of a session's state (see `machine-sandbox.test.ts`), from beside its entry. */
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

/** The sealed copies, as the runner's store keeps them, and each key a restore was given. */
const copies = new Map<string, Uint8Array>();
const openedWith: string[] = [];
const sha256Of = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

let engine: FakeDockerEngine;
let service: ComputeService;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  engine = await startFakeDockerEngine();
  engine.addImage(template, { user: "1000:1000", home: "/home/sandbox" });
  engine.respond((call) =>
    call.command === boundaryProbeScript()
      ? {
          exitCode: 0,
          stdout: "kernel=4.19.0-gvisor\nuid=1000\nnet=lo \nbash=yes\n",
        }
      : undefined
  );
  // The store's own sealing is the vault's to test; this one keeps the tar as it came, and refuses
  // a copy whose bytes are not the ones the app recorded, as the real one does.
  const vault: ProjectVault = {
    open({ snapshot, openWith, sha256 }) {
      const bytes = copies.get(snapshot);
      if (!bytes) return Promise.reject(new Error("No such copy."));
      if (sha256 !== undefined && sha256Of(bytes) !== sha256) {
        return Promise.reject(new Error("Not the copy recorded."));
      }
      openedWith.push(openWith);
      return Promise.resolve(
        (async function* () {
          yield bytes;
        })()
      );
    },
    async seal({ project, generation, tar }) {
      const parts: Uint8Array[] = [];
      for await (const part of tar) parts.push(part);
      const bytes = new Uint8Array(Buffer.concat(parts));
      const snapshot = `compute/${project}/g${String(generation)}-${randomBytes(8).toString("hex")}`;
      copies.set(snapshot, bytes);
      return { snapshot, bytes: bytes.byteLength, sha256: sha256Of(bytes) };
    },
  };
  const host = engine.origin.replace("http://", "tcp://");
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
  wiring.serviceUrl = service.url;
});
afterAll(async () => {
  await service.close();
  await engine.stop();
});

let sessions = 0;
function contextFor() {
  sessions += 1;
  return {
    kind: "session" as const,
    storagePath: "",
    resolveProjectPath: (path: string) => path,
    session: {
      id: `project-session-${String(sessions)}`,
      auth: { current: undefined },
    },
  };
}

function lifecycle() {
  if (!wiring.definition) throw new Error("No provider was defined.");
  return wiring.definition.environment({ template, project: projectOfJob });
}

async function conversation() {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: "projects-across-jobs",
    market: "us",
    method: "channel_sender",
    syntheticEmail: "projects-across-jobs@example.invalid",
  });
  const id = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: "projects-across-jobs",
    userId: identity.userId,
    market: "us",
  });
  return { id, userId: identity.userId };
}

async function codeJob(
  chat: { readonly id: string; readonly userId: string },
  assignment: string
) {
  const [row] = await database
    .insert(backgroundTasks)
    .values({
      conversationId: chat.id,
      userId: chat.userId,
      market: "us",
      channel: "telegram",
      subjectHash: "s".repeat(32),
      rootId: "00000000-0000-4000-8000-000000000000",
      kind: "code",
      label: "a total",
      request: "made-up request",
      assignment,
      stepLimit: 10,
      budgetMicros: 100_000,
      traceId: "0".repeat(32),
      deadlineAt: new Date(Date.now() + 3_600_000),
    })
    .returning({ id: backgroundTasks.id });
  if (!row) throw new Error("no task");
  return row.id;
}

async function textAt(connection: SandboxConnection, path: string) {
  const found = await connection.readFile({ path });
  if (found === null) return null;
  return found instanceof Uint8Array
    ? Buffer.from(found).toString("utf8")
    : await new Response(found).text();
}

/** One job's session: its machine, what it finds and writes there, then its end, as eve ends it. */
async function runJob(
  taskId: string,
  artifact: JsonObject,
  write: Readonly<Record<string, string>>
) {
  wiring.taskId = taskId;
  const context = contextFor();
  const { connection, state } = await lifecycle().start(
    context,
    undefined,
    artifact
  );
  const found = await textAt(connection, "/workspace/out/total.txt");
  await connection.writeFiles({
    files: Object.entries(write).map(([path, text]) => ({
      path,
      content: new TextEncoder().encode(text),
    })),
  });
  await lifecycle().onSessionEnd(context, state, { reason: "completed" });
  return { state, found };
}

describe("a conversation's project across its code jobs", () => {
  it("keeps what one job made for the next, and gives a job that continues an earlier one what that one left", async () => {
    const artifact = await lifecycle().prepare({
      isEmpty: true,
      log: () => undefined,
      populate: () => Promise.resolve(),
      templateKey: () => "p".repeat(64),
    });
    const chat = await conversation();

    const first = await codeJob(chat, "Total the statement.");
    const one = await runJob(first, artifact, {
      "/workspace/out/total.txt": "1,234.50",
    });
    // Its state is what eve keeps, and names what its save is offered against.
    expect(isSandboxPreparedArtifact(one.state)).toBe(true);
    expect(one.state).toMatchObject({
      taskId: first,
      project: { generation: 0, baseSnapshotId: null, restored: false },
    });
    expect(one.found).toBeNull();
    const afterFirst = await readProject(database, chat.id);
    expect(afterFirst?.headSnapshotId).toEqual(expect.any(String));

    const second = await codeJob(chat, "Now split it by month.");
    const two = await runJob(second, artifact, {
      "/workspace/out/total.txt": "1,300.00",
    });
    // It started from the first job's files, restored with the project's own key.
    expect(two.found).toBe("1,234.50");
    expect(two.state).toMatchObject({
      taskId: second,
      project: { generation: 1, restored: true },
    });
    expect(secretKeyOfIdentity(openedWith.at(-1) ?? "")).toHaveLength(32);
    const afterSecond = await readProject(database, chat.id);
    expect(afterSecond?.headSnapshotId).not.toBe(afterFirst?.headSnapshotId);

    // A job our code marked as continuing the first starts from what the first left, not the
    // project's newest copy.
    const third = await codeJob(
      chat,
      `Go back to that total. ${continuesMark(first)}`
    );
    const three = await runJob(third, artifact, {});
    expect(three.found).toBe("1,234.50");
    expect(isSandboxPreparedArtifact(three.state)).toBe(true);
  });
});
