/**
 * `filed-list` never reads a reply's words back (C3A3, ruling R2): they went to the person in the
 * chat, and are kept only until then. A reply comes back with who, the subject and when, and a
 * fixed note that says where its words went, and what to say of a reply told before that. Real SQL;
 * the turn's routing, profile and connector read stand in at their own modules.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { user } from "@db/schema/auth";
import { filedItems } from "@db/schema/agent-mail";
import { conversationMessages, conversations } from "@db/schema/messaging";

const pglite = new PGlite();
const testDb = drizzle(pglite);
interface HoistedWiring {
  database?: typeof testDb;
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: () => Promise.resolve({ plane }) },
    },
  };
});
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: () =>
    Promise.resolve({ market: "us", correlationHash: "c".repeat(32) }),
}));
vi.mock("@db/services/user-profile", () => ({
  readUserProfile: () => Promise.resolve({ firstName: "Yash" }),
}));
vi.mock("@agent/lib/google-workspace/read", () => ({
  // The read as the tool hands it on, with no screen or evidence row in between.
  asConnectorRead: (_ctx: Pick<ToolContext, "session">, read: string) =>
    Promise.resolve(z.json().parse(JSON.parse(read))),
}));

const { filedList } = await import("@agent/tools/agent_email");

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  await testDb
    .insert(user)
    .values({ id: "u1", name: "Yash", email: "u1@example.test" });
});

afterAll(async () => {
  await pglite.close();
});

const listed = z.object({
  items: z.array(
    z.looseObject({ kind: z.string(), note: z.string().optional() })
  ),
});

describe("filed-list and a reply's words", () => {
  it("lists a reply with who, the subject and when, never its words, and says where they went", async () => {
    const now = new Date();
    await testDb.insert(filedItems).values([
      {
        userId: "u1",
        kind: "reply",
        sourceId: "em_told",
        // One told before this round, whose words 0073 took.
        facts: {
          title: "Reply from Ana Host",
          sender: "Ana Host",
          subject: "Arriving late",
        },
        receivedAt: now,
        expiresAt: new Date(now.getTime() + 86_400_000),
        notifiedAt: now,
      },
      {
        userId: "u1",
        kind: "reply",
        sourceId: "em_waiting",
        // One still waiting out quiet hours, its words kept only for the line.
        facts: {
          title: "Reply from Ben",
          sender: "Ben",
          subject: "Table for two",
          words: "Yes, 8pm works.",
        },
        receivedAt: now,
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
      {
        userId: "u1",
        kind: "order",
        sourceId: "em_order",
        facts: { title: "Shop Example order", reference: "SE-1" },
        receivedAt: now,
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
    ]);
    // Its old "Want the gist?" line, under the key the old code used.
    const [toldRow] = await testDb
      .select({ id: filedItems.id })
      .from(filedItems)
      .where(eq(filedItems.sourceId, "em_told"));
    const [chat] = await testDb
      .insert(conversations)
      .values({
        channel: "telegram",
        providerConversationId: "chat-u1-old",
        userId: "u1",
        market: "us",
      })
      .returning({ id: conversations.id });
    if (!toldRow || !chat) throw new Error("No rows.");
    await testDb.insert(conversationMessages).values({
      conversationId: chat.id,
      channel: "telegram",
      direction: "out",
      body: "Ana Host replied. Want the gist?",
      idempotencyKey: `proactive:filed:${toldRow.id}`,
      status: "sent",
    });
    const ctx = {
      session: {
        id: "s1",
        auth: {
          current: {
            principalId: "u1",
            principalType: "user",
            authenticator: "test",
            attributes: { workspaceId: "w1" },
          },
          initiator: null,
        },
      },
    };
    // SAFETY: the tool reads only the session's auth, which this context holds.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tool context made by hand.
    const read = await filedList.execute({ limit: 10 }, ctx as never);
    const { items } = listed.parse(read);
    expect(JSON.stringify(items)).not.toContain("8pm");
    const replies = items.filter((item) => item.kind === "reply");
    expect(replies).toHaveLength(2);
    for (const reply of replies) expect(reply).not.toHaveProperty("words");
    const told = replies.find((item) => item.sender === "Ana Host");
    expect(told?.note).toContain(
      "Its words went to them in the chat when it came and are not kept here."
    );
    // Still waiting: nothing has gone to the chat yet, and the note says so (C3V6).
    expect(replies.find((item) => item.sender === "Ben")?.note).toContain(
      "has not reached them yet"
    );
    expect(told?.note).toContain(
      'Ana Host replied to "Arriving late". I no longer keep the words of replies, so I can\'t tell you what they wrote.'
    );
    expect(items.find((item) => item.kind === "order")).not.toHaveProperty(
      "note"
    );
    expect(controlPlane.copy.agentMail.replied).toContain("{{words}}");
  });
});

// C3V6 (cold verifier c1): the note says what happened to each reply's words, never more. One
// still waiting out quiet hours or the day's cap has not reached them; one marked told with no line
// in the chat (dropped, as after a stop) never reached them there.
/** A reply's facts once its words are gone: who wrote and the subject. */
const replyFacts = (sender: string) => ({
  title: `Reply from ${sender}`,
  sender,
  subject: "Table for two",
});

