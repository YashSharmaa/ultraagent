/**
 * The hourly reaper against what a legal hold keeps and what the schedule promises, on real SQL
 * with a bucket in memory (cold audit 38, 146 and 111): a held project keeps every copy, a held
 * file is written onto itself before the bucket's 7-day rule could take it, and a kept original
 * goes 7 days after it arrived, as the published schedule says, however lately it was used.
 * Made-up people and files.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import type { BlobEntry } from "@core/ports/blob";
import type { CommitOutcome } from "@db/services/compute-projects";
import {
  commitSnapshot,
  openProject,
  touchProject,
} from "@db/services/compute-projects";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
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
const { sweepCompute } = await import("@agent/lib/compute/reaper");
const { projectPrefixOf, projectRefOf } =
  await import("@agent/lib/compute/snapshot");
const { originalsPrefixOf } = await import("@agent/lib/media/originals");

const day = 24 * 3_600_000;
const start = Date.UTC(2026, 10, 1, 12);

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

let people = 0;
async function conversation() {
  people += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: `reaper-held-${String(people)}`,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `reaper-held-${String(people)}@example.invalid`,
  });
  return ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `reaper-held-chat-${String(people)}`,
    userId: identity.userId,
    market: "in",
  });
}

/** A bucket in memory, each object with the time it was last written. */
function memoryStore() {
  const objects = new Map<string, { bytes: Uint8Array; modifiedAt: number }>();
  /** Every key read into this process, so a copy the store makes can be told from one made here. */
  const reads: string[] = [];
  let clock = start;
  return {
    objects,
    reads,
    setClock: (at: number) => {
      clock = at;
    },
    put: (key: string, bytes: Uint8Array) => {
      objects.set(key, { bytes, modifiedAt: clock });
      return Promise.resolve();
    },
    get: (key: string) => {
      reads.push(key);
      return Promise.resolve(objects.get(key)?.bytes);
    },
    // The store's own copy: nothing is read into the caller (S3 CopyObject, `copyFile`).
    copy: (from: string, to: string) => {
      const found = objects.get(from);
      if (!found) return Promise.reject(new Error("There is no such object."));
      objects.set(to, { bytes: found.bytes, modifiedAt: clock });
      return Promise.resolve();
    },
    delete: (key: string) => {
      objects.delete(key);
      return Promise.resolve();
    },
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
    deletePrefix: (prefix: string) => {
      let count = 0;
      for (const key of objects.keys()) {
        if (key.startsWith(`${prefix}/`)) {
          objects.delete(key);
          count += 1;
        }
      }
      return Promise.resolve(count);
    },
  };
}

let cells = 0;
function sweep(input: {
  readonly store: ReturnType<typeof memoryStore>;
  readonly now: number;
  readonly held: readonly string[];
  readonly heldFiles?: readonly string[];
}) {
  cells += 1;
  input.store.setClock(input.now);
  return sweepCompute({
    cell: `in-held-${String(cells)}`,
    holder: "agent-1",
    now: input.now,
    markets: ["in"],
    reach: { computeFor: () => undefined, storeFor: () => input.store },
    heldConversations: () => Promise.resolve(input.held),
    heldFiles: () => Promise.resolve(input.heldFiles ?? []),
  });
}

