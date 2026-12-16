/**
 * A browser job that is working is never read as a dead worker before its deadline, on real SQL
 * and a fake clock. Its worker waits on its browser the whole time, so the browser's own steps
 * have to count, and so does time spent waiting on the person. Since decision NL6 every model call
 * and tool call in flight beats every 10 seconds, so a job that stops beating is dead within 90
 * seconds, where it took 10 minutes before. Made-up people and jobs.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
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
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { beginWorkerStep, moveTask, readTask } from "@db/services/tasks";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { workerIsStale } from "@agent/lib/orchestration/sweep";
import { noteChildProgress } from "@agent/lib/orchestration/worker";

const client = new PGlite();
const database = drizzle(client);
const taskId = "00000000-0000-4000-8000-0000000000b1";
const minute = 60_000;
const start = Date.parse("2026-11-07T10:00:00Z");
const browser = workerKinds.browser;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "person-stale",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "person-stale@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-person-stale",
    userId: identity.userId,
    market: "dev",
  });
  await database.insert(backgroundTasks).values({
    id: taskId,
    rootId: taskId,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: "turn",
    kind: "browser",
    label: "a hotel",
    request: "a hotel",
    assignment: "a hotel",
    grantedTools: [],
    readOnly: false,
    tainted: false,
    stepLimit: 16,
    deadlineAt: new Date(start + browser.deadlineMs),
    budgetMicros: 1,
    traceId: "0".repeat(32),
  });
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  await database
    .update(backgroundTasks)
    .set({ status: "running", progressAt: new Date(start) })
    .where(eq(backgroundTasks.id, taskId));
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await client.close();
});

async function task() {
  const row = await readTask(database, taskId);
  if (!row) throw new Error("No task.");
  return row;
}

/** The browser child's own session, which carries its worker as the one that started it. */
async function childAuth(): Promise<Parameters<typeof noteChildProgress>[0]> {
  return { current: null, initiator: taskWorkerAuth(await task()) };
}

describe("a browser job past the old ten minutes", () => {
  it("was read as dead at ten minutes when only the worker's own steps counted", async () => {
    await beginWorkerStep(database, {
      taskId,
      unknownCallMicros: 0,
      now: start,
    });
    expect(workerIsStale(await task(), start + 10 * minute)).toBe(true);
    expect(start + 10 * minute).toBeLessThan(start + browser.deadlineMs);
  });

  it("is never stale before its deadline while its browser keeps beating", async () => {
    await beginWorkerStep(database, {
      taskId,
      unknownCallMicros: 0,
      now: start,
    });
    const auth = await childAuth();
    const killedEarly: number[] = [];
    const beat = 10_000;
    /* oxlint-disable eslint/no-await-in-loop -- Ten seconds of the fake clock after another. */
    for (let at = beat; at < browser.deadlineMs; at += beat) {
      vi.setSystemTime(start + at);
      // A slow page or a long thought is a call in flight, and it beats every 10 seconds (NL6).
      await noteChildProgress(auth);
      if (workerIsStale(await task(), Date.now() + beat - 1)) {
        killedEarly.push(at);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(killedEarly).toEqual([]);
  });

  it("does not count the time it waited on the person", async () => {
    // It asked at one minute, and they answered at twelve.
    await moveTask(database, {
      taskId,
      to: "waiting_approval",
      now: start + minute,
    });
    await moveTask(database, {
      taskId,
      to: "running",
      now: start + 12 * minute,
      deadlineAt: new Date(start + 22 * minute),
    });
    expect(workerIsStale(await task(), start + 12 * minute + 20_000)).toBe(
      false
    );
  });

  it("is found within 90 seconds once the browser has really gone quiet", async () => {
    const auth = await childAuth();
    vi.setSystemTime(start + 3 * minute);
    await noteChildProgress(auth);
    expect(workerIsStale(await task(), start + 3 * minute + 20_000)).toBe(
      false
    );
    expect(
      workerIsStale(await task(), start + 3 * minute + browser.staleAfterMs)
    ).toBe(true);
    // The sweep comes round each minute, so the threshold and one round are within 90 seconds.
    expect(browser.staleAfterMs + minute).toBeLessThanOrEqual(90_000);
  });

  it("notes nothing for a session that is not a worker's", async () => {
    expect(await noteChildProgress({ current: null, initiator: null })).toBe(
      false
    );
  });
});
