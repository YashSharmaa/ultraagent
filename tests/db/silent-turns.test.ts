/**
 * The sweep that gives up on a turn that went quiet reads 25 at a time (cold audit 133). The
 * patience test is in SQL, so open turns that are still waiting on a person's answer, or still
 * working, never fill the 25 and keep a turn that really went quiet from being reached; and the
 * oldest come first.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversationTurns } from "@db/schema/messaging";
import {
  ensureConversation,
  listSilentTurns,
  provisionChannelIdentity,
} from "@db/services/messaging";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

async function aConversation(externalId: string) {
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

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;

describe("turns that went quiet (cold audit 133)", () => {
  it("reaches the quiet one behind 25 waiting and working turns, oldest first", async () => {
    const conversationId = await aConversation("person-133");
    const now = Date.now();
    // 25 turns asked a person something an hour ago: theirs to answer for a day, not quiet.
    // They were opened earlier than the quiet one, so a page taken by age alone holds only them.
    const waiting = Array.from({ length: 25 }, (_, index) => {
      const at = now - 3 * hourMs - index * minuteMs;
      return {
        turnKey: `waiting-${String(index)}`,
        conversationId,
        market: "dev",
        stages: { dispatched: at, asked: now - hourMs },
        createdAt: new Date(at),
      };
    });
    const working = Array.from({ length: 5 }, (_, index) => {
      const at = now - 4 * hourMs - index * minuteMs;
      return {
        turnKey: `working-${String(index)}`,
        conversationId,
        market: "dev",
        stages: { dispatched: at, model_request: now - minuteMs },
        createdAt: new Date(at),
      };
    });
    const quietAt = now - 2 * hourMs;
    await database.insert(conversationTurns).values([
      ...waiting,
      ...working,
      {
        turnKey: "quiet-newer",
        conversationId,
        market: "dev",
        stages: { dispatched: quietAt + minuteMs },
        createdAt: new Date(quietAt + minuteMs),
      },
      {
        turnKey: "quiet",
        conversationId,
        market: "dev",
        stages: { dispatched: quietAt },
        createdAt: new Date(quietAt),
      },
    ]);
    const silent = await listSilentTurns(database, {
      noProgressMs: 5 * minuteMs,
      noAnswerMs: 24 * hourMs,
      limit: 25,
      now,
    });
    expect(silent.map((row) => row.turnKey)).toEqual(["quiet", "quiet-newer"]);
    expect(silent.every((row) => !row.waitingOnAnswer)).toBe(true);
    // And the page holds at most what it was asked for, the oldest first.
    const one = await listSilentTurns(database, {
      noProgressMs: 5 * minuteMs,
      noAnswerMs: 24 * hourMs,
      limit: 1,
      now,
    });
    expect(one.map((row) => row.turnKey)).toEqual(["quiet"]);
  });

  it("lets a question go once a day has passed, as before", async () => {
    const conversationId = await aConversation("person-133-asked");
    const now = Date.now();
    const daysAgo = now - 3 * 24 * hourMs;
    await database.insert(conversationTurns).values({
      turnKey: "asked-long-ago",
      conversationId,
      market: "dev",
      stages: { dispatched: daysAgo, asked: daysAgo + 1000 },
      createdAt: new Date(daysAgo),
    });
    const silent = await listSilentTurns(database, {
      noProgressMs: 5 * minuteMs,
      noAnswerMs: 24 * hourMs,
      limit: 25,
      now,
    });
    expect(
      silent
        .filter((row) => row.turnKey === "asked-long-ago")
        .map((row) => row.waitingOnAnswer)
    ).toEqual([true]);
  });
});
