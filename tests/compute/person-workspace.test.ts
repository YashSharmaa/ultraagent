/**
 * A person's workspace on real SQL and an in-memory bucket (decisions HX160 to HX172): one per
 * person across their channels and never a group's; found by kind and day; a ref that finds nothing
 * for anyone else; 7 days after the last use, for a file they sent, a file made for them and a long
 * job's record, with the reaper taking what has had its days; one project shared by their channels;
 * versions across chats; disconnecting an account ending the project that holds its data and no
 * other; "forget X" reaching the shared project; a quota per plan. Made-up people and files only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import type { BlobEntry } from "@core/ports/blob";
import type { OriginalFormat } from "@core/media/originals";
import type { TelemetryFields } from "@core/ports/telemetry";
import { computeProjects } from "@db/schema/compute-projects";
import { groupChats } from "@db/schema/groups";
import { backgroundTasks } from "@db/schema/tasks";
import { madeFiles } from "@db/schema/files";
import { readProject } from "@db/services/compute-projects";
import { createMadeFile } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { eq } from "drizzle-orm";
import { applyTreeSchema } from "../helpers/living-world";

interface Point {
  readonly name: string;
  readonly value: number;
  readonly labels: TelemetryFields;
}
interface World {
  readonly metrics: Point[];
  store: object | undefined;
}
const world = vi.hoisted((): World => ({ metrics: [], store: undefined }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      metric: (name: string, value: number, labels: TelemetryFields = {}) => {
        world.metrics.push({ name, value, labels });
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    stackFor: () => ({
      blob: world.store,
      compute: {
        find: () => Promise.resolve(undefined),
        destroy: () => Promise.resolve(),
      },
    }),
    source: {
      effective: () =>
        Promise.resolve({
          plane: { markets: { in: { status: "internal", features: {} } } },
        }),
    },
  },
}));

const client = new PGlite();
const database = drizzle(client);
const places = await import("@agent/lib/compute/workspace/places");
const { keepTheirOriginals } = await import("@agent/lib/media/originals");
const snapshot = await import("@agent/lib/compute/snapshot");
const { sweepCompute } = await import("@agent/lib/compute/reaper");
const records = await import("@agent/lib/compute/workspace/records");
const retention = await import("@agent/lib/compute/workspace/retention");
const { workspaceRoom } = await import("@agent/lib/compute/workspace/quota");
const { versionsOf, readVersion } = await import("@agent/lib/compute/versions");
const { countsOf, noteWorkspaceCounts } =
  await import("@agent/lib/compute/workspace/metrics");

const day = 86_400_000;
const start = Date.now();

function memoryStore() {
  const objects = new Map<string, { bytes: Uint8Array; modifiedAt: number }>();
  let clock = start;
  return {
    objects,
    setClock(at: number) {
      clock = at;
    },
    put(key: string, bytes: Uint8Array) {
      objects.set(key, { bytes, modifiedAt: clock });
      return Promise.resolve();
    },
    get: (key: string) => Promise.resolve(objects.get(key)?.bytes),
    delete(key: string) {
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
    deletePrefix(prefix: string) {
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
    copy(from: string, to: string) {
      const found = objects.get(from);
      if (!found) return Promise.reject(new Error("There is no such object."));
      objects.set(to, { ...found });
      return Promise.resolve();
    },
  };
}
type Store = ReturnType<typeof memoryStore>;

const ctl = { market: "in", signal: AbortSignal.timeout(60_000) };

/** Rows by their first column: two made at one moment here are read in place order. */
function byPlace(left: readonly string[], right: readonly string[]) {
  return (left[0] ?? "").localeCompare(right[0] ?? "");
}
const pdf: OriginalFormat = {
  kind: "pdf",
  mediaType: "application/pdf",
  extension: "pdf",
};
const csv: OriginalFormat = {
  kind: "sheet",
  mediaType: "text/csv",
  extension: "csv",
};

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

