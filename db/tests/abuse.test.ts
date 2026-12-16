/** What the attention guards read, on real SQL: arrivals and flagged turns, per conversation. */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "../schema/auth";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
} from "../schema/messaging";
import { workspaceMemberships, workspaces } from "../schema/workspaces";
import {
  guardTag,
  recentArrivals,
  recentFlaggedTurns,
} from "../services/abuse";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "../services/messaging";

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const start = Date.parse("2026-11-07T10:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(conversationTurns);
  await database.delete(conversationMessages);
  await database.delete(conversations);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
});

afterAll(async () => {
  await client.close();
});

async function aConversation(who: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: who,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${who}@channel.invalid`,
  });
  return ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${who}`,
    userId: identity.userId,
    market: "dev",
  });
}

const message = (conversationId: string, at: number, direction: "in" | "out") =>
  database.insert(conversationMessages).values({
    conversationId,
    channel: "simulator",
    direction,
    body: "x",
    status: direction === "in" ? "received" : "sent",
    createdAt: new Date(at),
  });

const turn = (
  conversationId: string,
  turnKey: string,
  at: number,
  tags: Record<string, string>
) =>
  database.insert(conversationTurns).values({
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags,
    createdAt: new Date(at),
  });

describe("arrivals", () => {
  it("are this conversation's inbound messages, newest first, up to the limit", async () => {
    const mine = await aConversation("a");
    const theirs = await aConversation("b");
    for (let index = 0; index < 5; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Order is the point.
      await message(mine, start + index * minute, "in");
    }
    await message(mine, start + 10 * minute, "out");
    await message(theirs, start + 11 * minute, "in");
    expect(await recentArrivals(database, mine, 3)).toEqual([
      start + 4 * minute,
      start + 3 * minute,
      start + 2 * minute,
    ]);
  });
});

describe("flagged turns", () => {
  it("are this conversation's turns tagged as a trap since the given time", async () => {
    const mine = await aConversation("a");
    const theirs = await aConversation("b");
    await turn(mine, "t-1", start, { [guardTag.key]: guardTag.trap });
    await turn(mine, "t-2", start + 5 * minute, {
      [guardTag.key]: guardTag.trap,
    });
    await turn(mine, "t-3", start + 6 * minute, { [guardTag.key]: "loop" });
    await turn(mine, "t-4", start + 7 * minute, { route: "chat" });
    await turn(theirs, "t-5", start + 8 * minute, {
      [guardTag.key]: guardTag.trap,
    });
    expect(
      await recentFlaggedTurns(database, mine, new Date(start + minute))
    ).toEqual([start + 5 * minute]);
  });
});
