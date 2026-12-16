/**
 * What still has to read words once they are sealed at rest (decisions DAR3 and DAR4), on real SQL:
 * a search of their own messages, a forget, what we sent that a forget takes back, a password taken
 * out, a warm emoji looked for, a filed item found by its reference, a reply's words let go, and a
 * held send found by its time. Each works on sealed rows and on rows kept before sealing began,
 * which the database alone can no longer read. Made-up people and words.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { warmEmojiPattern } from "@core/proactive/moments";
import { filedItems } from "../schema/agent-mail";
import { user } from "../schema/auth";
import { conversationMessages, conversations } from "../schema/messaging";
import { isSealedValue } from "../sealing/cipher";
import { lookupHashOf } from "../sealing/lookup";
import {
  fileItem,
  filedUnderReference,
  markFiledNotified,
  stripUntoldReplyWords,
} from "../services/agent-mail";
import { ourMessagesAbout } from "../services/board";
import { forgetWords } from "../services/forgetting";
import { searchOwnMessages } from "../services/message-search";
import {
  deferOutboundMessage,
  finishOutboundMessage,
  listDueDeferred,
  redactInConversation,
  reserveOutboundMessage,
  storeInboundMessage,
} from "../services/messaging";
import { wroteMatchingSince } from "../services/proactive";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

let serial = 0;

/** A person with one direct chat. */
async function person() {
  serial += 1;
  const id = `reads-${String(serial)}`;
  await database
    .insert(user)
    .values({ id, name: "n", email: `${id}@channel.invalid` });
  const [conversation] = await database
    .insert(conversations)
    .values({
      channel: "telegram",
      providerConversationId: id,
      userId: id,
      market: "us",
    })
    .returning({ id: conversations.id });
  if (!conversation) throw new Error("No conversation was made.");
  return { userId: id, conversationId: conversation.id };
}

/** One of theirs, through the column, so sealed. */
async function theySaid(conversationId: string, body: string) {
  serial += 1;
  await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `telegram:reads-${String(serial)}`,
    providerMessageId: `m-${String(serial)}`,
    body,
  });
}

/** One of ours that landed, through the column, so sealed. */
async function weSaid(conversationId: string, body: string) {
  serial += 1;
  const id = await reserveOutboundMessage(database, {
    conversationId,
    channel: "telegram",
    idempotencyKey: `reads:${String(serial)}`,
    body,
  });
  if (id === undefined) throw new Error("No row was reserved.");
  await finishOutboundMessage(database, id, "sent", [`p-${String(serial)}`]);
  return id;
}

/** One kept before sealing began: written in the clear, past the column. */
async function keptBefore(
  conversationId: string,
  direction: "in" | "out",
  body: string
) {
  await client.query(
    "INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) VALUES ($1, 'telegram', $2, $3, $4)",
    [conversationId, direction, body, direction === "in" ? "received" : "sent"]
  );
}

async function storedBodies(conversationId: string) {
  const result = await client.query<{ body: string }>(
    "SELECT body FROM conversation_messages WHERE conversation_id = $1 ORDER BY id",
    [conversationId]
  );
  return result.rows.map((row) => row.body);
}