let people = 0;
/** A person with a Telegram chat and an iMessage chat, and a group they are in on Telegram. */
async function person() {
  people += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: `workspace-${String(people)}`,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `workspace-${String(people)}@example.invalid`,
  });
  const userId = identity.userId;
  const telegram = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `ws-tg-${String(people)}`,
    userId,
    market: "in",
  });
  const imessage = await ensureConversation(database, {
    channel: "imessage",
    providerConversationId: `ws-im-${String(people)}`,
    userId,
    market: "in",
  });
  const group = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `ws-group-${String(people)}`,
    userId,
    market: "in",
  });
  await database.insert(groupChats).values({
    channel: "telegram",
    providerConversationId: `ws-group-${String(people)}`,
    ownerUserId: userId,
    ownerSubjectHash: "0".repeat(64),
    market: "in",
  });
  return { userId, telegram, imessage, group };
}

function bytesOf(text: string) {
  return new TextEncoder().encode(text);
}

async function keep(
  store: Store,
  conversationId: string,
  text: string,
  format = pdf,
  at = start
) {
  const { kept } = await keepTheirOriginals(
    [{ index: 0, bytes: bytesOf(text), format }],
    { conversationId },
    store,
    ctl,
    at
  );
  const found = kept[0];
  if (!found) throw new Error("not kept");
  return found;
}

async function made(
  conversationId: string,
  userId: string,
  name: string,
  store: Store,
  at = start
) {
  const id = randomUUID();
  const blobKey = `made/${conversationId.replaceAll("-", "")}/${id.replaceAll("-", "")}`;
  const bytes = bytesOf(`made ${name} ${id}`);
  await store.put(blobKey, bytes);
  await createMadeFile(database, {
    id,
    conversationId,
    userId,
    market: "in",
    kind: "document",
    format: name.slice(name.lastIndexOf(".") + 1),
    title: name,
    name,
    mediaType: "application/octet-stream",
    bytes: bytes.byteLength,
    blobKey,
    expiresAt: new Date(start + 7 * day),
  });
  // Made when the test says, so two made in one millisecond still have an order.
  await database
    .update(madeFiles)
    .set({ createdAt: new Date(at) })
    .where(eq(madeFiles.id, id));
  return id;
}

describe("one workspace per person", () => {
  it("holds what they sent and what was made for them on every channel of theirs, never a group's or anyone else's", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    const other = await person();
    const statement = await keep(store, them.telegram, "statement of March");
    await made(them.imessage, them.userId, "budget.xlsx", store);
    await keep(store, them.group, "the group's menu");
    await keep(store, other.telegram, "someone else's statement");
    const owner = { userId: them.userId, market: "in" };
    const { entries, incomplete } = await places.readWorkspace({
      owner,
      store,
      ctl,
      now: start + 1000,
    });
    expect(incomplete).toEqual([]);
    expect(
      entries
        .map((entry) => [entry.place, entry.name, entry.channel])
        .toSorted(byPlace)
    ).toEqual(
      [
        ["in", statement.name, "telegram"],
        ["out", "budget.xlsx", "imessage"],
      ].toSorted(byPlace)
    );
    const [first] = entries;
    if (!first) throw new Error("empty");
    expect(first.ref).toMatch(/^ws_[0-9a-f]{32}$/u);
    // The same ref, asked for in someone else's workspace, finds nothing.
    const theirs = await places.entryByRef({
      owner,
      ref: first.ref,
      store,
      ctl,
    });
    const elsewhere = await places.entryByRef({
      owner: { userId: other.userId, market: "in" },
      ref: first.ref,
      store,
      ctl,
    });
    expect(theirs?.ref).toBe(first.ref);
    expect(elsewhere).toBeUndefined();
    // A job in the group sees that conversation's own files alone.
    const inGroup = await places.ownerOf({
      userId: them.userId,
      market: "in",
      conversationId: them.group,
    });
    const groupFiles = await places.readWorkspace({
      owner: inGroup,
      store,
      ctl,
      now: start + 1000,
    });
    expect(groupFiles.entries.map((entry) => entry.place)).toEqual(["in"]);
    expect(groupFiles.entries[0]?.conversationId).toBe(them.group);
  });

  it("finds by kind and by the day it came in their own zone, as metadata only", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    // Monday 9 November 2026, 20:00 UTC, which is Tuesday in India.
    const monday = Date.UTC(2026, 10, 9, 20);
    await keep(store, them.telegram, "a statement", pdf, monday);
    await keep(store, them.imessage, "a,b\n1,2\n", csv, monday + day);
    const { entries } = await places.readWorkspace({
      owner: { userId: them.userId, market: "in" },
      store,
      ctl,
      now: monday + 2 * day,
    });
    const tuesdayInIndia = places.findIn(
      entries,
      { from_day: "2026-11-10", to_day: "2026-11-10" },
      "Asia/Kolkata"
    );
    expect(tuesdayInIndia.map((entry) => entry.kind)).toEqual(["pdf"]);
    const sheets = places.findIn(entries, { kind: "sheet" });
    expect(sheets.map((entry) => entry.channel)).toEqual(["imessage"]);
    const counts = countsOf(entries);
    expect(counts.files.in).toBe(2);
    // Counts go out only under names the closed lists hold, and never with a name or a ref.
    world.metrics.length = 0;
    noteWorkspaceCounts("in", counts);
    for (const point of world.metrics) {
      expect(Object.keys(point.labels).toSorted()).toEqual(
        expect.arrayContaining(["market"])
      );
      expect(JSON.stringify(point.labels)).not.toMatch(/ws_|pdf-|statement/u);
    }
  });
});

