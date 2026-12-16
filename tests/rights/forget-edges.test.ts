/**
 * "Forget X" at its edges, on real SQL (MEM-FORGET-EDGES; the memory review's I8 as amended): every
 * other live session of theirs, on a linked channel, is counted first and then ended, so its next
 * message cannot carry X; a group's never is; and a line that lost X only as an everyday word is
 * named back for them to have it put back. PGlite with the tree's schema, the real
 * `forgetWhatTheyAsked` and the real services; stood in: only the composition and a tool's `to`.
 * Made-up people, names and rows throughout.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ScheduleToFn } from "eve/schedules";
import type { ConversationRef } from "@core/ports/channel";
import { groupChats } from "@db/schema/groups";
import { conversationTurns } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { writeMemoryDocument } from "@db/services/memory-documents";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "../helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
}
const state = vi.hoisted((): Hoisted => ({}));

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
      metric: () => undefined,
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
const { noteSessionEnder } =
  await import("@agent/lib/messaging/session-enders");
const { withoutWordsForgottenSince } =
  await import("@agent/lib/messaging/forgotten-words");
const { sendThrough } = await import("@agent/lib/registry/eve-words");

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
}, 120_000);
afterAll(async () => {
  await client.close();
});

interface Person {
  readonly userId: string;
  readonly workspaceId: string;
  readonly chat: number;
  readonly telegram: string;
}

async function seedPerson(chat: number): Promise<Person> {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "in",
    method: "channel_sender",
    syntheticEmail: `edges-${String(chat)}@channel.invalid`,
  });
  const telegram = await ensureConversation(database, {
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
    workspaceId: scope.workspaceId,
    chat,
    telegram,
  };
}

/** A chat of theirs on another channel, linked, with a session its last turn left live. */
async function linkedChat(
  me: Person,
  channel: string,
  thread: string,
  tags: Record<string, string> = {}
) {
  const id = await ensureConversation(database, {
    channel,
    providerConversationId: thread,
    userId: me.userId,
    market: "in",
  });
  await database.insert(conversationTurns).values({
    turnKey: `turn-${thread}`,
    conversationId: id,
    market: "in",
    outcome: "completed",
    tags,
    createdAt: new Date(Date.now() - 60_000),
  });
  return id;
}

async function newestTags(conversationId: string) {
  const [row] = await database
    .select({ tags: conversationTurns.tags })
    .from(conversationTurns)
    .where(eq(conversationTurns.conversationId, conversationId))
    .orderBy(desc(conversationTurns.createdAt))
    .limit(1);
  return row?.tags ?? {};
}

async function forget(me: Person, about: readonly string[], to?: ScheduleToFn) {
  const turnKey = `turn-${randomUUID()}`;
  await database.insert(conversationTurns).values({
    turnKey,
    conversationId: me.telegram,
    market: "in",
  });
  const key = `memory-edges-${String(me.chat)}`;
  const done = await forgetWhatTheyAsked({
    key,
    auth: {
      current: messagingAuth({
        userId: me.userId,
        channel: "telegram",
        conversationId: me.telegram,
        conversation: { channel: "telegram", conversationId: String(me.chat) },
        market: "in",
        route: "tools",
        turnKey,
        inboundId: 1n,
        subjectHash: "e".repeat(32),
      }),
      initiator: null,
    },
    backend: memoryBackendFor(me.workspaceId),
    workspaceId: me.workspaceId,
    about,
    indexes: [0],
    leaning: [],
    signal: AbortSignal.timeout(30_000),
    to,
  });
  // `recordTag` writes behind the turn: give it its moment.
  await new Promise((resolve) => setTimeout(resolve, 200));
  return { done, tags: await newestTags(me.telegram), key };
}

