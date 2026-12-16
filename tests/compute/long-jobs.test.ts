/**
 * Long jobs watched from outside their machine (decisions HX165 and HX166), on real SQL with a
 * stand-in compute port whose look answers as the real script prints: the card moves with the
 * job's numbers at least once a minute; a change they sent mid-run is handed in, and a job that
 * does not read changes is stopped for it; the project is saved as the job's own copy every 10
 * minutes, at the generation the runner says, and never from a machine that should have started
 * from the job's copy and did not; a replacement machine picks up only its own task's live jobs.
 * The scripts themselves run for real in a separate harness (W01).
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import * as Database from "@db";
import type { BlobEntry } from "@core/ports/blob";
import {
  ProjectGenerationError,
  defaultMachineLimits,
} from "@core/ports/compute";
import type {
  ExecRequestInput,
  Machine,
  MachineFile,
} from "@core/ports/compute";
import { computeJobs } from "@db/schema/compute-projects";
import { backgroundTasks } from "@db/schema/tasks";
import { noteMachineClaimed } from "@db/services/compute-projects";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { addTaskChange } from "@db/services/tasks";
import { applyTreeSchema } from "../helpers/living-world";

vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  },
}));

const client = new PGlite();
const database = drizzle(client);
const watch = await import("@agent/lib/compute/workspace/watch");
const records = await import("@agent/lib/compute/workspace/records");
const snapshot = await import("@agent/lib/compute/snapshot");

const minute = 60_000;
const start = Date.now();

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

function memoryStore() {
  const objects = new Map<string, { bytes: Uint8Array; modifiedAt: number }>();
  return {
    objects,
    put(key: string, bytes: Uint8Array) {
      objects.set(key, { bytes, modifiedAt: Date.now() });
      return Promise.resolve();
    },
    get: (key: string) => Promise.resolve(objects.get(key)?.bytes),
    list: (prefix: string) =>
      Promise.resolve(
        [...objects]
          .filter(([key]) => key.startsWith(`${prefix}/`))
          .map(([key, value]): BlobEntry => ({
            key,
            bytes: value.bytes.length,
            modifiedAt: value.modifiedAt,
          }))
      ),
  };
}

const ctl = { market: "in", signal: AbortSignal.timeout(60_000) };

/** What a stand-in command prints, as a stream. */
function text(value: string) {
  return {
    async *[Symbol.asyncIterator]() {
      yield new TextEncoder().encode(value);
    },
  };
}

/** A card that takes every line and shows none: what a test of a look that is not about it uses. */
function ignorePlace() {
  return Promise.resolve();
}

/** A stand-in port: the look prints what `jobs` says, as the real script would. */
function machinePort(input: {
  jobs: { name: string; state: string; reads?: boolean; progress?: string }[];
  mark?: object;
  saveFails?: number;
  /** The one machine this port has: every other job's is gone, as on a runner of its own. */
  name?: string;
}) {
  const commands: string[] = [];
  const writes: MachineFile[] = [];
  const saves: number[] = [];
  let generation = 0;
  let failing = input.saveFails ?? 0;
  const machine: Machine = {
    id: "compute-pod~a.m1",
    name: "0".repeat(32),
    state: "running",
    createdAt: start,
    deadlineAt: start + 3_600_000,
    fresh: false,
    boundary: "gvisor",
    egress: "deny-all",
    limits: defaultMachineLimits,
    queuedMs: 0,
  };
  return {
    commands,
    writes,
    saves,
    port: {
      find: (name: string) =>
        Promise.resolve(
          input.name === undefined || input.name === name ? machine : undefined
        ),
      exec: (_id: string, request: ExecRequestInput) => {
        commands.push(request.command);
        const out = request.command.includes("for d in */")
          ? input.jobs
              .map(
                (job) =>
                  `${job.name}\t${job.state}\t${job.reads === true ? "1" : "0"}\t${job.progress ?? ""}\n`
              )
              .join("")
          : request.command.includes("command.sh")
            ? "4242\n"
            : "";
        return Promise.resolve({
          id: "exec",
          stdout: text(out),
          stderr: text(""),
          wait: () =>
            Promise.resolve({
              exitCode: 0,
              outcome: "ok" as const,
              durationMs: 5,
              stdoutBytes: out.length,
              stderrBytes: 0,
              droppedBytes: 0,
            }),
          kill: () => Promise.resolve(),
        });
      },
      read: (_id: string, path: string) => {
        const written = writes.findLast((file) => file.path === path);
        if (written)
          return Promise.resolve(
            text(new TextDecoder().decode(written.content))
          );
        return Promise.resolve(
          path.endsWith(".oi-machine.json") && input.mark
            ? text(JSON.stringify(input.mark))
            : null
        );
      },
      write: (_id: string, files: readonly MachineFile[]) => {
        writes.push(...files);
        return Promise.resolve();
      },
      saveProject: (_id: string, request: { expectGeneration: number }) => {
        if (failing > 0) {
          failing -= 1;
          return Promise.reject(
            new ProjectGenerationError(request.expectGeneration, generation)
          );
        }
        if (request.expectGeneration !== generation) {
          return Promise.reject(
            new ProjectGenerationError(request.expectGeneration, generation)
          );
        }
        generation += 1;
        saves.push(generation);
        return Promise.resolve({
          generation,
          snapshot: `compute/x/g${String(generation)}-${randomUUID().replaceAll("-", "").slice(0, 16)}`,
          bytes: 1000 * generation,
          sha256: "a".repeat(64),
        });
      },
    },
    setGeneration(value: number) {
      generation = value;
    },
  };
}

