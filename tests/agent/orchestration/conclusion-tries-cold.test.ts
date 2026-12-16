/**
 * Cold check of the lane a-job-always-concludes (RSA20 to RSA24). Setup copied from
 * conclusion-tries.test.ts.
 *
 * A job always concludes (RSA20 to RSA24; the diagnosis of 4 December, finding 6): a worker left in
 * `judging` whose conclusion never ends is concluded once more by the sweep, counted on its row
 * before that try starts, and ended as failed with an honest line once both tries are spent; one
 * try that never settles holds the tick no longer than its limit, so second looks, deadlines,
 * status lines and redelivery still run; and a job in `judging` past its deadline with nothing
 * concluding it is ended whatever its status. On main the live b6078b4d was concluded again on every
 * tick for over two hours, with no try counted, no move and no later step reached.
 *
 * Made-up people and jobs, on PGlite with the tree's schema and a fake clock (`Date` only: the
 * try's time limit runs on real timers, shortened for the test).
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { MetricLabels } from "@core/ports/telemetry";
import type { ConcludeStage } from "@core/telemetry/counters";
import { backgroundTasks } from "@db/schema/tasks";
import { applyTreeSchema } from "@tests/helpers/living-world";

type Conclude = (
  taskId: string,
  options: {
    readonly canContinue: boolean;
    readonly reached?: ((stage: ConcludeStage) => void) | undefined;
  }
) => Promise<object>;

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  metrics: { name: string; labels: MetricLabels }[];
  failures: string[];
  steps: string[];
  concluded: { taskId: string; canContinue: boolean }[];
  conclude?: Conclude;
}

const state = vi.hoisted((): Hoisted => ({
  metrics: [],
  failures: [],
  steps: [],
  concluded: [],
}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: (name: string, _value: number, labels: MetricLabels = {}) => {
    state.metrics.push({ name, labels });
  },
  logFailure: (where: string) => {
    state.failures.push(where);
  },
  withTrace: <T>(_trace: { readonly traceId: string }, work: () => T) => work(),
  traceSpan: () => undefined,
}));
vi.mock("@agent/lib/orchestration/outcome", async () => {
  const { moveTask } = await import("@db/services/tasks");
  return {
    concludeWorker: (...[taskId, options]: Parameters<Conclude>) => {
      state.concluded.push({ taskId, canContinue: options.canContinue });
      return state.conclude?.(taskId, options) ?? Promise.resolve({});
    },
    // Ends it as the real one does, on the row, and says nothing here: delivery is fan-in's.
    stopWorker: async (
      task: { readonly id: string },
      to: "failed" | "cancelled",
      reason: "worker_died" | "deadline" | "no_answer"
    ) => {
      if (state.database === undefined) throw new Error("No database.");
      const moved = await moveTask(state.database, {
        taskId: task.id,
        to,
        stopReason: reason,
        now: Date.now(),
      });
      return moved !== undefined;
    },
    endFailedWorker: () => Promise.resolve(true),
  };
});
vi.mock("@agent/lib/orchestration/fan-in", () => ({
  deliverIfFinished: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  closeBrowsersOfTask: () => Promise.resolve(),
  noteTo: () => undefined,
  retireWorker: () => Promise.resolve(),
  startQueued: () => {
    state.steps.push("startQueued");
    return Promise.resolve(0);
  },
}));
vi.mock("@agent/lib/orchestration/second-look", () => ({
  endStuckSecondLooks: () => {
    state.steps.push("endStuckSecondLooks");
    return Promise.resolve(0);
  },
  startSecondLooks: () => {
    state.steps.push("startSecondLooks");
    return Promise.resolve(0);
  },
  deliverSecondLooks: () => {
    state.steps.push("deliverSecondLooks");
    return Promise.resolve(0);
  },
}));
vi.mock("@agent/lib/orchestration/status", () => ({
  mostStatusLines: 3,
  saySilence: () => Promise.resolve(),
  silenceMs: 60 * 60_000,
}));

const { sweepTasks } = await import("@agent/lib/orchestration/sweep");
const { readTask } = await import("@db/services/tasks");
const { ensureConversation, provisionChannelIdentity } =
  await import("@db/services/messaging");

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const start = Date.parse("2026-12-04T02:27:00Z");
// SAFETY: the sweep hands `to` only to the mocked control; it is never called here.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's schedule function.
const to = (() => undefined) as never;
/** A try's limit, shortened so a test need not wait 45 s. */
const quick = { recoveryMostMs: 40 } as const;