describe("filed-list's note, reply by reply", () => {
  it("says a waiting reply is still to come, and a dropped one never came", async () => {
    await testDb.delete(filedItems);
    const now = new Date();
    const later = new Date(now.getTime() + 86_400_000);
    const [relayed, , dropped] = await testDb
      .insert(filedItems)
      .values([
        {
          userId: "u1",
          kind: "reply",
          sourceId: "em_relayed",
          facts: replyFacts("Cara"),
          receivedAt: now,
          expiresAt: later,
          notifiedAt: now,
        },
        {
          userId: "u1",
          kind: "reply",
          sourceId: "em_held",
          facts: { ...replyFacts("Dev"), words: "Yes, 8pm works." },
          receivedAt: now,
          expiresAt: later,
        },
        {
          userId: "u1",
          kind: "reply",
          sourceId: "em_dropped",
          facts: replyFacts("Eli"),
          receivedAt: now,
          expiresAt: later,
          notifiedAt: now,
        },
      ])
      .returning({ id: filedItems.id });
    const [conversation] = await testDb
      .insert(conversations)
      .values({
        channel: "telegram",
        providerConversationId: "chat-u1",
        userId: "u1",
        market: "us",
      })
      .returning({ id: conversations.id });
    if (!relayed || !dropped || !conversation) throw new Error("No rows.");
    await testDb.insert(conversationMessages).values({
      conversationId: conversation.id,
      channel: "telegram",
      direction: "out",
      body: "Cara replied.",
      idempotencyKey: `proactive:agent-mail:reply:${relayed.id}`,
      status: "sent",
    });
    const ctx = {
      session: {
        id: "s1",
        auth: {
          current: {
            principalId: "u1",
            principalType: "user",
            authenticator: "test",
            attributes: { workspaceId: "w1" },
          },
          initiator: null,
        },
      },
    };
    // SAFETY: the tool reads only the session's auth, which this context holds.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tool context made by hand.
    const read = await filedList.execute({ limit: 10 }, ctx as never);
    const { items } = listed.parse(read);
    const noteOf = (sender: string) =>
      items.find((item) => item.sender === sender)?.note ?? "";
    expect(noteOf("Cara")).toContain(
      "Its words went to them in the chat when it came and are not kept here."
    );
    expect(noteOf("Dev")).toContain("has not reached them yet");
    expect(noteOf("Dev")).not.toContain("went to them in the chat");
    expect(JSON.stringify(items)).not.toContain("8pm");
    expect(noteOf("Eli")).toContain("never reached them in the chat");
    expect(noteOf("Eli")).not.toContain("went to them in the chat");
    expect(noteOf("Eli")).toContain(
      "I no longer keep the words of replies, so I can't tell you what they wrote."
    );
  });
});
