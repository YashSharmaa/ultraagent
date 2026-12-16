/**
 * A code job's legs (decision XH2), on a real SQL database: a long job still making progress when
 * its 15-minute leg ends goes on into the next, its task's deadline moved on by a leg, once however
 * often the step runs again, and never past the ceiling its market's status sets from when the job
 * began; a job quiet for a whole leg, a job at its ceiling and a job that is not code are not.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { codeJobCeilingMs } from "@core/control-plane/compute-limits";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { readTask } from "@db/services/tasks";
import { applyTreeSchema } from "../helpers/living-world";

const status = vi.hoisted(() => ({ value: "internal" }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: { markets: { in: { status: status.value } } },
        }),
    },
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { legMs, nextLegOf } = await import("@agent/lib/compute/run-job/legs");

const minute = 60_000;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

let count = 0;
/** A job begun some minutes ago whose leg ends at `deadlineAt`. */
async function job(input: {
  readonly begunMinutesAgo: number;
  readonly deadlineAt: number;
  readonly kind?: string;
}) {
  count += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: `legs-${String(count)}`,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `legs-${String(count)}@example.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `legs-chat-${String(count)}`,
    userId: identity.userId,
    market: "in",
  });
  const id = randomUUID();
  await database.insert(backgroundTasks).values({
    id,
    conversationId,
    userId: identity.userId,
    market: "in",
    channel: "telegram",
    subjectHash: "0".repeat(64),
    rootId: id,
    kind: input.kind ?? "code",
    status: "running",
    label: "Analyse the year",
    request: "analyse the year",
    assignment: "analyse the year",
    stepLimit: 8,
    deadlineAt: new Date(input.deadlineAt),
    budgetMicros: 450_000,
    traceId: "1".repeat(32),
    createdAt: new Date(Date.now() - input.begunMinutesAgo * minute),
  });
  const row = await readTask(database, id);
  if (row === undefined) throw new Error("no task");
  return row;
}

describe("a code job's next leg (XH2)", () => {
  it("moves a progressing job's deadline on by a leg, once however often the step runs again", async () => {
    status.value = "internal";
    const now = Date.now();
    const task = await job({ begunMinutesAgo: 14, deadlineAt: now + minute });
    const moved = await nextLegOf(task, { now, quietMs: 20_000 });
    expect(moved).toBe(now + minute + legMs);
    // The same step again, with the row as it read it: the deadline is not moved twice.
    expect(await nextLegOf(task, { now, quietMs: 20_000 })).toBeUndefined();
    const [row] = await database
      .select({ deadlineAt: backgroundTasks.deadlineAt })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, task.id));
    expect(row?.deadlineAt.getTime()).toBe(now + minute + legMs);
  });

  it("carries on a leg that already ended from now, not from the deadline that passed", async () => {
    const now = Date.now();
    const task = await job({ begunMinutesAgo: 16, deadlineAt: now - minute });
    expect(await nextLegOf(task, { now, quietMs: 5000 })).toBe(now + legMs);
  });

  it("never goes past the ceiling the market's status sets, from when the job began", async () => {
    status.value = "beta";
    const ceiling = codeJobCeilingMs("beta") ?? 0;
    expect(ceiling).toBe(60 * minute);
    const now = Date.now();
    const task = await job({ begunMinutesAgo: 55, deadlineAt: now + minute });
    const moved = await nextLegOf(task, { now, quietMs: 1000 });
    expect(moved).toBeDefined();
    expect(Math.abs((moved ?? 0) - (task.createdAt.getTime() + ceiling))).toBe(
      0
    );
    const atCeiling = await readTask(database, task.id);
    if (atCeiling === undefined) throw new Error("no task");
    expect(await nextLegOf(atCeiling, { now, quietMs: 1000 })).toBeUndefined();
    status.value = "internal";
  });

  it("leaves a job quiet for a whole leg, one with nothing written yet, and one that is not code", async () => {
    const now = Date.now();
    const quiet = await job({ begunMinutesAgo: 14, deadlineAt: now + minute });
    expect(await nextLegOf(quiet, { now, quietMs: legMs })).toBeUndefined();
    expect(await nextLegOf(quiet, { now, quietMs: undefined })).toBeUndefined();
    const research = await job({
      begunMinutesAgo: 5,
      deadlineAt: now + minute,
      kind: "research",
    });
    expect(await nextLegOf(research, { now, quietMs: 1000 })).toBeUndefined();
  });

  it("holds a ceiling at every status a code job runs at, internal included, and none where none runs", () => {
    expect(codeJobCeilingMs("internal")).toBe(8 * 60 * minute);
    expect(codeJobCeilingMs("live")).toBe(30 * minute);
    expect(codeJobCeilingMs("live", "paid")).toBe(120 * minute);
    expect(codeJobCeilingMs("waitlist")).toBeUndefined();
  });
});
