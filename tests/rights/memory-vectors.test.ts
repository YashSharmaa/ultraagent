/**
 * Memory search's vectors go with their words (MS items 4 and 6; decisions WMS1 to WMS3). Real SQL
 * on PGlite with the tree's schema and the `memory_vectors` table as its schema file defines it,
 * the real `forgetWhatTheyAsked`, the real memory backend and the real services; stood in: only the
 * composition, which hands out the channel and the telemetry hub. A vector here is made up, as an
 * embedder would leave it: the forget needs no model, so none runs. Made-up people and lines.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ConversationRef } from "@core/ports/channel";
import { wordingKey } from "@core/memory-search/text";
import { memoryEntries } from "@core/rights/memory";
import * as schema from "@db/schema";
import { memoryVectors } from "@db/schema/memory-vectors";
import { memoryDocuments } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { writeMemoryDocument } from "@db/services/memory-documents";
import { dbVectorIndex, sweepMemoryVectors } from "@db/services/memory-vectors";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "../helpers/living-world";

interface Point {
  readonly name: string;
  readonly value: number;
  readonly labels: Readonly<Record<string, string>>;
}
interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  points: Point[];
}
const state = vi.hoisted((): Hoisted => ({ points: [] }));

vi.mock("@agent/lib/compute/snapshot", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forgetWorkspacesAbout: () => Promise.resolve(undefined),
}));
vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    stackFor: () => ({
      channel: {
        unsendMany: (_conversation: ConversationRef, ids: readonly string[]) =>
          Promise.resolve({ unsent: ids.length, kept: 0 }),
      },
    }),
    telemetry: {
      metric: (
        name: string,
        value: number,
        labels: Readonly<Record<string, string>> = {}
      ) => {
        state.points.push({ name, value, labels });
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    ledger: {
      record: () => Promise.resolve(),
      require: () => Promise.resolve(),
    },
  },
}));

const { forgetWhatTheyAsked } = await import("@agent/lib/memory/forget");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");

const client = new PGlite();
const database = drizzle(client);
const model = "embedder-under-test";

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // The table as its schema file has it, whether or not the round's migration has landed yet.
  const id = randomUUID();
  const statements: readonly string[] = await generateMigration(
    generateDrizzleJson(schema, id),
    generateDrizzleJson({ ...schema, memoryVectors }, id)
  );
  /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
  for (const statement of statements) await client.exec(statement);
  /* oxlint-enable eslint/no-await-in-loop */
  state.database = database;
}, 120_000);
afterAll(async () => {
  await client.close();
});

