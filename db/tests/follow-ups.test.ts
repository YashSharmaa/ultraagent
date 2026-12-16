/**
 * What a follow-up after a moment reads, on real SQL with the tree's migrations (EQ40 to EQ49):
 * who has a moment open, the chat that is theirs alone, what they wrote and when, the help record
 * of what went with the number of its wording, what we sent first with its kind, and the week's
 * cap in the same step as the day's. Made-up people only.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { warmEmojiPattern } from "@core/proactive/moments";
import { user } from "../schema/auth";
import { groupChats } from "../schema/groups";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  memoryDocuments,
} from "../schema/messaging";
import { workspaceMemberships, workspaces } from "../schema/workspaces";
import {
  ensureConversation,
  finishOutboundMessage,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "../services/messaging";
import {
  lastSentUnder,
  lastWroteAt,
  momentKeyPrefix,
  proactiveKeyPrefix,
  readConversationForProactive,
  reserveProactivePlace,
  sentFirstKindOf,
  sentFirstSince,
  theirWordsSince,
  wroteMatchingSince,
} from "../services/proactive";
import {
  helpSaidTo,
  latestDirectConversationOf,
  listWithMoments,
} from "../services/proactive-help";

const client = new PGlite();
const database = drizzle(client);

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(groupChats);
  await database.delete(conversationMessages);
  await database.delete(memoryDocuments);
  await database.delete(conversations);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
});

afterAll(async () => {
  await client.close();
});

let count = 0;

async function aPerson(market = "in") {
  count += 1;
  const externalId = String(70_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market,
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const id = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market,
  });
  return { userId: identity.userId, externalId, conversationId: id };
}

/** A room they started, which the same account owns as a conversation. */
async function aRoom(person: {
  readonly userId: string;
  readonly externalId: string;
}) {
  const providerConversationId = `room-${person.externalId}`;
  const id = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId,
    userId: person.userId,
    market: "in",
  });
  await database.insert(groupChats).values({
    channel: "telegram",
    providerConversationId,
    ownerUserId: person.userId,
    ownerSubjectHash: "room-owner",
    market: "in",
  });
  return id;
}

let events = 0;
async function wrote(conversationId: string, body: string, at?: Date) {
  events += 1;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `event-${String(events)}`,
    providerMessageId: `message-${String(events)}`,
    body,
  });
  if (at) {
    await database
      .update(conversationMessages)
      .set({ createdAt: at })
      .where(eq(conversationMessages.id, stored.id));
  }
  await database
    .update(conversations)
    .set({ lastInboundAt: at ?? new Date() })
    .where(eq(conversations.id, conversationId));
}

async function sent(
  conversationId: string,
  key: string,
  body = "a line",
  at?: Date
) {
  const id = await reserveOutboundMessage(database, {
    conversationId,
    channel: "telegram",
    idempotencyKey: key,
    body,
  });
  if (id === undefined) throw new Error("not reserved");
  await finishOutboundMessage(database, id, "sent");
  if (at) {
    await database
      .update(conversationMessages)
      .set({ createdAt: at })
      .where(eq(conversationMessages.id, id));
  }
  return id;
}

async function memoryOf(userId: string, content: string) {
  const owner = `better-auth:${userId}`;
  const { workspaceId } = accessScopeForUser(owner);
  await database
    .insert(workspaces)
    .values({ id: workspaceId })
    .onConflictDoNothing();
  await database
    .insert(workspaceMemberships)
    .values({ workspaceId, userId: owner, role: "owner" })
    .onConflictDoNothing();
  await database.insert(memoryDocuments).values({
    key: `memory-${userId}`,
    workspaceId,
    content,
  });
}

const header = "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->\n";

describe("who has a moment open (the population query)", () => {
  it("finds someone with a moment not done, once, with the market they wrote in last", async () => {
    const open = await aPerson();
    await memoryOf(
      open.userId,
      `${header}0: likes window seats\n1: [moment 2026-11-25T10:00 interview] job interview at Northwind [until 2026-11-27]\n`
    );
    const asked = await aPerson();
    await memoryOf(
      asked.userId,
      `${header}2: [moment 2026-11-25 other_event asked] check-in [until 2026-11-27]\n`
    );
    // With the day they mentioned it (F13), and one done with it, which is still done.
    const said = await aPerson();
    await memoryOf(
      said.userId,
      `${header}3: [moment 2026-11-25 exam asked said 2026-11-15] maths final [until 2026-11-27]\n`
    );
    const done = await aPerson();
    await memoryOf(
      done.userId,
      `${header}1: [moment 2026-11-25 party done] Sam's party [until 2026-11-27]\n0: [moment 2026-11-26 party done said 2026-11-15] Jo's party [until 2026-11-28]\n`
    );
    const smuggled = await aPerson();
    await memoryOf(
      smuggled.userId,
      `${header}1: wrote [moment 2026-11-25 party] in a note\n`
    );
    const found = await listWithMoments(database, { limit: 10 });
    expect(found.map(({ userId }) => userId).toSorted()).toEqual(
      [open.userId, asked.userId, said.userId].toSorted()
    );
    expect(found.every(({ market }) => market === "in")).toBe(true);
  });
});