describe("every other live session of theirs, counted, then ended", () => {
  it("retires and ends a linked channel's live session, and never a group's or one already ended", async () => {
    const me = await seedPerson(91_001);
    await writeMemoryDocument(database, {
      key: `memory-edges-${String(me.chat)}`,
      workspaceId: me.workspaceId,
      expectedVersion: null,
      content: [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->",
        "0: Kavya Rao is my physio",
        "1: Lives in Pune",
        "",
      ].join("\n"),
    });
    const imessage = await linkedChat(me, "imessage", "chat-edges-1");
    const whatsapp = await linkedChat(me, "whatsapp", "wa-edges-1", {
      session_retired: "1",
    });
    const group = await linkedChat(me, "telegram", "-100777");
    // A chat no turn ever ran in holds no session, so nothing counts or ends it.
    const quiet = await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: "sim-edges-1",
      userId: me.userId,
      market: "in",
    });
    await database.insert(groupChats).values({
      channel: "telegram",
      providerConversationId: "-100777",
      ownerUserId: me.userId,
      ownerSubjectHash: "g".repeat(32),
      market: "in",
    });
    const ended: { channel: string; conversationId: string }[] = [];
    noteSessionEnder("imessage", async (to, conversationId) => {
      // SAFETY: the made-up `to` below is called with what a channel's ender passes it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A channel's own reference.
      const channel = "imessage" as never;
      // The receive target a messaging channel's ender writes, through the door as it sends one.
      await sendThrough(to, channel, { conversationId, end: true }, undefined, {
        auth: null,
      });
    });
    const madeUpTo = (channel: string, target: { conversationId: string }) => ({
      send: () => {
        ended.push({ channel, conversationId: target.conversationId });
        return Promise.resolve();
      },
    });
    // SAFETY: a made-up tool `to`, which only ever carries an end to the ender this test notes.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tool's `to`, as far as it is called.
    const to = madeUpTo as never;
    const { tags } = await forget(me, ["Kavya Rao", "Kavya"], to);
    // Counted first, as a bucket: one other live session.
    expect(tags).toMatchObject({
      session_retired: "forgot",
      forget_sessions: "1",
    });
    // Its next message starts a new session, told only the lines still kept…
    expect(await newestTags(imessage)).toMatchObject({
      session_retired: "forgot",
    });
    // …and it ends now, through the tool's way to its channel.
    expect(ended).toEqual([{ channel: "imessage", conversationId: imessage }]);
    // One already ended, a group, and a chat with no turn are left as they are.
    expect(await newestTags(whatsapp)).toEqual({ session_retired: "1" });
    expect(await newestTags(group)).toEqual({});
    expect(await newestTags(quiet)).toEqual({});
  });

  it("counts none where they have no other chat, and still retires its own", async () => {
    const me = await seedPerson(91_002);
    await writeMemoryDocument(database, {
      key: `memory-edges-${String(me.chat)}`,
      workspaceId: me.workspaceId,
      expectedVersion: null,
      content: [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->",
        "0: Kavya Rao is my physio",
        "",
      ].join("\n"),
    });
    const { tags } = await forget(me, ["Kavya"]);
    expect(tags).toMatchObject({
      session_retired: "forgot",
      forget_sessions: "0",
      forget_scripts: "latin",
    });
  });
});

describe("a line of code's that a turn in flight began before the forget (OH12, M14)", () => {
  it("goes without the words in their workspace alone, from the forget itself", async () => {
    const me = await seedPerson(91_101);
    const someoneElse = await seedPerson(91_102);
    await writeMemoryDocument(database, {
      key: `memory-edges-${String(me.chat)}`,
      workspaceId: me.workspaceId,
      expectedVersion: null,
      content: [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->",
        "0: Kavya Rao is my physio",
        "",
      ].join("\n"),
    });
    const begun = Date.now();
    await forget(me, ["Kavya"]);
    const line = '⏰ Done, set for Sun 22 Nov, 9:00 am IST: "Call Kavya."';
    expect(
      withoutWordsForgottenSince(me.workspaceId, begun, line)
    ).not.toContain("Kavya");
    expect(
      withoutWordsForgottenSince(someoneElse.workspaceId, begun, line)
    ).toBe(line);
  });
});

describe("a line that lost an everyday word, named back", () => {
  it("lists the line where it was only the everyday word, and asks before anything goes back", async () => {
    const me = await seedPerson(91_003);
    await writeMemoryDocument(database, {
      key: `memory-edges-${String(me.chat)}`,
      workspaceId: me.workspaceId,
      expectedVersion: null,
      content: [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->",
        "0: Will is my accountant",
        "1: I will call the bank about the loan",
        "2: Lives in Pune",
        "",
      ].join("\n"),
    });
    const { done, tags } = await forget(me, ["Will", "विल"]);
    expect(done).toMatchObject({
      forgotten: 1,
      everyday: ["1: I [forgotten] call the bank about the loan"],
    });
    expect(done.next).toContain("profile__correct_memory");
    expect(done.next).toContain("Put nothing back until they say");
    expect(tags).toMatchObject({
      forget_everyday: "1",
      forget_scripts: "both",
    });
  });

  it("names nothing back for a name no one would use as a word", async () => {
    const me = await seedPerson(91_004);
    await writeMemoryDocument(database, {
      key: `memory-edges-${String(me.chat)}`,
      workspaceId: me.workspaceId,
      expectedVersion: null,
      content: [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->",
        "0: Meera is my accountant",
        "1: Work emails go to Meera",
        "",
      ].join("\n"),
    });
    const { done, tags } = await forget(me, ["Meera"]);
    // Nothing named back: the field is left out of what the model reads.
    expect(JSON.parse(JSON.stringify(done))).not.toHaveProperty("everyday");
    expect(done.next).not.toContain("everyday word");
    expect(tags).toMatchObject({ forget_everyday: "0" });
    const rows = await database
      .select({ tags: conversationTurns.tags })
      .from(conversationTurns)
      .where(
        and(
          eq(conversationTurns.conversationId, me.telegram),
          eq(conversationTurns.market, "in")
        )
      );
    expect(rows).toHaveLength(1);
  });
});