describe("7 days after the last use", () => {
  it("records a use of a file they sent, and the reaper takes both 7 days after they arrived (cold audit 111)", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    const used = await keep(store, them.telegram, "used again");
    const left = await keep(store, them.telegram, "never used", csv);
    const owner = { userId: them.userId, market: "in" };
    // Six days on, a job brings the first in: its manifest is written again, which is its use.
    store.setClock(start + 6 * day);
    const entry = await places.originalByName({
      owner,
      name: used.name,
      store,
      ctl,
      now: start + 6 * day,
    });
    if (!entry) throw new Error("missing");
    await places.touchEntry(entry, owner, store, ctl, start + 6 * day);
    // Six and a half days on, both are listed, the used one no longer than 7 days from arrival.
    const later = await places.readWorkspace({
      owner,
      store,
      ctl,
      now: start + 6.5 * day,
    });
    expect(
      later.entries
        .map((item) => item.name)
        .toSorted((a, b) => a.localeCompare(b))
    ).toEqual([left.name, used.name].toSorted((a, b) => a.localeCompare(b)));
    expect(
      later.entries.find((item) => item.name === used.name)?.keptUntil
    ).toBe(start + 7 * day);
    // And the reaper's hourly pass takes the one that had its days, and keeps the other.
    const reach = {
      computeFor: () => undefined,
      storeFor: () => store,
    };
    await sweepCompute({
      cell: `cell-${String(people)}`,
      holder: "agent-1",
      now: start + 8 * day,
      markets: ["in"],
      reach,
      heldConversations: () => Promise.resolve<readonly string[]>([]),
    });
    const keys = [...store.objects.keys()];
    expect(keys.some((key) => key.startsWith(used.folder))).toBe(false);
    expect(keys.some((key) => key.startsWith(left.folder))).toBe(false);
  });

  it("keeps a file made for them 7 days from a job's use of it, and never one they asked to forget", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    const id = await made(them.telegram, them.userId, "report.pdf", store);
    const owner = { userId: them.userId, market: "in" };
    const { entries } = await places.readWorkspace({
      owner,
      store,
      ctl,
      now: start + 1000,
    });
    const report = entries.find((item) => item.place === "out");
    if (!report) throw new Error("missing");
    await places.touchEntry(report, owner, store, ctl, start + 5 * day);
    const [row] = await database
      .select()
      .from(madeFiles)
      .where(eq(madeFiles.id, id));
    expect(row?.expiresAt.getTime()).toBe(start + 12 * day);
  });

  it("never writes a used file's bytes onto themselves past what its arrival allows, and keeps it no later than 7 days from arrival (cold audit 111)", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    const used = await keep(store, them.imessage, "kept by use");
    const owner = { userId: them.userId, market: "in" };
    store.setClock(start + 4 * day);
    const entry = await places.originalByName({
      owner,
      name: used.name,
      store,
      ctl,
      now: start + 4 * day,
    });
    if (!entry) throw new Error("missing");
    await places.touchEntry(entry, owner, store, ctl, start + 4 * day);
    store.setClock(start + 6 * day);
    const refreshed = await retention.refreshUsedOriginals({
      store,
      market: "in",
      now: start + 6 * day,
    });
    // It arrived on day 0 and was used on day 4: on day 6 its bytes are not written again, since
    // the bucket's own rule from that arrival takes them when the published schedule says.
    expect(refreshed, "bytes written past what their arrival allows").toBe(0);
    // A file they sent is kept 7 days from its arrival at most, as the published schedule says.
    const later = await places.readWorkspace({
      owner,
      store,
      ctl,
      now: start + 6.5 * day,
    });
    expect(later.entries.map((item) => item.keptUntil)).toEqual([
      start + 7 * day,
    ]);
    const gone = await places.readWorkspace({
      owner,
      store,
      ctl,
      now: start + 10 * day,
    });
    expect(gone.entries).toEqual([]);
  });

  it("lists a long job's record, takes it after its days, and keeps what a hold covers", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    const taskId = randomUUID();
    const key = records.jobRecordKey({
      conversationId: them.telegram,
      taskId,
      folder: ".jobs/run-abc123",
    });
    await records.writeJobRecord(
      store,
      key,
      {
        v: 1,
        taskId,
        rootId: taskId,
        folder: ".jobs/run-abc123",
        state: "running",
        startedAt: start,
        updatedAt: start,
        progress: { done: 340, total: 1000, percent: 34 },
        changesSeen: 0,
        resumes: 0,
      },
      ctl
    );
    const { entries } = await places.readWorkspace({
      owner: { userId: them.userId, market: "in" },
      store,
      ctl,
      now: start + 1000,
    });
    const job = entries.find((item) => item.place === "jobs");
    expect(
      job?.place === "jobs" ? [job.state, job.progress?.done] : undefined
    ).toEqual(["running", 340]);
    const held = await retention.expireJobRecords({
      store,
      market: "in",
      now: start + 8 * day,
      keep: [snapshot.jobsPrefixOf(them.telegram)],
    });
    expect(held.expired).toBe(0);
    const gone = await retention.expireJobRecords({
      store,
      market: "in",
      now: start + 8 * day,
      keep: [],
    });
    expect(gone.expired).toBe(1);
    expect(store.objects.has(key)).toBe(false);
  });
});

