/**
 * The nightly tidy, through its real job on real SQL with a scripted model (MEM-MERGE-GUARD,
 * MEM-CAP): the stale revert the model proposes is refused and counted as `memory.merge` with a
 * code and a script class, a join of a health line is a day count only, each document read is
 * counted by its size in lines, and the document keeps every line it had. Made-up lines.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { productionComposition } from "@compose/production";
import { memoryEntries } from "@core/rights/memory";
import * as Database from "@db";
import { eqDayCounts } from "@db/schema/eq";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  readMemoryDocument,
  writeMemoryDocument,
} from "@db/services/memory-documents";
import { ensureScope } from "@db/services/scope";
import * as Trace from "@agent/lib/messaging/trace";
import { consolidateMemories } from "@agent/lib/memory/consolidate";
import { accessScopeForUser } from "@shared/identity/access-scope";

const client = new PGlite();
const database = drizzle(client);
const key = "tidy-counts-profile";

/** Thirty-odd lines, past the volume a model reads, two of them a fact that changed. */
const lines = [
  "Priya is vegetarian",
  "Allergic to peanuts",
  "Has a peanut allergy",
  ...Array.from(
    { length: 30 },
    (_, index) => `Prefers aisle seats on long flights, note ${String(index)}`
  ),
  "Priya is not vegetarian",
];

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "tidy-person",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "tidy-person@channel.invalid",
  });
  await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-tidy-person",
    userId: identity.userId,
    market: "dev",
  });
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  await ensureScope(scope);
  await writeMemoryDocument(database, {
    key,
    workspaceId: scope.workspaceId,
    expectedVersion: null,
    content: `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(lines.length - 1)} -->\n${lines
      .map((line, index) => `${String(index)}: ${line}\n`)
      .join("")}`,
  });
});

afterAll(async () => {
  await client.close();
});

describe("the nightly tidy, counted", () => {
  it("refuses the stale revert and the health join, counts each, and keeps every line", async () => {
    const newest = lines.length - 1;
    const llm = {
      complete: () =>
        Promise.resolve({
          text: JSON.stringify({
            merges: [
              { indexes: [0, newest], text: "Priya is vegetarian" },
              { indexes: [1, 2], text: "Has a peanut allergy" },
            ],
          }),
        }),
    };
    // SAFETY: only `llm.complete` is read from a stack on this path.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A made-up stack for one night.
    const stack = { llm } as never;
    const stackFor = vi
      .spyOn(productionComposition, "stackFor")
      .mockReturnValue(stack);
    const counted = vi.spyOn(Trace, "traceMetric");
    const before = await readMemoryDocument(database, key);
    const run = await consolidateMemories(Date.now());
    stackFor.mockRestore();
    expect(run).toMatchObject({ read: 1, merged: 0 });
    expect(counted).toHaveBeenCalledWith("memory.merge", 1, {
      result: "refused_newest",
      class: "latin",
      market: "dev",
    });
    expect(counted).toHaveBeenCalledWith("memory.lines", 1, {
      class: "lt_50",
      market: "dev",
    });
    // The health refusal is never a point, only a day count with a code.
    expect(
      counted.mock.calls.filter(
        ([name, , labels]) =>
          name === "memory.merge" && JSON.stringify(labels).includes("health")
      )
    ).toEqual([]);
    const days = await database
      .select()
      .from(eqDayCounts)
      .where(eq(eqDayCounts.name, "memory.merge"));
    expect(days.map(({ code, count }) => [code, count])).toEqual([
      ["refused_health", 1],
    ]);
    const after = await readMemoryDocument(database, key);
    expect(memoryEntries(after?.content ?? "")).toHaveLength(lines.length);
    expect(after?.content).toBe(before?.content);
    counted.mockRestore();
  });
});