describe("the chat that is theirs alone", () => {
  it("skips a room they wrote in last", async () => {
    const person = await aPerson();
    await wrote(person.conversationId, "hi", new Date(Date.now() - 60_000));
    const room = await aRoom(person);
    await wrote(room, "morning all");
    expect(await latestDirectConversationOf(database, person.userId)).toBe(
      person.conversationId
    );
    const read = await readConversationForProactive(database, room);
    expect(read?.group).toBe(true);
    const own = await readConversationForProactive(
      database,
      person.conversationId
    );
    expect(own).toMatchObject({
      group: false,
      ageStatus: "unknown",
      ageAskedAgainAt: null,
    });
  });

  it("reads what they wrote to us, and never a room's words", async () => {
    const person = await aPerson();
    const room = await aRoom(person);
    const now = Date.now();
    await wrote(
      person.conversationId,
      "interview went great!",
      new Date(now - 30 * 60_000)
    );
    await wrote(
      room,
      "someone else's news in the room",
      new Date(now - 20 * 60_000)
    );
    await wrote(
      person.conversationId,
      "thanks ❤️",
      new Date(now - 10 * 60_000)
    );
    await wrote(
      person.conversationId,
      "older",
      new Date(now - 5 * 60 * 60_000)
    );
    expect(
      await theirWordsSince(database, {
        userIds: [person.userId],
        since: new Date(now - 60 * 60_000),
        limit: 5,
      })
    ).toEqual(["interview went great!", "thanks ❤️"]);
    expect(
      (await lastWroteAt(database, { userIds: [person.userId] }))?.getTime()
    ).toBe(now - 10 * 60_000);
    expect(
      await wroteMatchingSince(database, {
        userIds: [person.userId],
        since: new Date(now - 60 * 60_000),
        pattern: warmEmojiPattern,
      })
    ).toBe(true);
    expect(
      await wroteMatchingSince(database, {
        userIds: [person.userId],
        since: new Date(now - 15 * 60_000),
        pattern: "(🦄)",
      })
    ).toBe(false);
  });
});

describe("the help record of a follow-up", () => {
  it("keeps the wording's number on its key, and says the moment once whichever went", async () => {
    const person = await aPerson();
    await sent(person.conversationId, `${momentKeyPrefix}abc:v2`);
    const said = await helpSaidTo(database, {
      userId: person.userId,
      since: new Date(Date.now() - 60_000),
    });
    expect([...said].toSorted()).toEqual(["moment:abc", "moment:abc:v2"]);
    const last = await lastSentUnder(database, {
      userIds: [person.userId],
      prefix: momentKeyPrefix,
      since: new Date(0),
    });
    expect(last?.key).toBe(`${momentKeyPrefix}abc:v2`);
  });

  it("holds the week's cap in the same step as the day's", async () => {
    const person = await aPerson();
    const week = new Date(Date.now() - 7 * 24 * 60 * 60_000);
    await Promise.all(
      [1, 2, 3].map((day) =>
        sent(
          person.conversationId,
          `${momentKeyPrefix}m${String(day)}:v0`,
          "a line",
          new Date(Date.now() - day * 24 * 60 * 60_000)
        )
      )
    );
    const place = await reserveProactivePlace(database, {
      userIds: [person.userId],
      since: new Date(Date.now() - 60 * 60_000),
      cap: 8,
      conversationId: person.conversationId,
      channel: "telegram",
      idempotencyKey: `${momentKeyPrefix}m4:v1`,
      body: "a line",
      alsoCapped: [{ prefix: momentKeyPrefix, cap: 3, since: week }],
    });
    expect(place.outcome).toBe("full");
  });
});

describe("what we sent first, with its kind (A and F read this)", () => {
  it("names each kind from its key", () => {
    expect(sentFirstKindOf(`${momentKeyPrefix}abc:v1`)).toBe("moment");
    expect(sentFirstKindOf(`${proactiveKeyPrefix}help:clash:x`)).toBe("help");
    expect(sentFirstKindOf(`${proactiveKeyPrefix}nudge:u`)).toBe("nudge");
    expect(sentFirstKindOf(`${proactiveKeyPrefix}reminder:r1`)).toBe(
      "reminder"
    );
    expect(sentFirstKindOf(`${proactiveKeyPrefix}care:c1:1:0`)).toBe(
      "reminder"
    );
    expect(sentFirstKindOf(`${proactiveKeyPrefix}report:r1:1`)).toBe("report");
    expect(sentFirstKindOf(`${proactiveKeyPrefix}monitor:w:hit:1`)).toBe(
      "report"
    );
    expect(sentFirstKindOf(`${proactiveKeyPrefix}something-new:1`)).toBe(
      "other"
    );
  });

  it("gives what went since they last wrote, oldest first, each with its kind", async () => {
    const person = await aPerson();
    await wrote(person.conversationId, "hi");
    await database
      .update(conversationMessages)
      .set({ dispatchedAt: new Date() })
      .where(eq(conversationMessages.conversationId, person.conversationId));
    await sent(
      person.conversationId,
      `${proactiveKeyPrefix}reminder:r1`,
      "Time to call Mum"
    );
    await sent(
      person.conversationId,
      `${momentKeyPrefix}abc:v0`,
      "Hope the launch went well ❤️"
    );
    await sent(person.conversationId, "reply:t1", "not ours to start");
    expect(
      await sentFirstSince(database, {
        conversationId: person.conversationId,
        limit: 3,
      })
    ).toEqual([
      { text: "Time to call Mum", kind: "reminder" },
      { text: "Hope the launch went well ❤️", kind: "moment" },
    ]);
  });
});