let count = 0;
let person = { userId: "", conversationId: "" };

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  state.metrics.length = 0;
  state.failures.length = 0;
  state.steps.length = 0;
  state.concluded.length = 0;
  state.conclude = undefined;
  // Each case's sweep reads only its own jobs.
  await database
    .update(backgroundTasks)
    .set({ status: "cancelled", leaseToken: null })
    .where(
      inArray(backgroundTasks.status, [
        "queued",
        "running",
        "waiting_approval",
        "judging",
      ])
    );
  count += 1;
  const chat = `person-conclude-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: chat,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${chat}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${chat}`,
    userId: identity.userId,
    market: "dev",
  });
  person = { userId: identity.userId, conversationId };
});

afterEach(() => {
  vi.useRealTimers();
});

/** A research job whose worker finished and handed back: in `judging`, on the lease its claim gave. */
async function judging(over: {
  readonly progressAt: number;
  readonly deadlineAt: number;
  readonly kind?: string;
}) {
  const id = randomUUID();
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: person.conversationId,
    userId: person.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: `subject-conclude-${String(count)}`,
    originTurnKey: "turn",
    kind: over.kind ?? "research",
    label: "a company",
    request: "a company",
    assignment: "a company",
    grantedTools: [],
    readOnly: true,
    tainted: false,
    stepLimit: 16,
    budgetMicros: 50_000,
    traceId: "0".repeat(32),
    status: "judging",
    leaseToken: randomUUID(),
    attempts: 1,
    progressAt: new Date(over.progressAt),
    deadlineAt: new Date(over.deadlineAt),
  });
  return id;
}

async function row(id: string) {
  const task = await readTask(database, id);
  if (!task) throw new Error("No task.");
  return task;
}

describe("cold: a live conclusion is not ended as spent", () => {
  it("lets the sweep's own try, still running past its cut, finish and answer (a 30 s kind)", async () => {
    const id = await judging({
      progressAt: start,
      deadlineAt: start + 15 * minute,
      kind: "browser",
    });
    let release: (() => void) | undefined;
    state.conclude = (taskId, options) => {
      options.reached?.("begun");
      options.reached?.("judged");
      return new Promise((resolve) => {
        release = () => {
          void (async () => {
            const { moveTask } = await import("@db/services/tasks");
            await moveTask(database, { taskId, to: "done", now: Date.now() });
            resolve({});
          })();
        };
      });
    };
    // Tick 1: stale by its kind, taken for the sweep's try, cut at the limit; the try runs on.
    vi.setSystemTime(start + minute);
    await sweepTasks(to, quick);
    expect(state.concluded).toHaveLength(1);
    // A tick 50 s later (the cron, or a tickSoon sweep): the try is alive and about to finish.
    vi.setSystemTime(start + minute + 50_000);
    await sweepTasks(to, quick);
    // The try then finishes with its answer.
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await row(id)).status).toBe("done");
  });
});

describe("cold: the recovery window", () => {
  it("starts no new recovery once the window has passed, and the rest are the next tick's", async () => {
    const ids = [
      await judging({ progressAt: start, deadlineAt: start + 6 * minute }),
      await judging({ progressAt: start + 1, deadlineAt: start + 6 * minute }),
      await judging({ progressAt: start + 2, deadlineAt: start + 6 * minute }),
    ];
    // Each try uses up the window on the clock, then never settles.
    state.conclude = (_taskId, options) => {
      options.reached?.("begun");
      vi.setSystemTime(Date.now() + 1_000);
      return new Promise(() => undefined);
    };
    vi.setSystemTime(start + 4 * minute);
    await sweepTasks(to, quick);
    expect(state.concluded.map(({ taskId }) => taskId)).toEqual([ids[0]]);
    expect(state.steps).toContain("startQueued");
    // The two left are untouched, still on their own lease, for the next tick.
    const left = await Promise.all(ids.slice(1).map(async (id) => row(id)));
    expect(left.map(({ status }) => status)).toEqual(["judging", "judging"]);
    expect(left.every(({ leaseToken }) => leaseToken !== null)).toBe(true);
    vi.setSystemTime(start + 5 * minute);
    state.concluded.length = 0;
    await sweepTasks(to, quick);
    expect(state.concluded.map(({ taskId }) => taskId)).toEqual([ids[1]]);
  });
});
