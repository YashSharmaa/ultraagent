/**
 * The founders' digest counts every failed job in its window (decision WT14), not just the ones a
 * capped read of their trace ids returned (cold audit 323). Real SQL (PGlite with the tree's
 * schema); every person here is made up.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backgroundTasks } from "@db/schema/tasks";
import { foundersCounts } from "@db/services/founders";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const now = Date.parse("2026-11-17T07:00:00Z");
const since = new Date(now - 24 * 60 * minute);
const failedJobs = 201;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: "founder-made-up",
    market: "in",
    method: "channel_sender",
    syntheticEmail: "founder-made-up@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: "thread-founder-made-up",
    userId: identity.userId,
    market: "in",
  });
  await database.insert(backgroundTasks).values(
    Array.from({ length: failedJobs }, (_, index) => {
      const id = randomUUID();
      return {
        id,
        rootId: id,
        conversationId,
        userId: identity.userId,
        market: "in",
        channel: "telegram",
        subjectHash: "h",
        kind: "research",
        status: "failed",
        label: "label",
        request: "request",
        assignment: "assignment",
        stepLimit: 20,
        deadlineAt: new Date(now + 60 * minute),
        budgetMicros: 1,
        traceId: index.toString(16).padStart(32, "0"),
        updatedAt: new Date(now - (index + 1) * 1000),
      } as const;
    })
  );
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("the founders' digest's failed jobs (cold audit 323)", () => {
  it("counts all 201, and still names only the newest five traces", async () => {
    const counts = await foundersCounts(database, { since });
    expect(counts.failedJobs).toBe(failedJobs);
    expect(counts.failedTraces).toHaveLength(5);
    expect(counts.failedTraces[0]).toBe("0".repeat(32));
  });
});