describe("reads on sealed words (DAR3)", () => {
  it("finds their own messages by a word in any case, the most words first, sealed or kept before", async () => {
    const { userId, conversationId } = await person();
    await keptBefore(
      conversationId,
      "in",
      "where was that Thai place we liked"
    );
    await theySaid(
      conversationId,
      "the THAI place in Indiranagar, near the metro"
    );
    await weSaid(
      conversationId,
      "Soi 7 in Indiranagar takes bookings for Saturday."
    );
    await theySaid(conversationId, "nothing to do with food");
    const hits = await searchOwnMessages(database, {
      userId,
      terms: ["thai", "indiranagar"],
      limit: 5,
    });
    expect(hits.map((hit) => hit.body)).toEqual([
      "the THAI place in Indiranagar, near the metro",
      "Soi 7 in Indiranagar takes bookings for Saturday.",
      "where was that Thai place we liked",
    ]);
    expect(hits.map((hit) => hit.matched)).toEqual([2, 1, 1]);
    // Each brings what was said after it, which is where an answer is.
    expect(hits[0]?.next?.body).toBe(
      "Soi 7 in Indiranagar takes bookings for Saturday."
    );
    expect(
      await searchOwnMessages(database, { userId, terms: ["sushi"], limit: 5 })
    ).toEqual([]);
  });

  it("forgets the words they name in sealed rows and in rows kept before, and keeps them sealed", async () => {
    const { userId, conversationId } = await person();
    await keptBefore(conversationId, "in", "my sister Meera is visiting");
    await theySaid(conversationId, "remind me Meera lands at 6");
    await theySaid(conversationId, "and book a cab");
    const forgotten = await forgetWords(database, {
      userId,
      workspaceId: `workspace-${userId}`,
      terms: ["Meera"],
      keepTranscript: false,
    });
    expect(forgotten.messages).toBe(2);
    const bodies = await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId))
      .orderBy(conversationMessages.id);
    expect(bodies.map((row) => row.body).join("\n")).not.toContain("Meera");
    expect(bodies.at(-1)?.body).toBe("and book a cab");
    for (const stored of await storedBodies(conversationId)) {
      expect(stored).not.toContain("Meera");
    }
    // What a forget wrote back is sealed, as everything written is.
    expect(
      (await storedBodies(conversationId)).slice(0, 2).every(isSealedValue)
    ).toBe(true);
  });

  it("finds what we sent that names it as a word, for a forget to take back", async () => {
    const { conversationId } = await person();
    await weSaid(conversationId, "Sam's flight lands at 6:40.");
    await weSaid(conversationId, "Your Samsung EMI is due Friday.");
    const found = await ourMessagesAbout(database, {
      conversationId,
      terms: ["Sam"],
      now: Date.now(),
      windowMs: 48 * 60 * 60_000,
    });
    expect(found.recentRows.map((row) => row.body)).toEqual([
      "Sam's flight lands at 6:40.",
    ]);
    expect(found.recent).toHaveLength(1);
  });

  it("takes a sealed password out of every message of that conversation alone, and keeps them sealed", async () => {
    const password = ["Tulip", "Harbour", String(4000 + 471)].join("-");
    const here = await person();
    const elsewhere = await person();
    await keptBefore(here.conversationId, "in", `the password is ${password}`);
    await theySaid(here.conversationId, `again: ${password} and ${password}`);
    await theySaid(elsewhere.conversationId, `mine is ${password}`);
    expect(
      await redactInConversation(database, here.conversationId, [password])
    ).toBe(2);
    const read = await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, here.conversationId))
      .orderBy(conversationMessages.id);
    expect(read.map((row) => row.body)).toEqual([
      "the password is [password]",
      "again: [password] and [password]",
    ]);
    expect((await storedBodies(here.conversationId)).every(isSealedValue)).toBe(
      true
    );
    const [other] = await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, elsewhere.conversationId));
    expect(other?.body).toBe(`mine is ${password}`);
  });

  it("sees a warm emoji in what they wrote, sealed or kept before, and nothing it was not", async () => {
    const sealed = await person();
    await theySaid(sealed.conversationId, "thanks ❤️");
    const before = await person();
    await keptBefore(before.conversationId, "in", "that was lovely 🥰");
    const plain = await person();
    await theySaid(plain.conversationId, "ok see you");
    const since = new Date(Date.now() - 60 * 60_000);
    const seen = await Promise.all(
      [sealed.userId, before.userId, plain.userId].map((who) =>
        wroteMatchingSince(database, {
          userIds: [who],
          since,
          pattern: warmEmojiPattern,
        })
      )
    );
    expect(seen).toEqual([true, true, false]);
    expect(
      await wroteMatchingSince(database, {
        userIds: [sealed.userId],
        since,
        pattern: "(🦄)",
      })
    ).toBe(false);
  });

  it("still finds a held send by its time, with its words sealed", async () => {
    const { conversationId } = await person();
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "telegram",
      idempotencyKey: "reads:held",
      body: "Your table at Tavo is held for 8.",
    });
    if (id === undefined) throw new Error("No row was reserved.");
    await deferOutboundMessage(database, id, {
      retryAt: new Date(Date.now() - 1000).toISOString(),
      firstDeferredAt: new Date(Date.now() - 60_000).toISOString(),
      bubbles: ["Your table at Tavo is held for 8."],
      landedIds: [],
    });
    const due = await listDueDeferred(database, { now: Date.now(), limit: 10 });
    const held = due.held.find((each) => each.id === id);
    expect(held?.deferred?.bubbles).toEqual([
      "Your table at Tavo is held for 8.",
    ]);
    const stored = await client.query<{ value: string }>(
      "SELECT deferred::text AS value FROM conversation_messages WHERE id = $1",
      [String(id)]
    );
    expect(stored.rows[0]?.value).not.toContain("Tavo");
  });
});

