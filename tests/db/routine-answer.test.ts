/**
 * Which of a turn's words can answer a routine's question (LPZ2): only those written once the
 * question was made, and only while it is still the newest thing we said in the chat outside that
 * turn. A "yes" typed to an offer of ours as the routine's question went out, or a "1" under a list
 * of ours sent after it, answers something else. Made-up words only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
  wordsAnsweringQuestion,
} from "@db/services/messaging";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

const question = "proactive:report:run-1:";
const asked = new Date("2026-11-21T10:00:00.000Z");
const later = (seconds: number) => new Date(asked.getTime() + seconds * 1000);

async function aChat(externalId: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  return ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
}

const said = (
  conversationId: string,
  key: string,
  createdAt: Date,
  turnKey?: string
) =>
  database.insert(conversationMessages).values({
    conversationId,
    direction: "out",
    channel: "simulator",
    body: "A line of ours.",
    status: "sent",
    idempotencyKey: key,
    turnKey,
    createdAt,
  });

let event = 0;
const theirs = (
  conversationId: string,
  body: string,
  occurredAt: Date | null,
  turnKey: string
) => {
  event += 1;
  return database.insert(conversationMessages).values({
    conversationId,
    direction: "in",
    channel: "simulator",
    body,
    status: "received",
    providerEventId: `routine-answer-${String(event)}`,
    providerMessageId: `routine-answer-${String(event)}`,
    claimKey: turnKey,
    occurredAt,
  });
};

const read = (conversationId: string, turnKey: string) =>
  wordsAnsweringQuestion(database, {
    conversationId,
    turnKey,
    questionKeyPrefix: question,
  });

describe("a routine's question and the words that answer it (LPZ2)", () => {
  it("takes their words written once it was asked, with it the last thing we said", async () => {
    const chat = await aChat("routine-1");
    await said(chat, "turn-0:text:0", later(-60));
    await said(chat, `${question}1`, asked);
    await theirs(chat, "yes", later(5), "turn-1");
    // What this very turn says, its own approval prompt included, does not come between.
    await said(chat, "turn-1:ask:a", later(6), "turn-1");
    expect(await read(chat, "turn-1")).toEqual(["yes"]);
  });

  it("leaves out a yes sent before the question reached them", async () => {
    const chat = await aChat("routine-2");
    await said(chat, `${question}1`, asked);
    await theirs(chat, "yes", later(-2), "turn-2");
    await theirs(chat, "no wait", null, "turn-2");
    expect(await read(chat, "turn-2")).toEqual([]);
  });

  it("takes nothing once a line of ours came after the question", async () => {
    const chat = await aChat("routine-3");
    await said(chat, `${question}1`, asked);
    await said(chat, "turn-list:text:0", later(10), "turn-list");
    await theirs(chat, "1", later(20), "turn-3");
    expect(await read(chat, "turn-3")).toEqual([]);
  });

  it("takes nothing with no question of that run in the chat", async () => {
    const chat = await aChat("routine-4");
    await said(chat, "proactive:report:run-2:1", asked);
    await theirs(chat, "yes", later(5), "turn-4");
    expect(await read(chat, "turn-4")).toEqual([]);
  });
});
