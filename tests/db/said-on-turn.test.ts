/**
 * What a turn's replies already put in front of the person, from the record of what was sent
 * (decision BOV10): the words a model call that runs again after a released first bubble is told,
 * so it carries on from them instead of saying them twice. Made-up words only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ensureConversation,
  finishOutboundMessage,
  provisionChannelIdentity,
  reserveOutboundMessage,
  suppressOutboundMessage,
} from "@db/services/messaging";
import { replyWordsSentOnTurn } from "@db/services/said-on-turn";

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

async function sent(
  conversationId: string,
  turnKey: string,
  key: string,
  body: string,
  status: "sending" | "sent" | "failed" | "suppressed" = "sent"
) {
  const id = await reserveOutboundMessage(database, {
    conversationId,
    channel: "simulator",
    idempotencyKey: key,
    turnKey,
    body,
  });
  if (id === undefined) throw new Error("Not reserved.");
  if (status === "sent" || status === "failed") {
    await finishOutboundMessage(database, id, status);
  }
  if (status === "suppressed") await suppressOutboundMessage(database, id);
}

describe("the words a turn's replies already sent (BOV10)", () => {
  it("lists the turn's reply bubbles that went or may have gone, oldest first", async () => {
    const conversationId = await aConversation("said-1");
    const turnKey = "turn-said-1";
    await sent(
      conversationId,
      turnKey,
      `${turnKey}:reply:p1-first`,
      "Sure thing."
    );
    // A send a stopped process left in hand may have landed, so it counts.
    await sent(
      conversationId,
      turnKey,
      `${turnKey}:reply:p1`,
      "The dentist is on Thursday morning.",
      "sending"
    );
    expect(
      await replyWordsSentOnTurn(database, { conversationId, turnKey })
    ).toEqual(["Sure thing.", "The dentist is on Thursday morning."]);
  });

  it("guard: a status line, a closing line, a failed or stale reply, and another turn's reply are not this turn's words", async () => {
    const conversationId = await aConversation("said-2");
    const turnKey = "turn-said-2";
    await sent(conversationId, turnKey, `${turnKey}:status`, "On it.");
    await sent(conversationId, turnKey, `${turnKey}:failure`, "That broke.");
    await sent(
      conversationId,
      turnKey,
      `${turnKey}:reply:p0`,
      "Lost.",
      "failed"
    );
    await sent(
      conversationId,
      turnKey,
      `${turnKey}:stale:p9`,
      "Too late.",
      "suppressed"
    );
    await sent(
      conversationId,
      "turn-other",
      "turn-other:reply:p1",
      "Elsewhere."
    );
    expect(
      await replyWordsSentOnTurn(database, { conversationId, turnKey })
    ).toEqual([]);
  });
});