describe("a filed item's reference (DAR4)", () => {
  it("finds one by its reference without case, by its keyed hash, and one kept before by its opened facts", async () => {
    const { userId } = await person();
    const received = new Date();
    const expires = new Date(Date.now() + 86_400_000);
    const first = await fileItem(database, {
      userId,
      kind: "trip",
      sourceId: "mail-1",
      facts: { vendor: "Indigo", reference: "QX7ZT2" },
      receivedAt: new Date(received.getTime() - 60_000),
      expiresAt: expires,
    });
    // Kept before sealing began: its facts in the clear and no hash beside them.
    await client.query(
      "INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at) VALUES ($1, 'trip', 'mail-0', $2::jsonb, $3, $4)",
      [
        userId,
        JSON.stringify({ vendor: "Indigo", reference: "qx7zt2" }),
        new Date(received.getTime() - 120_000).toISOString(),
        expires.toISOString(),
      ]
    );
    await fileItem(database, {
      userId,
      kind: "trip",
      sourceId: "mail-2",
      facts: { vendor: "Indigo", reference: "ZZ1111" },
      receivedAt: received,
      expiresAt: expires,
    });
    const [kept] = await database
      .select({ referenceHash: filedItems.referenceHash })
      .from(filedItems)
      .where(eq(filedItems.sourceId, "mail-1"));
    expect(kept?.referenceHash).toBe(
      lookupHashOf("filed_items.reference", "qx7zt2")
    );
    const found = await filedUnderReference(database, {
      userId,
      kind: "trip",
      reference: "Qx7Zt2",
    });
    expect(found.map((row) => row.facts)).toEqual([
      { vendor: "Indigo", reference: "QX7ZT2" },
      { vendor: "Indigo", reference: "qx7zt2" },
    ]);
    const others = await filedUnderReference(database, {
      userId,
      kind: "trip",
      reference: "QX7ZT2",
      except: first?.id,
    });
    expect(others.map((row) => row.facts)).toEqual([
      { vendor: "Indigo", reference: "qx7zt2" },
    ]);
  });

  it("lets a told reply's words go, and an untold one's past the edge, with the facts kept sealed", async () => {
    const { userId } = await person();
    const told = await fileItem(database, {
      userId,
      kind: "reply",
      sourceId: "reply-1",
      facts: {
        from: "Ravi",
        subject: "Re: renewal",
        words: "Fine at 12 seats.",
      },
      receivedAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await fileItem(database, {
      userId,
      kind: "reply",
      sourceId: "reply-2",
      facts: { from: "Meera", subject: "Re: dinner", words: "See you at 8." },
      receivedAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await markFiledNotified(database, told?.id ?? "");
    const stripped = await stripUntoldReplyWords(database, {
      before: new Date(Date.now() + 1000),
    });
    expect(stripped).toBe(1);
    const rows = await database
      .select({ facts: filedItems.facts, notifiedAt: filedItems.notifiedAt })
      .from(filedItems)
      .where(eq(filedItems.userId, userId))
      .orderBy(filedItems.sourceId);
    expect(rows.map((row) => row.facts)).toEqual([
      { from: "Ravi", subject: "Re: renewal" },
      { from: "Meera", subject: "Re: dinner" },
    ]);
    expect(rows[0]?.notifiedAt).not.toBeNull();
    const stored = await client.query<{ value: string }>(
      "SELECT facts::text AS value FROM filed_items WHERE user_id = $1",
      [userId]
    );
    for (const row of stored.rows) {
      expect(row.value).toMatch(/^"sf1\./u);
      expect(row.value).not.toContain("Ravi");
    }
    // A second pass finds nothing more to strip.
    expect(
      await stripUntoldReplyWords(database, {
        before: new Date(Date.now() + 1000),
      })
    ).toBe(0);
  });
});
