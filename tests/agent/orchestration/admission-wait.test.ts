/**
 * OR-ADMISSION-WAIT's deterministic parts on real SQL (orchestration area 6 (d), (f) and (g);
 * BG4-C; decisions PJ). Each case fails on main:
 *
 * - (f) four questions left past their own deadline, then a new job: claimed at once. On main the
 *   four held all four of the person's places, so the job queued and failed on its own deadline.
 * - (d) a part queued for 5 minutes still gets its kind's full 6 minutes from its first claim, and
 *   the deadline sweep leaves a part nobody has claimed alone until its creation's cap. On main it
 *   had 1 minute left, and a deep backlog failed parts on "deadline" they never ran against.
 * - (g) an India research ask of 4 parts at the old $0.25 ceiling is refused with the number of
 *   parts the money holds, 2. On main it started 4 parts of 56,250 micros, two calls each.
 *
 * Made-up people and jobs, on PGlite with the tree's schema.
 */
import { taskRecovery } from "@config/settings";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { jobWords } from "@tests/helpers/job-words";
import type { SpendConfig } from "@core/control-plane/types";
import { workerKinds } from "@core/orchestration/kinds";
import type { TaskLimits } from "@core/orchestration/limits";
import { partsMoneyHolds } from "@core/orchestration/limits";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  claimTask,
  createTask,
  listPastDeadline,
  listQueuedTasks,
  readTask,
  requeueWorker,
} from "@db/services/tasks";
import { applyTreeSchema } from "../../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const start = Date.parse("2026-11-13T09:00:00Z");
const research = workerKinds.research;

/** The market's defaults (`taskLimitsSchema`), four workers a person. */
const limits: TaskLimits = {
  workersPerPerson: 4,
  workersPerMarket: 200,
  openPerPerson: 10,
  chatHeadroom: 0.1,
  minBudgetMicros: 10_000,
  stepMarginMicros: 10_000,
};

/** India's day ceiling before N11 (decision SS6), where a job was let have $0.225. */
const indiaOld: SpendConfig = {
  ceilingMicros: 250_000,
  window: "day",
  degradeAt: 0.8,
  degradeRoutes: { coordinator: "memory", deep: "memory" },
  unknownCallMicros: 5000,
};

let count = 0;
let person = { userId: "", conversationId: "", subjectHash: "" };

beforeAll(async () => {
  await applyTreeSchema(client, database);
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  count += 1;
  const chat = `person-admission-${String(count)}`;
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
  person = {
    userId: identity.userId,
    conversationId,
    subjectHash: `subject-admission-${String(count)}`,
  };
});

/** A research job as `start_task` writes one: its deadline from now, its kind's budget a part. */
async function job(
  label: string,
  now: number,
  options: {
    readonly parts?: readonly string[];
    readonly ceiling?: SpendConfig;
  } = {}
) {
  return createTask(database, {
    conversationId: person.conversationId,
    userId: person.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: person.subjectHash,
    kind: "research",
    label,
    ...jobWords({
      request: `please look into ${label}`,
      assignment: `Look into ${label}.`,
      parts: options.parts,
    }),
    vouchedHosts: [],
    grantedTools: ["web_search", "finish_task"],
    readOnly: true,
    tainted: false,
    stepLimit: research.stepLimit,
    deadlineAt: new Date(now + research.deadlineMs),
    askedMicros:
      research.budgetMicros * Math.max(1, options.parts?.length ?? 1),
    ceiling: options.ceiling,
    limits,
    traceIdFor: () => `trace-${label}`,
    now,
  });
}

/**
 * Its row as the database writes it at `now`: the row's creation is the database's own clock, which
 * a fake clock here does not move, so it is set to the moment the job was started.
 */
async function started(label: string, now: number) {
  const created = await job(label, now);
  if (created.outcome !== "created") throw new Error("not created");
  await database
    .update(backgroundTasks)
    .set({ createdAt: new Date(now) })
    .where(eq(backgroundTasks.rootId, created.root.id));
  return created.root;
}