let count = 0;
/** A code job running on a machine claimed some minutes ago, with its project. */
async function runningJob(claimedMinutesAgo: number) {
  count += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: `long-${String(count)}`,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `long-${String(count)}@example.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `long-chat-${String(count)}`,
    userId: identity.userId,
    market: "in",
  });
  const taskId = randomUUID();
  await database.insert(backgroundTasks).values({
    id: taskId,
    conversationId,
    userId: identity.userId,
    market: "in",
    channel: "telegram",
    subjectHash: "0".repeat(64),
    rootId: taskId,
    kind: "code",
    status: "running",
    label: "Sort the year's receipts",
    request: "sort the receipts",
    assignment: "sort the receipts",
    stepLimit: 10,
    deadlineAt: new Date(start + 3 * 3_600_000),
    budgetMicros: 1_000_000,
    traceId: "1".repeat(32),
  });
  await snapshot.projectForJob({ conversationId, market: "in", taskId });
  const name = randomUUID().replaceAll("-", "");
  await noteMachineClaimed(database, {
    name,
    adapter: "compute-pod",
    market: "in",
    conversationId,
    taskId,
    deadlineAt: start + 3_600_000,
    at: start - claimedMinutesAgo * minute,
  });
  return { conversationId, taskId, name };
}

function reachOf(
  port: ReturnType<typeof machinePort>["port"],
  store: ReturnType<typeof memoryStore>
) {
  return { computeFor: () => port, storeFor: () => store };
}

describe("the look", () => {
  it("reads each job's state and its progress as numbers only", () => {
    const seen = watch.parseJobsLook(
      [
        "run-abc\trunning\t0\t340/1000",
        "run-def\texit:0\t1\tsay hello to the model",
        "run-ghi\tvanished\t0\t",
        "../escape\trunning\t0\t1/2",
        "run-xyz\tweird\t0\t",
      ].join("\n")
    );
    expect(seen).toEqual([
      {
        folder: ".jobs/run-abc",
        state: "running",
        exitCode: undefined,
        readsChanges: false,
        progress: { done: 340, total: 1000, percent: 34 },
      },
      {
        folder: ".jobs/run-def",
        state: "exited",
        exitCode: 0,
        readsChanges: true,
        progress: undefined,
      },
      {
        folder: ".jobs/run-ghi",
        state: "vanished",
        exitCode: undefined,
        readsChanges: false,
        progress: undefined,
      },
    ]);
  });

  it("keeps why a job was stopped, whatever its group said on the way out", () => {
    const before = {
      v: 1 as const,
      taskId: randomUUID(),
      rootId: randomUUID(),
      folder: ".jobs/run-abc",
      state: "changed" as const,
      startedAt: start,
      updatedAt: start,
      changesSeen: 1,
      resumes: 0,
    };
    const next = watch.nextRecord({
      before,
      seen: {
        folder: ".jobs/run-abc",
        state: "exited",
        exitCode: 143,
        readsChanges: false,
      },
      taskId: before.taskId,
      rootId: before.rootId,
      changes: 1,
      now: start + minute,
    });
    expect(next.state).toBe("changed");
    expect(next.exitCode).toBe(143);
  });
});

describe("the watch", () => {
  it("moves a running job's card with its numbers, and at least once a minute", async () => {
    const job = await runningJob(2);
    const machine = machinePort({
      name: job.name,
      jobs: [{ name: "run-abc", state: "running", progress: "340/1000" }],
    });
    const store = memoryStore();
    const placed: string[] = [];
    const place = (taskId: string, line: string) => {
      if (taskId === job.taskId) placed.push(line);
      return Promise.resolve();
    };
    const reach = reachOf(machine.port, store);
    await watch.watchLongJobs({ now: start, reach, place });
    await watch.watchLongJobs({ now: start + 30_000, reach, place });
    await watch.watchLongJobs({ now: start + 61_000, reach, place });
    expect(placed).toEqual([
      "Running the longer part of it: 340 of 1,000 done.",
      "Running the longer part of it: 340 of 1,000 done.",
    ]);
    const key = records.jobRecordKey({
      conversationId: job.conversationId,
      taskId: job.taskId,
      folder: ".jobs/run-abc",
    });
    const record = await records.readJobRecord(store, key, ctl);
    expect(record).toMatchObject({
      state: "running",
      progress: { done: 340 },
      placedAt: start + 61_000,
    });
  });

  it("hands a change in, and stops a job that does not read changes so the change is taken in", async () => {
    const job = await runningJob(1);
    const machine = machinePort({
      name: job.name,
      jobs: [
        { name: "run-one", state: "running" },
        { name: "run-two", state: "running", reads: true },
      ],
    });
    const store = memoryStore();
    const reach = reachOf(machine.port, store);
    const place = ignorePlace;
    await watch.watchLongJobs({ now: start, reach, place });
    await addTaskChange(database, {
      taskId: job.taskId,
      // Their words, framed as theirs where their turn is read (registry batch 7b, PRG238).
      change: framedFromPerson("only Q3"),
      now: start + 10_000,
    });
    await watch.watchLongJobs({ now: start + 20_000, reach, place });
    const changed = machine.writes.filter((file) =>
      file.path.endsWith("/change")
    );
    expect(
      changed.map((file) => [file.path, new TextDecoder().decode(file.content)])
    ).toEqual([
      ["/workspace/.jobs/run-one/change", "only Q3\n"],
      ["/workspace/.jobs/run-two/change", "only Q3\n"],
    ]);
    const stops = machine.commands.filter((command) =>
      command.includes('> "$d/why"')
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]).toContain("run-one");
    const one = await records.readJobRecord(
      store,
      records.jobRecordKey({
        conversationId: job.conversationId,
        taskId: job.taskId,
        folder: ".jobs/run-one",
      }),
      ctl
    );
    const two = await records.readJobRecord(
      store,
      records.jobRecordKey({
        conversationId: job.conversationId,
        taskId: job.taskId,
        folder: ".jobs/run-two",
      }),
      ctl
    );
    expect([
      one?.state,
      one?.changesSeen,
      two?.state,
      two?.changesSeen,
    ]).toEqual(["changed", 1, "running", 1]);
  });

  it("saves the project as the job's own copy every 10 minutes while it runs, and not between", async () => {
    const job = await runningJob(11);
    const machine = machinePort({
      name: job.name,
      jobs: [{ name: "run-long", state: "running", progress: "10%" }],
      mark: { start: "empty", generation: 0, at: start },
    });
    const store = memoryStore();
    const reach = reachOf(machine.port, store);
    const place = ignorePlace;
    const first = await watch.watchLongJobs({ now: start, reach, place });
    const second = await watch.watchLongJobs({
      now: start + minute,
      reach,
      place,
    });
    const third = await watch.watchLongJobs({
      now: start + 11 * minute,
      reach,
      place,
    });
    expect([first.checkpoints, second.checkpoints, third.checkpoints]).toEqual([
      1, 0, 1,
    ]);
    expect(machine.saves).toEqual([1, 2]);
    const [row] = await database
      .select()
      .from(computeJobs)
      .where(eq(computeJobs.taskId, job.taskId));
    // The job's own copy is its newest save, and the job is still open.
    expect(row?.resultSnapshotId).not.toBeNull();
    expect(row?.endedAt).toBeNull();
  });

  it("never saves over a job's copy from a machine that should have started from it and did not, or that left no mark", async () => {
    const job = await runningJob(30);
    const check = (port: ReturnType<typeof machinePort>["port"]) =>
      watch.checkpointJob({
        compute: port,
        machine: "m",
        market: "in",
        taskId: job.taskId,
        ctl,
      });
    // A machine with no start mark is never saved while it runs: its session's own save would fail.
    expect(await check(machinePort({ jobs: [] }).port)).toBe("unmarked");
    // A first save, from a machine that rightly started empty, gives the job a copy of its own.
    const empty = machinePort({
      jobs: [],
      mark: { start: "empty", generation: 0, at: start },
    });
    expect(await check(empty.port)).toBe("saved");
    const unrestored = machinePort({
      jobs: [],
      mark: { start: "unrestored", generation: 3, at: start },
    });
    expect(await check(unrestored.port)).toBe("unrestored");
  });

  it("lets a machine save over its job's copy by the mark its start left in its home", async () => {
    const job = await runningJob(40);
    const first = machinePort({
      jobs: [],
      mark: { start: "empty", generation: 0, at: start },
    });
    expect(
      await watch.checkpointJob({
        compute: first.port,
        machine: "m",
        market: "in",
        taskId: job.taskId,
        ctl,
      })
    ).toBe("saved");
    const next = machinePort({ jobs: [] });
    next.setGeneration(1);
    await watch.markMachineStart(
      next.port,
      "m",
      { start: "restored", generation: 1 },
      ctl
    );
    expect(next.writes.map((file) => file.path)).toEqual([
      "/home/sandbox/.oi-machine.json",
    ]);
    expect(
      await watch.checkpointJob({
        compute: next.port,
        machine: "m",
        market: "in",
        taskId: job.taskId,
        ctl,
      })
    ).toBe("saved");
    expect(next.saves).toEqual([2]);
  });

  it("speaks to a job's folder only in quoted words, and starts a picked-up job in a group of its own", () => {
    const stop = watch.stopScript(".jobs/run-abc", "changed");
    expect(stop).toContain("d='/workspace/.jobs/run-abc'");
    expect(stop).toContain('kill -TERM -- "-$p"');
    const resume = watch.resumeScript(".jobs/run-abc");
    // A simple command sent to the background, so its id is setsid's own and so its group's.
    expect(resume).toMatch(
      /\|\| exit 3; JOB_DIR="\$d" JOB_RESUMED=1 setsid bash -c /u
    );
    expect(resume).not.toMatch(/&& JOB_DIR/u);
    const look = watch.jobsLookScript();
    expect(look.startsWith("cd /workspace/.jobs 2>/dev/null || exit 0;")).toBe(
      true
    );
    expect(look).toContain('case "$d" in ""|*[!a-z0-9-]*) continue;; esac;');
  });

  it("saves at the generation the runner says when an earlier save moved its machine on", async () => {
    const machine = machinePort({ jobs: [], saveFails: 0 });
    machine.setGeneration(4);
    const saved = await watch.saveProjectAtLatest(machine.port, "m", 0, ctl);
    expect(saved.generation).toBe(5);
  });
});

describe("picking up after a lost machine", () => {
  it("starts again only this task's jobs that were running, and says so on its card", async () => {
    const job = await runningJob(0);
    const store = memoryStore();
    const other = randomUUID();
    const write = (taskId: string, folder: string, state: "running" | "done") =>
      records.writeJobRecord(
        store,
        records.jobRecordKey({
          conversationId: job.conversationId,
          taskId,
          folder,
        }),
        {
          v: 1,
          taskId,
          rootId: taskId,
          folder,
          state,
          startedAt: start,
          updatedAt: start,
          changesSeen: 0,
          resumes: 0,
        },
        ctl
      );
    await write(job.taskId, ".jobs/run-mine", "running");
    await write(job.taskId, ".jobs/run-finished", "done");
    await write(other, ".jobs/run-theirs", "running");
    const machine = machinePort({ jobs: [] });
    const placed: string[] = [];
    const resumed = await watch.resumeLostJobs({
      compute: machine.port,
      machine: "m",
      store,
      conversationId: job.conversationId,
      taskId: job.taskId,
      ctl,
      place: (_taskId, line) => {
        placed.push(line);
        return Promise.resolve();
      },
    });
    expect(resumed).toBe(1);
    expect(machine.commands).toHaveLength(1);
    expect(machine.commands[0]).toContain("/workspace/.jobs/run-mine");
    expect(machine.commands[0]).toContain("JOB_RESUMED=1");
    expect(placed).toEqual([
      "Picked up where it got to: its machine had stopped.",
    ]);
    const mine = await records.readJobRecord(
      store,
      records.jobRecordKey({
        conversationId: job.conversationId,
        taskId: job.taskId,
        folder: ".jobs/run-mine",
      }),
      ctl
    );
    expect([mine?.state, mine?.resumes]).toEqual(["running", 1]);
  });
});
