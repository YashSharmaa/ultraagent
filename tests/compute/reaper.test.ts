/**
 * The reaper on real SQL (HX64, HX61; SR13, S-COST-5): one holder per cell; an orphan and a machine
 * past its deadline destroyed and counted on `compute.kill`; a project unused for 7 days gone with
 * its copies and key, unless a legal hold covers it; a project's older copies pruned to the newest
 * two; a used project's newest copy refreshed before the bucket's own rule; kept originals past
 * their days removed. A fake runner and an in-memory bucket stand in; made-up data only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import type { BlobEntry } from "@core/ports/blob";
import type { MachineSummary } from "@core/ports/compute";
import type { TelemetryFields } from "@core/ports/telemetry";
import type { CommitOutcome } from "@db/services/compute-projects";
import {
  commitSnapshot,
  noteMachineClaimed,
  noteMachineEnded,
  openMachines,
  openProject,
  readProject,
} from "@db/services/compute-projects";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "../helpers/living-world";

interface Point {
  readonly name: string;
  readonly value: number;
  readonly labels: TelemetryFields;
}
const metrics = vi.hoisted((): Point[] => []);
vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      metric: (name: string, value: number, labels: TelemetryFields = {}) => {
        metrics.push({ name, value, labels });
      },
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
const start = Date.UTC(2026, 10, 10, 12);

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
    externalId: `reaper-${String(people)}`,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `reaper-${String(people)}@example.invalid`,
  });
  return ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `reaper-chat-${String(people)}`,
    userId: identity.userId,
    market: "in",
  });
}

function memoryStore() {
  const objects = new Map<string, { bytes: Uint8Array; modifiedAt: number }>();
  let clock = start;
  const ctlStore = {
    setClock: (at: number) => {
      clock = at;
    },
    objects,
    put: (key: string, bytes: Uint8Array) => {
      objects.set(key, { bytes, modifiedAt: clock });
      return Promise.resolve();
    },
    get: (key: string) => Promise.resolve(objects.get(key)?.bytes),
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
    // The store's own copy, as S3's CopyObject: a hold's `held/` copy (C3A5).
    copy: (from: string, to: string) => {
      const found = objects.get(from);
      if (!found) return Promise.reject(new Error("There is no such object."));
      objects.set(to, { ...found });
      return Promise.resolve();
    },
  };
  return ctlStore;
}

function runner(listed: MachineSummary[]) {
  const destroyed: string[] = [];
  return {
    destroyed,
    port: {
      list: () =>
        Promise.resolve(
          listed.filter((machine) => !destroyed.includes(machine.id))
        ),
      destroy: (id: string) => {
        destroyed.push(id);
        return Promise.resolve();
      },
      // The long jobs' watch looks only where a job is open, and none is here.
      find: () => Promise.resolve(undefined),
      exec: () => Promise.reject(new Error("No command runs here.")),
      read: () => Promise.resolve(null),
      write: () => Promise.resolve(),
      saveProject: () => Promise.reject(new Error("Nothing is saved here.")),
    },
  };
}

const name = (n: number) => n.toString(16).padStart(32, "0");

describe("the reaper", () => {
  it("sweeps on one holder at a time, ends what the app ended and what is overdue, and counts each kill", async () => {
    const chat = await conversation();
    await noteMachineClaimed(database, {
      name: name(1),
      adapter: "compute-pod",
      market: "in",
      conversationId: chat,
      deadlineAt: start - 30 * 60_000,
      at: start - 3 * 3_600_000,
    });
    await noteMachineClaimed(database, {
      name: name(2),
      adapter: "compute-pod",
      market: "in",
      conversationId: chat,
      deadlineAt: start + 3_600_000,
      at: start - 10 * 60_000,
    });
    await noteMachineClaimed(database, {
      name: name(3),
      adapter: "compute-pod",
      market: "in",
      conversationId: chat,
      deadlineAt: start + 3_600_000,
      at: start - 30 * 60_000,
    });
    await noteMachineEnded(database, {
      name: name(3),
      reason: "session_ended",
      at: start - 20 * 60_000,
    });
    const fake = runner([
      {
        id: "pod:1",
        name: name(1),
        state: "running",
        createdAt: start - 3 * 3_600_000,
        deadlineAt: start + 3_600_000,
        lastUsedAt: start,
      },
      {
        id: "pod:3",
        name: name(3),
        state: "running",
        createdAt: start - 20 * 60_000,
        deadlineAt: start + 3_600_000,
        lastUsedAt: start,
      },
      {
        id: "pod:4",
        name: name(4),
        state: "running",
        createdAt: start - 20 * 60_000,
        deadlineAt: start + 3_600_000,
        lastUsedAt: start,
      },
    ]);
    const store = memoryStore();
    const reach = { computeFor: () => fake.port, storeFor: () => store };
    const sweep = {
      cell: "in-1",
      now: start,
      markets: ["in"],
      reach,
      heldConversations: () => Promise.resolve<readonly string[]>([]),
    };
    const first = await sweepCompute({ ...sweep, holder: "agent-1" });
    const second = await sweepCompute({ ...sweep, holder: "agent-2" });
    expect(first.swept).toBe(true);
    expect(second.swept).toBe(false);
    // 1 is past its deadline; the app ended 3, which is still there; 2 was held but is on no runner,
    // so it is gone; 4 the app never recorded, so its runner ends it by its deadline.
    expect(
      fake.destroyed.toSorted((left, right) => left.localeCompare(right))
    ).toEqual(["pod:1", "pod:3"]);
    expect(await openMachines(database, { limit: 10 })).toEqual([]);
    const kills = metrics.filter((point) => point.name === "compute.kill");
    expect(kills.map((point) => point.labels.kind)).toEqual([
      "reaper",
      "reaper",
    ]);
  });

  it("ends a project 7 days after its last use, keeps one a hold covers, and prunes and refreshes copies", async () => {
    const store = memoryStore();
    const old = await conversation();
    const heldChat = await conversation();
    const active = await conversation();
    const projects = await Promise.all(
      [old, heldChat, active].map((id) =>
        openProject(database, {
          conversationId: id,
          ref: projectRefOf(id),
          market: "in",
          now: start,
        })
      )
    );
    for (const [index, id] of [old, heldChat, active].entries()) {
      store.objects.set(`${projectPrefixOf(id)}/g1-0000000000000000`, {
        bytes: Uint8Array.of(index),
        modifiedAt: start,
      });
    }
    let base: string | null = null;
    const activeProject = projects[2];
    if (!activeProject) throw new Error("no project");
    for (let generation = 1; generation <= 4; generation += 1) {
      const key = `${projectPrefixOf(active)}/g${String(generation)}-${"0".repeat(16)}`;
      store.objects.set(key, {
        bytes: Uint8Array.of(generation),
        modifiedAt: start,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each copy builds on the one before.
      const saved: CommitOutcome = await commitSnapshot(database, {
        projectId: activeProject.id,
        baseSnapshotId: base,
        generation,
        objectKey: key,
        bytes: 1,
        unsynced: false,
        at: start + generation,
      });
      base = saved.snapshotId;
    }
    store.objects.set(`${originalsPrefixOf(old)}/fabc/m`, {
      bytes: Uint8Array.of(1),
      modifiedAt: start,
    });
    store.objects.set(`${originalsPrefixOf(heldChat)}/fdef/m`, {
      bytes: Uint8Array.of(1),
      modifiedAt: start,
    });

    // Eight days on, the active project was used yesterday; the other two not since the start.
    const later = start + 8 * day;
    const { touchProject } = await import("@db/services/compute-projects");
    await touchProject(database, {
      projectId: activeProject.id,
      at: later - day,
    });
    store.setClock(later);
    const result = await sweepCompute({
      cell: "in-2",
      holder: "agent-1",
      now: later,
      markets: ["in"],
      reach: { computeFor: () => undefined, storeFor: () => store },
      heldConversations: () => Promise.resolve([heldChat]),
    });
    expect(result.expired).toMatchObject({
      projects: 1,
      pruned: 2,
      refreshed: 1,
      originals: 1,
    });
    expect(await readProject(database, old)).toBeUndefined();
    expect(await readProject(database, heldChat)).toBeDefined();
    expect(
      [...store.objects.keys()].filter((key) =>
        key.startsWith(projectPrefixOf(old))
      )
    ).toEqual([]);
    const activeKeys = [...store.objects.keys()].filter((key) =>
      key.startsWith(projectPrefixOf(active))
    );
    expect(
      activeKeys.toSorted((left, right) => left.localeCompare(right))
    ).toEqual([
      `${projectPrefixOf(active)}/g3-${"0".repeat(16)}`,
      `${projectPrefixOf(active)}/g4-${"0".repeat(16)}`,
    ]);
    expect(store.objects.has(`${originalsPrefixOf(heldChat)}/fdef/m`)).toBe(
      true
    );
    expect(store.objects.has(`${originalsPrefixOf(old)}/fabc/m`)).toBe(false);
    // The head copy was written onto itself, so the bucket's rule counts from today.
    expect(
      store.objects.get(`${projectPrefixOf(active)}/g4-${"0".repeat(16)}`)
        ?.modifiedAt
    ).toBe(later);
  });
});