describe("(f) a question past its own deadline holds no worker place", () => {
  it("claims a new job at once behind four questions left overnight", async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Four jobs in order, each claimed and left asking. */
    for (const index of [1, 2, 3, 4]) {
      const task = await started(`question ${String(index)}`, start);
      expect(
        await claimTask(database, { taskId: task.id, limits, now: start })
      ).toBeDefined();
      await database
        .update(backgroundTasks)
        .set({ status: "waiting_approval" })
        .where(eq(backgroundTasks.id, task.id));
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const morning = start + 10 * 60 * minute;
    const fresh = await started("the morning's ask", morning);
    const claimed = await claimTask(database, {
      taskId: fresh.id,
      limits,
      now: morning,
    });
    expect(claimed?.status).toBe("running");
  });

  it("still holds the place of a question whose deadline is ahead", async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Four jobs in order, each asking them now. */
    for (const index of [1, 2, 3, 4]) {
      const task = await started(`asking ${String(index)}`, start);
      await claimTask(database, { taskId: task.id, limits, now: start });
      await database
        .update(backgroundTasks)
        .set({ status: "waiting_approval" })
        .where(eq(backgroundTasks.id, task.id));
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const fresh = await started("a fifth ask", start + minute);
    expect(
      await claimTask(database, {
        taskId: fresh.id,
        limits,
        now: start + minute,
      })
    ).toBeUndefined();
    expect((await readTask(database, fresh.id))?.status).toBe("queued");
  });
});

describe("(d) a queued part's clock starts at its first claim", () => {
  it("gives a part queued for 5 minutes its kind's full 6 minutes", async () => {
    const task = await started("a queued part", start);
    const at = start + 5 * minute;
    const claimed = await claimTask(database, {
      taskId: task.id,
      limits,
      now: at,
    });
    expect(claimed?.deadlineAt.getTime()).toBe(at + research.deadlineMs);
  });

  it("caps the clock at its creation plus twice its kind's deadline", async () => {
    const task = await started("a long-queued part", start);
    const at = start + 9 * minute;
    const claimed = await claimTask(database, {
      taskId: task.id,
      limits,
      now: at,
    });
    expect(claimed?.deadlineAt.getTime()).toBe(start + 2 * research.deadlineMs);
  });

  it("never moves a deadline earlier, and moves none on a later claim", async () => {
    const task = await started("a claimed part", start);
    const first = await claimTask(database, {
      taskId: task.id,
      limits,
      now: start + minute,
    });
    expect(first?.deadlineAt.getTime()).toBe(
      start + minute + research.deadlineMs
    );
    // Its worker died, and it was taken up again with the fresh deadline the sweep gives.
    const fresh = new Date(start + 3 * minute + research.deadlineMs);
    await requeueWorker(database, {
      taskId: task.id,
      now: start + 3 * minute,
      deadlineAt: fresh,
    });
    const again = await claimTask(database, {
      taskId: task.id,
      limits,
      now: start + 4 * minute,
    });
    expect(again?.attempts).toBe(2);
    expect(again?.deadlineAt.getTime()).toBe(fresh.getTime());
  });

  it("leaves a part nobody has claimed off the deadline sweep until its creation's cap", async () => {
    const task = await started("a backlog's tail", start);
    const listed = async (now: number) =>
      (
        await listPastDeadline(database, {
          now: new Date(now),
          limit: 500,
          judgingQuietMs: taskRecovery.judgingQuietMs,
        })
      )
        .map(({ id }) => id)
        .includes(task.id);
    expect(await listed(start + 7 * minute)).toBe(false);
    expect(await listed(start + 2 * research.deadlineMs - 1000)).toBe(false);
    expect(await listed(start + 2 * research.deadlineMs + 1000)).toBe(true);
  });

  it("still sweeps a claimed part past its deadline", async () => {
    const task = await started("a running part", start);
    await claimTask(database, { taskId: task.id, limits, now: start });
    const past = start + research.deadlineMs + minute;
    const late = await listPastDeadline(database, {
      now: new Date(past),
      limit: 500,
      judgingQuietMs: taskRecovery.judgingQuietMs,
    });
    expect(late.map(({ id }) => id)).toContain(task.id);
  });
});