describe("a project a legal hold covers (cold audit 38)", () => {
  it("keeps every copy of a held project still in use", async () => {
    const store = memoryStore();
    const held = await conversation();
    const project = await openProject(database, {
      conversationId: held,
      ref: projectRefOf(held),
      market: "in",
      now: start,
    });
    let base: string | null = null;
    for (let generation = 1; generation <= 5; generation += 1) {
      const key = `${projectPrefixOf(held)}/g${String(generation)}-${"0".repeat(16)}`;
      store.objects.set(key, {
        bytes: Uint8Array.of(generation),
        modifiedAt: start,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each copy builds on the one before.
      const saved: CommitOutcome = await commitSnapshot(database, {
        projectId: project.id,
        baseSnapshotId: base,
        generation,
        objectKey: key,
        bytes: 1,
        unsynced: false,
        at: start + generation,
      });
      base = saved.snapshotId;
    }
    const now = start + 2 * day;
    await touchProject(database, { projectId: project.id, at: now - day });
    await sweep({ store, now, held: [held] });
    expect(
      [...store.objects.keys()].filter((key) =>
        key.startsWith(projectPrefixOf(held))
      ),
      "a hold's copies were pruned"
    ).toHaveLength(5);
  });
});

describe("a held file against the bucket's 7-day rule (cold audit 146)", () => {
  it("writes a held upload onto itself once it is five days old, and leaves one nobody holds", async () => {
    const store = memoryStore();
    const heldKey = "uploads/held-chat/a.pdf";
    const freeKey = "uploads/free-chat/b.pdf";
    store.objects.set(heldKey, { bytes: Uint8Array.of(1), modifiedAt: start });
    store.objects.set(freeKey, { bytes: Uint8Array.of(2), modifiedAt: start });
    const now = start + 6 * day;
    await sweep({
      store,
      now,
      held: [],
      heldFiles: ["uploads/held-chat"],
    });
    expect(
      store.objects.get(heldKey)?.modifiedAt,
      "the bucket's rule would take a held upload on day 7"
    ).toBe(now);
    expect(store.objects.get(freeKey)?.modifiedAt).toBe(start);
  });
});

describe("a held file's own copy (C3F7)", () => {
  it("copies a held 80 MiB upload under held/ by the store's own copy, once, and nothing nobody holds", async () => {
    const store = memoryStore();
    const heldKey = "uploads/held-big/video.mp4";
    const freeKey = "uploads/free-big/video.mp4";
    const big = new Uint8Array(80 * 1024 * 1024);
    store.objects.set(heldKey, { bytes: big, modifiedAt: start });
    store.objects.set(freeKey, { bytes: big, modifiedAt: start });
    const now = start + 6 * day;
    const first = await sweep({
      store,
      now,
      held: [],
      heldFiles: ["uploads/held-big"],
    });
    expect(
      store.objects.has(`held/${heldKey}`),
      "a held file over 64 MiB had no copy the bucket's rule leaves"
    ).toBe(true);
    expect(store.objects.get(`held/${heldKey}`)?.bytes).toBe(big);
    expect(store.objects.has(`held/${freeKey}`)).toBe(false);
    // Too big to pass through here, and it never did.
    expect(store.reads).not.toContain(heldKey);
    expect(first.expired).toMatchObject({ heldCopies: 1 });
    // The next pass finds the copy, and makes none again.
    const second = await sweep({
      store,
      now: now + day,
      held: [],
      heldFiles: ["uploads/held-big"],
    });
    expect(second.expired).toMatchObject({ heldCopies: 0 });
  });
});

/** A kept original's manifest, as far as the reaper reads it: its arrival. */
function manifest(keptAt: number) {
  return new TextEncoder().encode(JSON.stringify({ keptAt }));
}

describe("a kept original's days (cold audit 111)", () => {
  it("goes 7 days after it arrived even when it was used yesterday", async () => {
    const store = memoryStore();
    const chat = await conversation();
    const now = start + 8 * day;
    const old = `${originalsPrefixOf(chat)}/f-old`;
    const fresh = `${originalsPrefixOf(chat)}/f-new`;
    store.objects.set(`${old}/0`, {
      bytes: Uint8Array.of(1),
      modifiedAt: start,
    });
    // Used yesterday: its manifest was written again then, as a use writes it.
    store.objects.set(`${old}/m`, {
      bytes: manifest(start),
      modifiedAt: now - day,
    });
    store.objects.set(`${fresh}/0`, {
      bytes: Uint8Array.of(2),
      modifiedAt: now - 3 * day,
    });
    store.objects.set(`${fresh}/m`, {
      bytes: manifest(now - 3 * day),
      modifiedAt: now - 3 * day,
    });
    await sweep({ store, now, held: [] });
    expect(
      [...store.objects.keys()].filter((key) => key.startsWith(old)),
      "a file kept past the 7 days from arrival the schedule promises"
    ).toEqual([]);
    expect(
      [...store.objects.keys()].filter((key) => key.startsWith(fresh))
    ).toHaveLength(2);
  });
});