async function seedPerson(chat: number) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "in",
    method: "channel_sender",
    syntheticEmail: `person-${String(chat)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "in",
  });
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  const { ensureScope } = await import("@db/services/scope");
  await ensureScope(scope);
  return {
    userId: identity.userId,
    conversationId,
    workspaceId: scope.workspaceId,
    chat,
  };
}

function authFor(me: Awaited<ReturnType<typeof seedPerson>>) {
  return {
    current: messagingAuth({
      userId: me.userId,
      channel: "telegram",
      conversationId: me.conversationId,
      conversation: { channel: "telegram", conversationId: String(me.chat) },
      market: "in",
      route: "tools",
      turnKey: `turn-${randomUUID()}`,
      inboundId: 1n,
      subjectHash: "s".repeat(32),
    }),
    initiator: null,
  };
}

const document = [
  "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->",
  "0: Lives in Indiranagar, Bangalore",
  "1: Kavya is my sister, she lives in Pune [was 2026-09-01: Kavya is my sister, she lives in Mysore]",
  "2: Prefers window seats on flights",
  "",
].join("\n");

/** Every wording of every line, as an embedder would have left them, under one model. */
async function indexAll(key: string, content: string) {
  const wordings = memoryEntries(content).flatMap((entry) =>
    [entry.text].concat(entry.earlier.map(({ text }) => text))
  );
  await dbVectorIndex(database).put(
    wordings.map((text, at) => ({
      subject: key,
      key: wordingKey(text),
      model,
      vector: Float32Array.from([at + 1, 0.5, 0.25]),
      firstSeen: "2026-11-01",
    }))
  );
  return wordings.map((text) => wordingKey(text));
}

async function keysLeft(key: string) {
  return (await dbVectorIndex(database).keys(key)).toSorted();
}

describe("the vector table (MS item 4)", () => {
  it("keeps, replaces and removes a person's rows as the search's index", async () => {
    const me = await seedPerson(83_001);
    const key = `vectors-index-${String(me.chat)}`;
    await writeMemoryDocument(database, {
      key,
      content: document,
      workspaceId: me.workspaceId,
      expectedVersion: null,
    });
    const index = dbVectorIndex(database);
    const keys = await indexAll(key, document);
    expect(keys).toHaveLength(4);
    expect(await index.count(key)).toBe(4);
    const [first] = await index.rows(key, model);
    expect(first?.vector).toBeInstanceOf(Float32Array);
    expect(first?.firstSeen).toBe("2026-11-01");
    // An end the supersede check sets replaces the row, and its first day stays.
    await index.put([
      {
        subject: key,
        key: keys[0] ?? "",
        model,
        vector: Float32Array.from([9, 9, 9]),
        firstSeen: "2026-11-15",
        endedOn: "2026-11-15",
        endedBy: keys[3],
      },
    ]);
    const ended = (await index.rows(key, model)).find(
      (row) => row.key === keys[0]
    );
    expect(ended).toMatchObject({
      endedOn: "2026-11-15",
      endedBy: keys[3],
      firstSeen: "2026-11-01",
    });
    expect([...(ended?.vector ?? [])]).toEqual([9, 9, 9]);
    expect(await index.rows(key, "another-model")).toEqual([]);
    expect(await index.remove(key, [keys[0] ?? ""])).toBe(1);
    expect(await index.remove(key)).toBe(3);
    expect(await index.count(key)).toBe(0);
  });

  it("goes with its document, as an erasure takes it, and takes nothing for a document that is gone", async () => {
    const me = await seedPerson(83_002);
    const key = `vectors-cascade-${String(me.chat)}`;
    await writeMemoryDocument(database, {
      key,
      content: document,
      workspaceId: me.workspaceId,
      expectedVersion: null,
    });
    await indexAll(key, document);
    await database.delete(memoryDocuments).where(eq(memoryDocuments.key, key));
    expect(await dbVectorIndex(database).count(key)).toBe(0);
    // A background embed that finishes after the erasure keeps nothing.
    await indexAll(key, document);
    expect(await dbVectorIndex(database).count(key)).toBe(0);
  });

  it("sweeps the rows of every wording the document no longer holds, keeping a line's older wording", async () => {
    const me = await seedPerson(83_003);
    const key = `vectors-sweep-${String(me.chat)}`;
    await writeMemoryDocument(database, {
      key,
      content: document,
      workspaceId: me.workspaceId,
      expectedVersion: null,
    });
    const keys = await indexAll(key, document);
    const without = document.replace(
      "2: Prefers window seats on flights\n",
      ""
    );
    expect(
      await sweepMemoryVectors(database, { key, content: without })
    ).toEqual({ removed: 1, left: 0 });
    expect(await keysLeft(key)).toEqual(keys.slice(0, 3).toSorted());
    expect(await sweepMemoryVectors(database, { key, content: null })).toEqual({
      removed: 3,
      left: 0,
    });
  });
});

describe("forgetting takes the search copies (MS item 6, WMS3)", () => {
  it("forget it: every wording of the line goes, current and older, the others stay, and the count says so", async () => {
    const me = await seedPerson(83_011);
    const key = `vectors-forget-${String(me.chat)}`;
    await writeMemoryDocument(database, {
      key,
      content: document,
      workspaceId: me.workspaceId,
      expectedVersion: null,
    });
    const keys = await indexAll(key, document);
    state.points.length = 0;
    await forgetWhatTheyAsked({
      key,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: ["Kavya"],
      indexes: [1],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
    });
    const kavya = new Set([
      wordingKey("Kavya is my sister, she lives in Pune"),
      wordingKey("Kavya is my sister, she lives in Mysore"),
    ]);
    const left = await keysLeft(key);
    expect(left.filter((one) => kavya.has(one))).toEqual([]);
    expect(left).toEqual(keys.filter((one) => !kavya.has(one)).toSorted());
    expect(
      state.points
        .filter(
          (point) =>
            point.name === "forget.rows" &&
            point.labels.kind === "search_copies"
        )
        .map((point) => point.value)
    ).toEqual([2]);
  }, 60_000);

  it("a save that takes a line out sweeps its vectors before it returns", async () => {
    const me = await seedPerson(83_012);
    const key = `vectors-save-${String(me.chat)}`;
    const backend = memoryBackendFor(me.workspaceId);
    const written = await backend.write({
      key,
      content: document,
      expectedVersion: null,
      signal: AbortSignal.timeout(10_000),
    });
    await indexAll(key, document);
    await backend.write({
      key,
      content: document.replace("0: Lives in Indiranagar, Bangalore\n", ""),
      expectedVersion: written.version,
      signal: AbortSignal.timeout(10_000),
    });
    expect(await keysLeft(key)).not.toContain(
      wordingKey("Lives in Indiranagar, Bangalore")
    );
    expect(await dbVectorIndex(database).count(key)).toBe(3);
  });
});

describe("every write that takes a line out takes its search copies, not only a turn's (R3BY2)", () => {
  async function seeded(chat: number) {
    const me = await seedPerson(chat);
    const key = `vectors-elsewhere-${String(me.chat)}`;
    await writeMemoryDocument(database, {
      key,
      content: document,
      workspaceId: me.workspaceId,
      expectedVersion: null,
    });
    await indexAll(key, document);
    return { me, key };
  }

  it("a delete on the memory page takes that line's vectors at once", async () => {
    const { me, key } = await seeded(83_021);
    const { deleteTheirEntry } = await import("@db/services/memory-page");
    expect(
      await deleteTheirEntry(
        database,
        accessScopeForUser(`better-auth:${me.userId}`),
        { documentKey: key, index: 2 }
      )
    ).toBe("deleted");
    expect(await keysLeft(key)).not.toContain(
      wordingKey("Prefers window seats on flights")
    );
    expect(await dbVectorIndex(database).count(key)).toBe(3);
  });

  it("a withdrawn consent that takes entries out takes their vectors", async () => {
    const { me, key } = await seeded(83_022);
    const { removeMemoryEntries } = await import("@db/services/retention");
    expect(
      await removeMemoryEntries(database, {
        workspaceId: me.workspaceId,
        drop: (entry) => entry.text.startsWith("Lives in"),
      })
    ).toBe(1);
    expect(await keysLeft(key)).not.toContain(
      wordingKey("Lives in Indiranagar, Bangalore")
    );
    expect(await dbVectorIndex(database).count(key)).toBe(3);
  });

  it("the document service itself sweeps, whoever writes through it", async () => {
    const { me, key } = await seeded(83_023);
    const [row] = await database
      .select({ version: memoryDocuments.version })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.key, key));
    await writeMemoryDocument(database, {
      key,
      content: document.replace("2: Prefers window seats on flights\n", ""),
      workspaceId: me.workspaceId,
      expectedVersion: row?.version ?? 0,
    });
    expect(await keysLeft(key)).not.toContain(
      wordingKey("Prefers window seats on flights")
    );
  });
});