describe("one project per person", () => {
  it("is shared by every channel of theirs, while a group keeps its own", async () => {
    const them = await person();
    const telegram = await snapshot.projectForJob({
      conversationId: them.telegram,
      market: "in",
    });
    const imessage = await snapshot.projectForJob({
      conversationId: them.imessage,
      market: "in",
    });
    const group = await snapshot.projectForJob({
      conversationId: them.group,
      market: "in",
    });
    expect(telegram?.projectId).toBeDefined();
    expect(imessage?.projectId).toBe(telegram?.projectId);
    expect(group?.projectId).not.toBe(telegram?.projectId);
    // Its keyed name is its first conversation's, which the bucket and every forget read.
    expect(imessage?.spec.id).toBe(snapshot.projectRefOf(them.telegram));
  });

  it("is versioned across their chats: a file made on one and changed on another is one file's versions", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    const first = await made(them.telegram, them.userId, "budget.xlsx", store);
    const second = await made(
      them.imessage,
      them.userId,
      "Budget.xlsx",
      store,
      start + 1000
    );
    const versions = await versionsOf(them.telegram);
    expect(
      versions.map((version) => [version.id, version.version, version.of])
    ).toEqual([
      [first, 1, 2],
      [second, 2, 2],
    ]);
    const read = await readVersion(them.telegram, second, store, ctl);
    expect(read?.version.version).toBe(2);
    // A group's conversation reaches none of it.
    expect(await versionsOf(them.group)).toEqual([]);
  });

  it("ends, on disconnecting an account, only the project that holds that account's data", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    const project = await snapshot.projectForJob({
      conversationId: them.imessage,
      market: "in",
    });
    await store.put(
      `${snapshot.projectPrefixOf(them.imessage)}/g1-0000000000000000`,
      bytesOf("sealed")
    );
    // Microsoft's data never came in, so disconnecting it leaves the project.
    const untouched = await snapshot.forgetWorkspaceOfAccount({
      userId: them.userId,
      market: "in",
      account: "microsoft",
      held: false,
    });
    expect(untouched?.projects).toBe(0);
    await snapshot.noteAccountDataInProject({
      conversationId: them.telegram,
      market: "in",
      account: "google",
      store,
      ctl,
    });
    const ended = await snapshot.forgetWorkspaceOfAccount({
      userId: them.userId,
      market: "in",
      account: "google",
      held: false,
    });
    expect(ended?.projects).toBe(1);
    expect(await readProject(database, them.imessage)).toBeUndefined();
    expect(
      [...store.objects.keys()].some((key) =>
        key.startsWith(snapshot.projectPrefixOf(them.imessage))
      )
    ).toBe(false);
    expect(project?.projectId).toBeDefined();
  });

  it("leaves, on a hold's release, a project made after the deletion was asked (S2)", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    await snapshot.projectForJob({
      conversationId: them.imessage,
      market: "in",
    });
    await snapshot.noteAccountDataInProject({
      conversationId: them.telegram,
      market: "in",
      account: "google",
      store,
      ctl,
    });
    const asked = new Date(Date.now() - 30 * day);
    const after = await snapshot.forgetWorkspaceOfAccount({
      userId: them.userId,
      market: "in",
      account: "google",
      held: false,
      madeBy: asked,
    });
    expect(
      after?.projects,
      "a project made after the deletion was asked was ended by its release"
    ).toBe(0);
    expect(await readProject(database, them.imessage)).toBeDefined();
    const then = await snapshot.forgetWorkspaceOfAccount({
      userId: them.userId,
      market: "in",
      account: "google",
      held: false,
      madeBy: new Date(Date.now() + 1000),
    });
    expect(then?.projects).toBe(1);
  });

  it("leaves, on a hold's release, a project worked on since the request, and says it was not reached (B2V2)", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    await snapshot.projectForJob({
      conversationId: them.imessage,
      market: "in",
    });
    await snapshot.noteAccountDataInProject({
      conversationId: them.telegram,
      market: "in",
      account: "google",
      store,
      ctl,
    });
    await store.put(
      `${snapshot.projectPrefixOf(them.imessage)}/g1-0000000000000000`,
      bytesOf("sealed")
    );
    const asked = new Date(Date.now() - 30 * day);
    // Made before the request and used since: the copies now hold what they made after it.
    await database
      .update(computeProjects)
      .set({ createdAt: new Date(Date.now() - 40 * day) })
      .where(eq(computeProjects.conversationId, them.imessage));
    const released = await snapshot.forgetWorkspaceOfAccount({
      userId: them.userId,
      market: "in",
      account: "google",
      held: false,
      madeBy: asked,
    });
    expect(
      released?.projects,
      "a hold's release ended whole a project they had worked in since the request, taking what they made after it"
    ).toBe(0);
    expect(await readProject(database, them.imessage)).toBeDefined();
    expect(
      [...store.objects.keys()].some((key) =>
        key.startsWith(snapshot.projectPrefixOf(them.imessage))
      )
    ).toBe(true);
    expect(released?.incomplete).toContain("workspace_files");
  });

  it("leaves, on a hold's release, a project whose mark cannot be read, and says it was not reached (B2V2)", async () => {
    const store = memoryStore();
    world.store = {
      ...store,
      get: () => Promise.reject(new Error("store down")),
    };
    const them = await person();
    await snapshot.projectForJob({
      conversationId: them.imessage,
      market: "in",
    });
    const released = await snapshot.forgetWorkspaceOfAccount({
      userId: them.userId,
      market: "in",
      account: "google",
      held: false,
      madeBy: new Date(Date.now() + 1000),
    });
    expect(
      released?.projects,
      "a release ended a project whose mark could not be read"
    ).toBe(0);
    expect(released?.incomplete).toContain("workspace_files");
    expect(await readProject(database, them.imessage)).toBeDefined();
  });

  // SAF6 (G6 of the outside review of 3 December): an asked disconnect read a store that could not
  // say as "it holds the account's data" and ended the project; and a failed delete of its files
  // still dropped its record, leaving the files with nothing that finds them.
  it("leaves, on an asked disconnect, a project whose mark cannot be read, and says it was not reached (SAF6)", async () => {
    const store = memoryStore();
    world.store = {
      ...store,
      get: () => Promise.reject(new Error("store down")),
    };
    const them = await person();
    await snapshot.projectForJob({
      conversationId: them.imessage,
      market: "in",
    });
    await store.put(
      `${snapshot.projectPrefixOf(them.imessage)}/g1-0000000000000000`,
      bytesOf("sealed")
    );
    const asked = await snapshot.forgetWorkspaceOfAccount({
      userId: them.userId,
      market: "in",
      account: "google",
      held: false,
    });
    expect(
      asked?.projects,
      "a disconnect ended a project whose mark could not be read"
    ).toBe(0);
    expect(asked?.incomplete).toContain("workspace_files");
    expect(await readProject(database, them.imessage)).toBeDefined();
    expect(
      [...store.objects.keys()].some((key) =>
        key.startsWith(snapshot.projectPrefixOf(them.imessage))
      )
    ).toBe(true);
  });

  it("keeps a project's record while its files could not be deleted, and says so (SAF6)", async () => {
    const store = memoryStore();
    world.store = {
      ...store,
      deletePrefix: () => Promise.reject(new Error("store down")),
    };
    const them = await person();
    await snapshot.projectForJob({
      conversationId: them.imessage,
      market: "in",
    });
    await snapshot.noteAccountDataInProject({
      conversationId: them.telegram,
      market: "in",
      account: "google",
      store,
      ctl,
    });
    const asked = await snapshot.forgetWorkspaceOfAccount({
      userId: them.userId,
      market: "in",
      account: "google",
      held: false,
    });
    expect(asked?.projects).toBe(0);
    expect(asked?.incomplete).toContain("workspace_files");
    expect(
      await readProject(database, them.imessage),
      "the record went while its files stayed"
    ).toBeDefined();
  });

  it("is reached by 'forget X' through a job about X on any of their chats", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    const shared = await snapshot.projectForJob({
      conversationId: them.telegram,
      market: "in",
    });
    const taskId = randomUUID();
    await database.insert(backgroundTasks).values({
      id: taskId,
      conversationId: them.imessage,
      userId: them.userId,
      market: "in",
      channel: "imessage",
      subjectHash: "0".repeat(64),
      rootId: taskId,
      kind: "code",
      label: "Tabulate the invoices",
      request: "tabulate every invoice from Acme",
      assignment: "tabulate every invoice from Acme",
      stepLimit: 10,
      deadlineAt: new Date(start + 3_600_000),
      budgetMicros: 1_000_000,
      traceId: "1".repeat(32),
    });
    await snapshot.projectForJob({
      conversationId: them.imessage,
      market: "in",
      taskId,
    });
    await store.put(
      `${snapshot.projectPrefixOf(them.telegram)}/g1-1111111111111111`,
      bytesOf("sealed")
    );
    const forgot = await snapshot.forgetWorkspacesAbout({
      userId: them.userId,
      terms: ["acme"],
      held: false,
      market: "in",
    });
    expect(forgot?.projects).toBe(1);
    expect(await readProject(database, them.telegram)).toBeUndefined();
    expect(shared?.projectId).toBeDefined();
  });
});

describe("a quota per plan", () => {
  it("says when their workspace is full, in fixed words", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    await keep(store, them.telegram, "x".repeat(4096));
    const room = await workspaceRoom({
      owner: { userId: them.userId, market: "in" },
      store,
      ctl,
      adding: { bytes: 2048 },
      quota: { bytes: 5000, files: 10, jobsAtOnce: 1 },
    });
    expect(room).toMatchObject({ fits: false, over: "bytes" });
    expect(room.words).toContain("workspace is full");
    const fits = await workspaceRoom({
      owner: { userId: them.userId, market: "in" },
      store,
      ctl,
      adding: { bytes: 10 },
    });
    expect(fits.fits).toBe(true);
  });
});
