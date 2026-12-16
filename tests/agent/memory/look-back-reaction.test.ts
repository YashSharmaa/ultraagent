/**
 * The look back after a turn that was only a reaction (KC5, WANTED-095): "thanks", "👍" or a tapback
 * carried as words opens and closes no work, so no reading is paid for. Real SQL on PGlite and the
 * real look back; a made-up model counts what it is asked.
 */
import { PGlite } from "@electric-sql/pglite";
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
import * as Database from "@db";
import { productionComposition } from "@compose/production";
import { user } from "@db/schema/auth";
import { errands } from "@db/schema/errands";
import { channelIdentities } from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { workstreams } from "@db/schema/workstreams";
import {
  ensureConversation,
  storeInboundMessage,
} from "@db/services/messaging";
import { accessScopeForUser } from "@shared/identity/access-scope";
import {
  lookBackAfterTurn,
  reactionOnlyTurn,
} from "@agent/lib/memory/open-loops";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const client = new PGlite();
const database = drizzle(client);
const userId = "reaction-person";
const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  await database.delete(workstreams);
  await database.delete(errands);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: userId, name: "n", email: `${userId}@channel.invalid` });
  await database.insert(workspaces).values({ id: workspaceId });
  await database.insert(workspaceMemberships).values({
    workspaceId,
    userId: `better-auth:${userId}`,
    role: "owner",
  });
  await database.insert(channelIdentities).values({
    channel: "telegram",
    externalId: "7800",
    userId,
    market: "in",
    method: "channel_sender",
    timezone: "Asia/Kolkata",
    timezoneSource: "stated",
    ageStatus: "adult",
  });
});

afterAll(async () => {
  await client.close();
});

const row = (direction: "in" | "out", body: string) => ({ direction, body });

describe("a turn that was only a reaction", () => {
  it("reads as one only when everything they said since our last line is a closer", () => {
    expect(
      reactionOnlyTurn([row("out", "Booked."), row("in", "thanks!")])
    ).toBe(true);
    expect(reactionOnlyTurn([row("in", "👍"), row("out", "")])).toBe(true);
    expect(
      reactionOnlyTurn([
        row("out", "Here it is"),
        row("in", 'Liked "Here it is"'),
      ])
    ).toBe(true);
    expect(
      reactionOnlyTurn([
        row("in", "can you book it for 7?"),
        row("in", "thanks"),
      ])
    ).toBe(false);
    expect(
      reactionOnlyTurn([
        row("out", "Done"),
        row("in", "thanks, also remind me at 5"),
      ])
    ).toBe(false);
    expect(reactionOnlyTurn([row("out", "Hi")])).toBe(false);
  });

  it("is not read by the look back's model at all, and a turn with words still is", async () => {
    const asked = { decide: 0, complete: 0 };
    const llm = {
      decide: () => {
        asked.decide += 1;
        return Promise.resolve({
          answers: [{ id: "changes_open_work", value: false, probability: 0 }],
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        });
      },
      complete: () => {
        asked.complete += 1;
        return Promise.resolve({ text: "{}" });
      },
    };
    // SAFETY: only `llm` is read from a stack on this path.
    const stack = { llm } as never; // oxlint-disable-line typescript/no-unsafe-type-assertion -- A made-up stack for the look back.
    const stackFor = vi
      .spyOn(productionComposition, "stackFor")
      .mockReturnValue(stack);
    const run = async (thread: string, body: string) => {
      const conversationId = await ensureConversation(database, {
        channel: "telegram",
        providerConversationId: thread,
        userId,
        market: "in",
      });
      const own = await storeInboundMessage(database, {
        conversationId,
        channel: "telegram",
        providerEventId: `e-${thread}`,
        providerMessageId: `m-${thread}`,
        body,
      });
      const before = asked.decide;
      lookBackAfterTurn(
        // SAFETY: the look back reads the session's auth and id and its scope's key.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A turn's context, as far as it is read.
        {
          session: {
            auth: {
              current: messagingAuth({
                userId,
                channel: "telegram",
                conversationId,
                conversation: { channel: "telegram", conversationId: thread },
                market: "in",
                route: "chat",
                turnKey: `turn-${thread}`,
                // Their message just stored: a look back reads up to it, by id (OWN207).
                inboundId: own.id,
                subjectHash: "abcdefabcdefabcd",
              }),
              initiator: null,
            },
            id: `session-${thread}`,
          },
          memory: {
            scope: {
              key: "workstreams-key",
              namespace: "w",
              value: workspaceId,
            },
            slot: "w",
          },
          operationId: `op-${thread}`,
          abortSignal: new AbortController().signal,
        } as never,
        { userId: `better-auth:${userId}`, workspaceId }
      );
      // Not waited for by a turn: given up to 3 seconds to ask, polled.
      const deadline = Date.now() + 3_000;
      /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
      while (Date.now() < deadline && asked.decide === before) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return asked.decide - before;
    };
    try {
      expect(await run("7801", "👍")).toBe(0);
      expect(await run("7802", "thanks!")).toBe(0);
      expect(await run("7803", "can you check the invoice Meera sent?")).toBe(
        1
      );
    } finally {
      stackFor.mockRestore();
    }
  }, 30_000);
});