describe("(d) the founder backlog, replayed through the real queue", () => {
  /**
   * One founder at `internal` holds four 6-part research jobs and a fifth: 30 workers, 4 running and
   * 26 queued (orchestration improvements 6.1, Q1). Each part runs 65 seconds once claimed. Every
   * five seconds of a fake clock, finished parts end, the deadline sweep runs (`listPastDeadline`,
   * as `sweepTasks` reads it), and queued parts are claimed oldest first (`listQueuedTasks`, as
   * `startQueued` does). Counts what ended on "deadline".
   */
  it("fails none of the 26 queued parts on a deadline they never ran against", async () => {
    const runMs = 65_000;
    const jobs = await Promise.all(
      [1, 2, 3, 4, 5].map((index) =>
        job(`backlog ${String(index)}`, start, {
          parts: ["1", "2", "3", "4", "5", "6"].map(
            (part) => `part ${part} of ${String(index)}`
          ),
        })
      )
    );
    const parts = jobs.flatMap((created) =>
      created.outcome === "created" ? created.workers : []
    );
    expect(parts).toHaveLength(30);
    // In the order they were made, a millisecond apart, as the queue reads them.
    for (const [index, part] of parts.entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each its own moment.
      await database
        .update(backgroundTasks)
        .set({ createdAt: new Date(start + index) })
        .where(eq(backgroundTasks.id, part.id));
    }
    const ids = new Set(parts.map(({ id }) => id));
    const claimedAt = new Map<string, number>();
    let deadlineFailures = 0;
    let finished = 0;
    /* oxlint-disable eslint/no-await-in-loop -- A fake clock, one tick at a time. */
    for (
      let now = start;
      now <= start + 20 * minute && finished + deadlineFailures < 30;
      now += 5000
    ) {
      for (const [id, at] of claimedAt) {
        if (now - at < runMs) continue;
        const moved = await database
          .update(backgroundTasks)
          .set({ status: "done", finishedAt: new Date(now) })
          .where(eq(backgroundTasks.id, id))
          .returning({ status: backgroundTasks.status });
        if (moved.length > 0) finished += 1;
        claimedAt.delete(id);
      }
      for (const late of await listPastDeadline(database, {
        now: new Date(now),
        limit: 500,
        judgingQuietMs: taskRecovery.judgingQuietMs,
      })) {
        if (!ids.has(late.id)) continue;
        await database
          .update(backgroundTasks)
          .set({ status: "failed", stopReason: "deadline" })
          .where(eq(backgroundTasks.id, late.id));
        claimedAt.delete(late.id);
        deadlineFailures += 1;
      }
      const queued = await listQueuedTasks(database, 25);
      for (const next of queued) {
        if (!ids.has(next.id)) continue;
        const claimed = await claimTask(database, {
          taskId: next.id,
          limits,
          now,
        });
        if (claimed) claimedAt.set(claimed.id, now);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect({ deadlineFailures, finished }).toEqual({
      deadlineFailures: 0,
      finished: 30,
    });
  }, 60_000);
});

describe("(g) no more parts at once than the money holds", () => {
  it("refuses an India research ask of 4 parts at $0.25, naming 2", async () => {
    const created = await job("four banks", start, {
      parts: ["bank one", "bank two", "bank three", "bank four"],
      ceiling: indiaOld,
    });
    expect(created).toEqual({
      outcome: "refused",
      reason: "ceiling",
      mostParts: 2,
    });
    // Nothing was written or put aside.
    const rows = await database
      .select({ id: backgroundTasks.id })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.subjectHash, person.subjectHash));
    expect(rows).toHaveLength(0);
  });

  it("starts the 2 parts that fit, each with three calls or more", async () => {
    const created = await job("two banks", start, {
      parts: ["bank one", "bank two"],
      ceiling: indiaOld,
    });
    expect(created.outcome).toBe("created");
    if (created.outcome !== "created") return;
    expect(created.workers).toHaveLength(2);
    for (const worker of created.workers) {
      expect(
        Math.floor(worker.budgetMicros / research.firstStepMicros)
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it("leaves a job its own reservation holds as it was, at India's $0.60 and with no ceiling", async () => {
    const atToday = await job("four banks today", start, {
      parts: ["one", "two", "three", "four"],
      ceiling: { ...indiaOld, ceilingMicros: 600_000 },
    });
    expect(atToday.outcome).toBe("created");
    const unlimited = await job("six banks", start, {
      parts: ["1", "2", "3", "4", "5", "6"],
    });
    expect(unlimited.outcome).toBe("created");
  });

  it("holds n_max = max(1, ⌊left / (3 · c₁)⌋) for every kind that takes parts", () => {
    for (const kind of ["research", "browser", "connector", "code"] as const) {
      const row = workerKinds[kind];
      // A job's own reservation always holds its parts (decision CC8's first-call estimates).
      for (const parts of [2, 3, 4, 5, 6]) {
        expect(
          partsMoneyHolds({
            leftMicros: row.budgetMicros * parts,
            parts,
            firstStepMicros: row.firstStepMicros,
            stepMarginMicros: limits.stepMarginMicros,
          }).outcome
        ).toBe("granted");
      }
    }
    expect(
      partsMoneyHolds({
        leftMicros: 50_000,
        parts: 3,
        firstStepMicros: 26_000,
        stepMarginMicros: 10_000,
      })
    ).toEqual({ outcome: "refused", mostParts: 1 });
  });
});
