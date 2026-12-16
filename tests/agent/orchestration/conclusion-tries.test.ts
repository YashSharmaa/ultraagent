/**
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
import { taskRecovery } from "@config/settings";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, inArray } from "drizzle-orm";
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
import { closeCounterLabels } from "@core/telemetry/counters";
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
const { claimConclusion, listPastDeadline, readTask, takeRetry } =
  await import("@db/services/tasks");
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

/** A conclusion that reaches the judge's answer and then never settles, as b6078b4d's passes did. */
const neverSettles: Conclude = (_taskId, options) => {
  options.reached?.("begun");
  options.reached?.("judged");
  return new Promise(() => undefined);
};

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
    kind: "research",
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

function conclusionPoints() {
  return state.metrics
    .filter(({ name }) => name === "task.requeue")
    .map(({ labels }) => ({ outcome: labels.outcome, stage: labels.stage }));
}

/** Every label is on its name's list, as the hub would leave it. */
function closedAsWritten() {
  for (const point of state.metrics) {
    const closed = closeCounterLabels(point.name, point.labels);
    expect({ name: point.name, notAllowed: closed.notAllowed }).toEqual({
      name: point.name,
      notAllowed: 0,
    });
    expect(closed.offList).toBe(0);
  }
}

describe("a conclusion that never settles", () => {
  it("holds the tick no longer than its limit, and every step after recovery still runs", async () => {
    const id = await judging({
      progressAt: start,
      deadlineAt: start + 6 * minute,
    });
    state.conclude = neverSettles;
    vi.setSystemTime(start + 4 * minute);
    const tick = await sweepTasks(to, quick);
    expect(tick.recovered).toBe(1);
    expect(state.concluded).toEqual([{ taskId: id, canContinue: false }]);
    expect(state.steps).toEqual([
      "endStuckSecondLooks",
      "startSecondLooks",
      "deliverSecondLooks",
      "startQueued",
    ]);
    // The try was counted on its row before it began: its lease is gone and its progress is now.
    const after = await row(id);
    expect(after.status).toBe("judging");
    expect(after.leaseToken).toBeNull();
    expect(after.progressAt?.getTime()).toBe(start + 4 * minute);
    expect(conclusionPoints()).toEqual([
      { outcome: "conclude", stage: "begun" },
      { outcome: "conclude", stage: "judged" },
      { outcome: "cut", stage: "judged" },
    ]);
    expect(state.failures).toEqual(["task recovery cut"]);
    closedAsWritten();
  });

  it("ends the row as failed after two tries, and is never concluded a third time", async () => {
    const id = await judging({
      progressAt: start,
      deadlineAt: start + 6 * minute,
    });
    state.conclude = neverSettles;
    vi.setSystemTime(start + 4 * minute);
    await sweepTasks(to, quick);
    // Inside its kind's stale time the sweep's own try is left alone.
    vi.setSystemTime(start + 5 * minute);
    await sweepTasks(to, quick);
    expect(state.concluded).toHaveLength(1);
    expect((await row(id)).status).toBe("judging");
    // Stale again: both tries are spent, and it ends with the line for a job lost partway through.
    vi.setSystemTime(start + 8 * minute);
    state.metrics.length = 0;
    await sweepTasks(to, quick);
    expect(state.concluded).toHaveLength(1);
    const ended = await row(id);
    expect(ended.status).toBe("failed");
    expect(ended.stopReason).toBe("worker_died");
    expect(conclusionPoints()).toEqual([
      { outcome: "spent", stage: undefined },
    ]);
    // And nothing after: an ended row is no one's to recover.
    vi.setSystemTime(start + 20 * minute);
    await sweepTasks(to, quick);
    expect(state.concluded).toHaveLength(1);
    closedAsWritten();
  });
});

describe("a job caught mid-conclusion by a restart", () => {
  it("is concluded on the next tick past its stale time, and counted to the stage it reached", async () => {
    const id = await judging({
      progressAt: start,
      deadlineAt: start + 6 * minute,
    });
    state.conclude = async (taskId, options) => {
      options.reached?.("begun");
      options.reached?.("judged");
      const { moveTask } = await import("@db/services/tasks");
      await moveTask(database, { taskId, to: "done", now: Date.now() });
      options.reached?.("moved");
      return {};
    };
    vi.setSystemTime(start + 4 * minute);
    await sweepTasks(to, quick);
    expect(state.concluded).toEqual([{ taskId: id, canContinue: false }]);
    expect((await row(id)).status).toBe("done");
    expect(conclusionPoints().at(-1)).toEqual({
      outcome: "concluded",
      stage: "moved",
    });
    expect(state.failures).toEqual([]);
  });
});

describe("a job in judging past its deadline", () => {
  it("is ended when nothing has concluded it for a while, whatever its status", async () => {
    const id = await judging({
      progressAt: start,
      deadlineAt: start + 6 * minute,
    });
    vi.setSystemTime(start + 12 * minute);
    const late = await listPastDeadline(database, {
      now: new Date(Date.now()),
      limit: 25,
      judgingQuietMs: taskRecovery.judgingQuietMs,
    });
    expect(late.map((task) => task.id)).toContain(id);
    // Recovery leaves it (a stale time longer than the test's clock), so the deadline step must.
    await sweepTasks(to, { ...quick, staleAfterMs: 60 * minute });
    expect(state.concluded).toEqual([]);
    const ended = await row(id);
    expect(ended.status).toBe("failed");
    expect(ended.stopReason).toBe("worker_died");
    expect(conclusionPoints()).toEqual([{ outcome: "late", stage: undefined }]);
    closedAsWritten();
  });

  it("is left to finish while it is being concluded now", async () => {
    const id = await judging({
      progressAt: start + 7 * minute,
      deadlineAt: start + 6 * minute,
    });
    vi.setSystemTime(start + 8 * minute);
    const late = await listPastDeadline(database, {
      now: new Date(Date.now()),
      limit: 25,
      judgingQuietMs: taskRecovery.judgingQuietMs,
    });
    expect(late.map((task) => task.id)).not.toContain(id);
    await sweepTasks(to, quick);
    expect((await row(id)).status).toBe("judging");
  });
});

describe("the conclusion claim", () => {
  it("is one sweep's: a second claim at the same moment takes nothing", async () => {
    const id = await judging({
      progressAt: start,
      deadlineAt: start + 6 * minute,
    });
    const now = start + 4 * minute;
    const staleBefore = new Date(now - 3 * minute);
    expect(
      await claimConclusion(database, { taskId: id, now, staleBefore })
    ).toBe("taken");
    expect(
      await claimConclusion(database, { taskId: id, now, staleBefore })
    ).toBeUndefined();
    // Stale again, the spent try is the only answer, once.
    const later = now + 4 * minute;
    const laterBefore = new Date(later - 3 * minute);
    expect(
      await claimConclusion(database, {
        taskId: id,
        now: later,
        staleBefore: laterBefore,
      })
    ).toBe("spent");
    expect(
      await claimConclusion(database, {
        taskId: id,
        now: later,
        staleBefore: laterBefore,
      })
    ).toBeUndefined();
  });

  it("starts afresh for a retry, which gets a lease of its own", async () => {
    const id = await judging({
      progressAt: start,
      deadlineAt: start + 6 * minute,
    });
    await database
      .update(backgroundTasks)
      .set({ leaseToken: null })
      .where(eq(backgroundTasks.id, id));
    expect(await takeRetry(database, { taskId: id, now: start })).toBe(true);
    const retried = await row(id);
    expect(retried.status).toBe("running");
    expect(retried.leaseToken).not.toBeNull();
  });
});
